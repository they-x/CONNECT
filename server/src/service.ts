import { serviceSocial } from './social'
// API de service : appels serveur à serveur d'une app maison (SERVICE_APPS), avec son jeton (SERVICE_TOKEN_<ID>).
// Tout y est propre à cette app : l'app agit au nom d'un de ses admins (rôle admin dans l'app, ou admin de CONNECT.)
// sur l'accès à l'app (donner, retirer, rôle), crée des invitations à l'app au nom d'un compte (dans son quota), valide
// un QR code de connexion depuis l'app, lit une session de CONNECT. (fin d'un accès prêté, date de connexion) et envoie
// l'activité de ses utilisateurs. Le compte CONNECT. lui-même (mot de passe, suppression) reste aux admins de CONNECT.
// Fermée (404) pour un jeton inconnu. Jamais exposée au navigateur : pas de cookie, pas d'origine.
import { createHash, timingSafeEqual } from 'node:crypto'
import { hashPassword } from 'better-auth/crypto'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { accessOf, grant, recordActivity, revokeGrant, type AppRole } from './access'
import { audit } from './audit'
import { assertStrongPassword, auth, createAccount, isBanned } from './auth'
import { config } from './config'
import { db } from './db'
import { dropAllTokens } from './devices'
import { accessChanged } from './effects'
import { emitRevoke, emitUser, userSnapshot } from './events'
import { createInvite, inviteRight, resetQuota } from './invites'
import { mailEnabled, sendMailSoon } from './mail'
import { answerQr, findQr, QR_DURATIONS } from './qr'

declare module 'fastify' {
  interface FastifyRequest {
    /** App maison qui appelle (identifiant de son client OIDC) */
    serviceApp?: string
  }
}

const digest = (v: string) => createHash('sha256').update(v).digest()

/** App dont le jeton est présenté (null sinon) */
function appOf(req: FastifyRequest) {
  const token = /^Bearer\s+(\S{32,300})$/i.exec(req.headers.authorization ?? '')?.[1]
  if (!token) return null
  const got = digest(token)
  for (const a of config.serviceApps) if (a.token && timingSafeEqual(got, digest(a.token))) return a.clientId
  return null
}

interface Row {
  id: number
  email: string
  name: string
  role: string | null
  banned: number | null
  banExpires: number | string | null
}
const rowOf = (id: number) => db.prepare('SELECT id, email, name, role, banned, banExpires FROM "user" WHERE id = ?').get(id) as Row | undefined

const parse = <T extends z.ZodType>(schema: T, data: unknown, reply: FastifyReply): z.infer<T> | null => {
  const r = schema.safeParse(data ?? {})
  if (r.success) return r.data
  reply.code(400).send({ error: 'bad_request', message: r.error.issues[0]?.message ?? 'Requête invalide.' })
  return null
}
const idParam = (req: FastifyRequest) => {
  const n = Number((req.params as { id?: string }).id)
  return Number.isSafeInteger(n) && n > 0 ? n : null
}

export async function serviceRoutes(app: FastifyInstance) {
  app.addHook('onRequest', async (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    const a = appOf(req)
    if (!a) return reply.code(404).send({ error: 'not_found' })
    req.serviceApp = a
  })
  await app.register(serviceSocial)
  const appId = (req: FastifyRequest) => req.serviceApp!
  const via = (req: FastifyRequest) => ({ via: appId(req) })

  /** Admin au nom de qui l'app agit : admin de l'app (ou de CONNECT.), compte actif */
  function actorOf(req: FastifyRequest, actorId: number, reply: FastifyReply) {
    const a = rowOf(actorId)
    const ok = a && !isBanned(a) && (a.role === 'admin' || (accessOf(a.id, appId(req)).allowed && accessOf(a.id, appId(req)).role === 'admin'))
    if (!ok) {
      reply.code(403).send({ error: 'forbidden', message: 'Réservé aux administrateurs de l’app.' })
      return null
    }
    return a
  }
  /** Ni soi-même, ni le compte du propriétaire */
  function protectedTarget(actor: Row, target: Row, reply: FastifyReply) {
    if (target.id === actor.id) return reply.code(400).send({ error: 'self', message: 'Impossible sur ton propre compte.' }), true
    if (config.adminEmail && target.email.toLowerCase() === config.adminEmail)
      return reply.code(400).send({ error: 'owner', message: 'Le compte du propriétaire ne peut pas être modifié ainsi.' }), true
    return false
  }

  // ---------------------------------------------------------------- comptes (lecture)

  /** Tous les comptes, avec leur accès à l'app (copie tenue par l'app, rattrapage au démarrage) */
  app.get('/users', async (req) => {
    const ids = db.prepare('SELECT id FROM "user" ORDER BY id').all() as { id: number }[]
    return { users: ids.map((r) => userSnapshot(r.id, appId(req))).filter(Boolean) }
  })
  app.get('/users/:id', async (req, reply) => {
    const id = idParam(req)
    const u = id ? userSnapshot(id, appId(req)) : null
    return u ?? reply.code(404).send({ error: 'not_found' })
  })

  /** Session de CONNECT. désignée par le `sid` d'un jeton d'identité : compte, date de connexion, fin d'un accès prêté */
  app.get('/sessions/:sid', async (req, reply) => {
    const sid = (req.params as { sid: string }).sid
    if (!/^[\w-]{1,100}$/.test(sid)) return reply.code(400).send({ error: 'bad_request' })
    const s = db.prepare('SELECT userId, createdAt, expiresAt, fixedUntil FROM session WHERE id = ?').get(sid) as
      | { userId: number; createdAt: string | number; expiresAt: string | number; fixedUntil: number | null }
      | undefined
    if (!s || new Date(s.expiresAt).getTime() <= Date.now()) return reply.code(404).send({ error: 'not_found' })
    return { userId: Number(s.userId), createdAt: new Date(s.createdAt).getTime(), expiresAt: new Date(s.expiresAt).getTime(), fixedUntil: s.fixedUntil ?? null }
  })

  // ---------------------------------------------------------------- accès à l'app (au nom d'un admin de l'app)

  const actorBody = z.object({ actorId: z.number().int().positive() })

  /** Donne l'accès à un compte existant (par son adresse), ou crée le compte puis donne l'accès */
  app.post('/admin/users', async (req, reply) => {
    const b = parse(
      actorBody.extend({
        email: z.email().max(200),
        name: z.string().trim().max(60).optional(),
        password: z.string().min(1).max(128).optional(),
        role: z.enum(['user', 'admin']).default('user'),
      }),
      req.body,
      reply,
    )
    if (!b) return
    const actor = actorOf(req, b.actorId, reply)
    if (!actor) return
    const email = b.email.trim().toLowerCase()
    let id = (db.prepare('SELECT id FROM "user" WHERE lower(email) = ?').get(email) as { id: number } | undefined)?.id
    if (id == null) {
      try {
        const u = await createAccount(email, b.name ?? '', b.password ?? null, 'user', true)
        id = Number(u.id)
        audit('admin_user_created', { userId: id, actorId: actor.id, detail: { ...via(req), email } })
      } catch (e) {
        return reply.code(400).send({ error: 'invalid', message: (e as Error).message })
      }
    }
    grant(appId(req), id, { role: b.role, source: 'admin', by: actor.id, exact: true })
    audit('admin_access_granted', { userId: id, actorId: actor.id, detail: { ...via(req), clientId: appId(req), role: b.role } })
    accessChanged(id, appId(req))
    return userSnapshot(id, appId(req))
  })

  /** Rôle dans l'app */
  app.post('/admin/users/:id/role', async (req, reply) => {
    const b = parse(actorBody.extend({ role: z.enum(['user', 'admin']) }), req.body, reply)
    const id = idParam(req)
    if (!b || !id) return b && reply.code(400).send({ error: 'bad_request' })
    const actor = actorOf(req, b.actorId, reply)
    if (!actor) return
    const target = rowOf(id)
    if (!target) return reply.code(404).send({ error: 'not_found' })
    if (b.role !== 'admin' && protectedTarget(actor, target, reply)) return
    const current = db.prepare('SELECT expires_at FROM app_grants WHERE client_id = ? AND user_id = ? AND revoked_at IS NULL').get(appId(req), id) as { expires_at: number | null } | undefined
    grant(appId(req), id, { role: b.role as AppRole, source: 'admin', by: actor.id, exact: true, expiresAt: current?.expires_at ?? null })
    audit('admin_access_granted', { userId: id, actorId: actor.id, detail: { ...via(req), clientId: appId(req), role: b.role } })
    accessChanged(id, appId(req))
    return userSnapshot(id, appId(req))
  })

  /** Retire l'accès à l'app (le compte CONNECT. reste) */
  app.post('/admin/users/:id/ban', async (req, reply) => {
    const b = parse(actorBody.extend({ reason: z.string().trim().max(200).optional() }), req.body, reply)
    const id = idParam(req)
    if (!b || !id) return b && reply.code(400).send({ error: 'bad_request' })
    const actor = actorOf(req, b.actorId, reply)
    if (!actor) return
    const target = rowOf(id)
    if (!target) return reply.code(404).send({ error: 'not_found' })
    if (protectedTarget(actor, target, reply)) return
    if (target.role === 'admin') return reply.code(409).send({ error: 'global_admin', message: 'Ce compte administre CONNECT. : son accès se gère dans CONNECT.' })
    revokeGrant(appId(req), id)
    db.prepare('UPDATE app_grants SET note = ? WHERE client_id = ? AND user_id = ?').run(b.reason ? `Retiré : ${b.reason}` : 'Retiré', appId(req), id)
    audit('admin_access_revoked', { userId: id, actorId: actor.id, detail: { ...via(req), clientId: appId(req), reason: b.reason ?? null } })
    accessChanged(id, appId(req))
    return userSnapshot(id, appId(req))
  })

  /** Rend l'accès à l'app */
  app.post('/admin/users/:id/unban', async (req, reply) => {
    const b = parse(actorBody, req.body, reply)
    const id = idParam(req)
    if (!b || !id) return b && reply.code(400).send({ error: 'bad_request' })
    const actor = actorOf(req, b.actorId, reply)
    if (!actor) return
    if (!rowOf(id)) return reply.code(404).send({ error: 'not_found' })
    grant(appId(req), id, { source: 'admin', by: actor.id })
    audit('admin_access_granted', { userId: id, actorId: actor.id, detail: { ...via(req), clientId: appId(req) } })
    accessChanged(id, appId(req))
    return userSnapshot(id, appId(req))
  })

  /** Mot de passe du compte CONNECT. : réservé à un admin de CONNECT. */
  app.post('/admin/users/:id/password', async (req, reply) => {
    const b = parse(actorBody.extend({ password: z.string().min(1).max(128) }), req.body, reply)
    const id = idParam(req)
    if (!b || !id) return b && reply.code(400).send({ error: 'bad_request' })
    const actor = rowOf(b.actorId)
    if (!actor || actor.role !== 'admin' || isBanned(actor))
      return reply.code(403).send({ error: 'forbidden', message: 'Le mot de passe d’un compte se change dans CONNECT. (réservé à ses administrateurs).' })
    if (!rowOf(id)) return reply.code(404).send({ error: 'not_found' })
    try {
      await assertStrongPassword(b.password)
    } catch (e) {
      return reply.code(400).send({ error: 'weak_password', message: (e as Error).message })
    }
    const ctx = await auth.$context
    const hash = await hashPassword(b.password)
    const updated = db.prepare(`UPDATE account SET password = ?, updatedAt = ? WHERE userId = ? AND providerId = 'credential'`).run(hash, new Date().toISOString(), id)
    if (!updated.changes) await ctx.internalAdapter.linkAccount({ userId: String(id), providerId: 'credential', accountId: String(id), password: hash })
    await ctx.internalAdapter.deleteUserSessions(String(id))
    dropAllTokens(id)
    emitRevoke(id, 'admin_password_set')
    audit('admin_password_set', { userId: id, actorId: actor.id, detail: via(req) })
    return { ok: true }
  })

  /** Déconnecte le compte de l'app (ses appareils et sessions dans l'app) */
  app.post('/admin/users/:id/revoke-sessions', async (req, reply) => {
    const b = parse(actorBody, req.body, reply)
    const id = idParam(req)
    if (!b || !id) return b && reply.code(400).send({ error: 'bad_request' })
    const actor = actorOf(req, b.actorId, reply)
    if (!actor) return
    if (!rowOf(id)) return reply.code(404).send({ error: 'not_found' })
    dropAllTokens(id, appId(req))
    emitRevoke(id, 'admin_sessions_revoked', appId(req))
    audit('admin_sessions_revoked', { userId: id, actorId: actor.id, detail: { ...via(req), clientId: appId(req) } })
    return { ok: true }
  })

  /** Retire le compte de l'app (accès retiré ; l'app supprime ses propres données) */
  app.post('/admin/users/:id/remove', async (req, reply) => {
    const b = parse(actorBody, req.body, reply)
    const id = idParam(req)
    if (!b || !id) return b && reply.code(400).send({ error: 'bad_request' })
    const actor = actorOf(req, b.actorId, reply)
    if (!actor) return
    const target = rowOf(id)
    if (!target) return reply.code(404).send({ error: 'not_found' })
    if (protectedTarget(actor, target, reply)) return
    if (target.role === 'admin') return reply.code(409).send({ error: 'global_admin', message: 'Ce compte administre CONNECT. : son accès se gère dans CONNECT.' })
    revokeGrant(appId(req), id)
    db.prepare('UPDATE app_grants SET note = ? WHERE client_id = ? AND user_id = ?').run('Retiré de l’app', appId(req), id)
    audit('admin_access_revoked', { userId: id, actorId: actor.id, detail: { ...via(req), clientId: appId(req), removed: true } })
    accessChanged(id, appId(req))
    return { ok: true }
  })

  // ---------------------------------------------------------------- invitations à l'app

  /** Ce que ce compte peut faire en invitations pour l'app (quota de la semaine) */
  app.get('/invites/right/:id', async (req, reply) => {
    const id = idParam(req)
    if (!id || !rowOf(id)) return reply.code(404).send({ error: 'not_found' })
    return { ...inviteRight(id, appId(req)), mail: mailEnabled() }
  })

  /** Invitation à l'app créée au nom d'un compte, envoyée par e-mail si une adresse est donnée */
  app.post('/invites', async (req, reply) => {
    const b = parse(z.object({ userId: z.number().int().positive(), email: z.email().max(200).optional(), note: z.string().max(120).optional() }), req.body, reply)
    if (!b) return
    const u = rowOf(b.userId)
    if (!u || isBanned(u)) return reply.code(403).send({ error: 'forbidden', message: 'Compte inconnu ou suspendu.' })
    if (b.email && !mailEnabled()) return reply.code(503).send({ error: 'mail_disabled', message: 'L’envoi d’e-mail est désactivé.' })
    const inv = createInvite(u.id, { apps: [appId(req)], email: b.email ?? null, note: b.note ?? null })
    if ('error' in inv) return inv.error === 'quota' ? reply.code(429).send({ error: 'quota', message: 'Quota hebdomadaire atteint.' }) : reply.code(403).send({ error: 'forbidden', message: inv.error })
    audit('invite_created', { userId: u.id, actorId: u.id, detail: { ...via(req), invite: inv.id, email: b.email ?? null, apps: [appId(req)] } })
    let emailSent: boolean | undefined
    if (b.email) {
      const appName = (db.prepare('SELECT name FROM oauthClient WHERE clientId = ?').get(appId(req)) as { name: string | null } | undefined)?.name ?? appId(req)
      sendMailSoon(b.email, `${u.name} t’invite sur ${appName}`, `${u.name} t’invite à rejoindre ${appName} avec ton compte CONNECT. (lien valable 7 jours) :\n${inv.url}`)
      emailSent = true
    }
    return { ...inv, emailSent }
  })

  /** Invitations qui ouvrent l'app, avec qui les a créées et qui s'en est servi (administration de l'app) */
  app.get('/invites', async (req) => {
    const rows = db
      .prepare(
        `SELECT i.id, i.created_by AS createdBy, c.name AS createdByName, i.email, i.note, i.created_at AS createdAt, i.expires_at AS expiresAt,
                i.used_by AS usedBy, u.email AS usedByEmail, u.role AS usedByRole, i.used_at AS usedAt, i.revoked_at AS revokedAt, i.apps, i.max_uses AS maxUses, i.uses
         FROM invitations i LEFT JOIN "user" c ON c.id = i.created_by LEFT JOIN "user" u ON u.id = i.used_by
         ORDER BY i.created_at DESC LIMIT 500`,
      )
      .all() as ({ apps: string } & Record<string, unknown>)[]
    const mine = rows.filter((r) => (JSON.parse(r.apps || '[]') as string[]).includes(appId(req))).slice(0, 300)
    const members = db.prepare(`SELECT u.id, u.email FROM app_grants g JOIN "user" u ON u.id = g.user_id WHERE g.client_id = ? AND g.revoked_at IS NULL AND g.role <> 'admin' AND COALESCE(u.role, 'user') <> 'admin' ORDER BY u.email`).all(appId(req)) as { id: number; email: string }[]
    return {
      mail: mailEnabled(),
      invites: mine.map(({ apps: _apps, ...r }) => r),
      quotas: members.map((m) => ({ id: m.id, email: m.email, used: inviteRight(m.id, appId(req)).used })),
    }
  })

  /** Révocation par un admin de l'app : une invitation déjà utilisée retire en plus l'accès des comptes qui s'en sont servis */
  app.post('/invites/:id/revoke', async (req, reply) => {
    const b = parse(actorBody, req.body, reply)
    const id = idParam(req)
    if (!b || !id) return b && reply.code(400).send({ error: 'bad_request' })
    const actor = actorOf(req, b.actorId, reply)
    if (!actor) return
    const inv = db.prepare('SELECT id, apps, revoked_at AS revokedAt FROM invitations WHERE id = ?').get(id) as { id: number; apps: string; revokedAt: number | null } | undefined
    if (!inv || !(JSON.parse(inv.apps || '[]') as string[]).includes(appId(req))) return reply.code(404).send({ error: 'not_found' })
    if (inv.revokedAt) return { ok: true }
    const users = (db.prepare('SELECT user_id FROM invite_uses WHERE invite_id = ?').all(id) as { user_id: number }[]).map((r) => r.user_id)
    const isAdminHere = (uid: number) => rowOf(uid)?.role === 'admin' || accessOf(uid, appId(req)).role === 'admin'
    if (users.some(isAdminHere)) return reply.code(409).send({ error: 'admin', message: 'Un compte associé est administrateur.' })
    for (const uid of users) {
      revokeGrant(appId(req), uid)
      db.prepare('UPDATE app_grants SET note = ? WHERE client_id = ? AND user_id = ?').run('Invitation révoquée', appId(req), uid)
      accessChanged(uid, appId(req))
    }
    db.prepare('UPDATE invitations SET revoked_at = ? WHERE id = ?').run(Date.now(), id)
    audit('invite_revoked', { userId: actor.id, actorId: actor.id, detail: { ...via(req), invite: id, accessRevoked: users } })
    return { ok: true }
  })

  app.post('/invites/quota/:id/reset', async (req, reply) => {
    const b = parse(actorBody, req.body, reply)
    const id = idParam(req)
    if (!b || !id) return b && reply.code(400).send({ error: 'bad_request' })
    if (!actorOf(req, b.actorId, reply)) return
    if (!rowOf(id)) return reply.code(404).send({ error: 'not_found' })
    resetQuota(id)
    return { ok: true }
  })

  // ---------------------------------------------------------------- QR code de connexion validé depuis l'app

  app.get('/qr/:code', async (req, reply) => {
    const r = findQr((req.params as { code: string }).code)
    if (!r) return reply.code(404).send({ error: 'not_found', message: 'Code inconnu ou expiré.' })
    return { code: r.code, status: r.status, ip: r.ip, userAgent: r.userAgent, createdAt: r.createdAt, expiresAt: r.expiresAt, durations: QR_DURATIONS }
  })

  app.post('/qr/:code/answer', async (req, reply) => {
    const b = parse(z.object({ userId: z.number().int().positive(), approve: z.boolean(), durationSec: z.number().int().optional() }), req.body, reply)
    if (!b) return
    const u = rowOf(b.userId)
    if (!u || isBanned(u)) return reply.code(403).send({ error: 'forbidden' })
    const r = answerQr((req.params as { code: string }).code, u.id, b.approve, b.durationSec)
    if (r === 'not_found') return reply.code(404).send({ error: 'not_found', message: 'Code inconnu ou expiré.' })
    if (r === 'already_used') return reply.code(409).send({ error: 'already_used', message: 'Cette demande a déjà reçu une réponse.' })
    if (r === 'bad_duration') return reply.code(400).send({ error: 'bad_duration', message: 'Durée invalide.' })
    if (b.approve) audit('qr_approved', { userId: u.id, actorId: u.id, detail: { ...via(req), durationSec: b.durationSec } })
    return { ok: true }
  })

  // ---------------------------------------------------------------- activité des utilisateurs dans l'app

  const activityBody = z.object({
    items: z
      .array(
        z.object({
          userId: z.number().int().positive(),
          kind: z.string().min(1).max(40),
          label: z.string().max(200),
          detail: z.record(z.string(), z.unknown()).nullable().optional(),
          at: z.number().optional(),
        }),
      )
      .max(500),
  })
  app.post('/activity', { bodyLimit: 512 * 1024 }, async (req, reply) => {
    const b = parse(activityBody, req.body, reply)
    if (!b) return
    const byUser = new Map<number, typeof b.items>()
    for (const it of b.items) byUser.set(it.userId, [...(byUser.get(it.userId) ?? []), it])
    let kept = 0
    for (const [userId, items] of byUser) if (accessOf(userId, appId(req)).allowed) kept += recordActivity(appId(req), userId, items)
    return { ok: true, kept }
  })

  /** Copie du compte renvoyée à l'app (rattrapage manuel) */
  app.post('/users/:id/resend', async (req, reply) => {
    const id = idParam(req)
    if (!id || !rowOf(id)) return reply.code(404).send({ error: 'not_found' })
    emitUser(id, appId(req))
    return { ok: true }
  })
}
