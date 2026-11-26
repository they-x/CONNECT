// API de CONNECT. hors Better Auth : espace du compte (appareils, apps autorisées, activité, invitations, QR, durée
// d'un appareil) et administration (vue d'ensemble, fiche d'un compte, apps clientes et leurs droits, journal).
// Les comptes eux-mêmes (création, rôle, suspension, mot de passe) passent par le plugin admin de Better Auth.
import { fromNodeHeaders } from 'better-auth/node'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { clientAccess, setClientAccess, type AccessMode } from './access'
import { audit, auditAll, auditOf, CLIENT_IP_HEADER } from './audit'
import { auth, authFeatures, identityConfirmed, isBanned } from './auth'
import { clientIp } from './clientIp'
import { config } from './config'
import { db } from './db'
import { DEVICE_DURATIONS, dropAllTokens, listDevices, pendingDevice, revokeDevice, setDeviceDuration } from './devices'
import { createInvite, listInvites, quotaOf, revokeInvite } from './invites'
import { mailEnabled, otpByMail, sendMailSoon, setOtpByMail } from './mail'
import { answerQr, createQr, findQr, QR_DURATIONS } from './qr'

type Session = NonNullable<Awaited<ReturnType<typeof auth.api.getSession>>>
declare module 'fastify' {
  interface FastifyRequest {
    session?: Session
  }
}

export const headersOf = (req: FastifyRequest) => {
  const h = fromNodeHeaders(req.headers)
  h.set(CLIENT_IP_HEADER, ipOf(req))
  return h
}
export const ipOf = (req: FastifyRequest) => clientIp(req.ip, req.headers['cf-connecting-ip'])
const where = (req: FastifyRequest) => ({ ip: ipOf(req), ua: req.headers['user-agent'] ?? null })

const uid = (req: FastifyRequest) => Number(req.session!.user.id)
const isAdmin = (req: FastifyRequest) => (req.session?.user as { role?: string } | undefined)?.role === 'admin'
const fixedUntil = (req: FastifyRequest) => (req.session?.session as { fixedUntil?: number | null } | undefined)?.fixedUntil ?? null

async function requireUser(req: FastifyRequest, reply: FastifyReply) {
  const s = await auth.api.getSession({ headers: headersOf(req) }).catch(() => null)
  if (!s) return reply.code(401).send({ error: 'unauthorized', message: 'Connecte-toi.' })
  req.session = s
}
/** Session ordinaire (pas un accès prêté par QR code) : nécessaire pour créer un accès durable */
async function requireFull(req: FastifyRequest, reply: FastifyReply) {
  await requireUser(req, reply)
  if (reply.sent) return
  if (fixedUntil(req)) return reply.code(403).send({ error: 'qr_session', message: 'Impossible depuis une connexion par QR code : connecte-toi normalement.' })
}
async function requireAdmin(req: FastifyRequest, reply: FastifyReply) {
  await requireFull(req, reply)
  if (reply.sent) return
  if (!isAdmin(req)) return reply.code(403).send({ error: 'forbidden', message: 'Réservé aux administrateurs.' })
}

const parse = <T extends z.ZodType>(schema: T, data: unknown, reply: FastifyReply): z.infer<T> | null => {
  const r = schema.safeParse(data ?? {})
  if (r.success) return r.data
  reply.code(400).send({ error: 'bad_request', message: r.error.issues[0]?.message ?? 'Requête invalide.' })
  return null
}

interface ClientInfo {
  clientId: string
  name: string | null
  icon: string | null
  uri: string | null
}
const clientInfo = (clientId: string) => db.prepare('SELECT clientId, name, icon, uri FROM oauthClient WHERE clientId = ?').get(clientId) as ClientInfo | undefined
const clientName = (clientId: string) => clientInfo(clientId)?.name ?? clientId

/** Seules les images https (ou les chemins du site) sont affichées : pas de « pixel espion » en http */
const safeIcon = (icon: string | null) => (icon && (/^https:\/\//.test(icon) || /^\/[\w./-]+$/.test(icon)) ? icon : null)

export async function apiRoutes(app: FastifyInstance) {
  const build = await import('node:fs').then((fs) => {
    try {
      return JSON.parse(fs.readFileSync(new URL('./build.json', import.meta.url), 'utf8')) as { version: string; revision: string }
    } catch {
      return { version: 'dev', revision: 'local' }
    }
  })

  // ---------------------------------------------------------------- public

  app.get('/features', async () => ({ ...authFeatures(), version: build.version, issuer: `${config.publicUrl}/api/auth`, qrDurations: QR_DURATIONS, deviceDurations: DEVICE_DURATIONS }))
  app.get('/health', async () => ({ ok: true, version: build.version, revision: build.revision }))

  /** Nom et icône d'une app (page « Accès refusé », écran d'appairage) */
  app.get('/clients/:id', async (req, reply) => {
    const c = clientInfo((req.params as { id: string }).id)
    if (!c) return reply.code(404).send({ error: 'not_found' })
    return { clientId: c.clientId, name: c.name, icon: safeIcon(c.icon), uri: c.uri }
  })

  // Connexion par QR code : demande ouverte par la page de connexion (sans compte)
  app.post('/qr', async (req, reply) => {
    const r = createQr(ipOf(req), String(req.headers['user-agent'] ?? ''))
    if (!r) return reply.code(429).send({ error: 'too_many', message: 'Trop de demandes en cours : réessaie dans quelques minutes.' })
    return r
  })

  // ---------------------------------------------------------------- compte

  app.get('/me', { preHandler: requireUser }, async (req) => {
    const id = uid(req)
    const u = db.prepare('SELECT id, name, email, emailVerified, image, role, twoFactorEnabled, createdAt FROM "user" WHERE id = ?').get(id) as Record<string, unknown>
    const accounts = db.prepare('SELECT id, providerId, createdAt FROM account WHERE userId = ?').all(id) as { id: number; providerId: string; createdAt: string }[]
    const passkeys = db.prepare('SELECT id, name, deviceType, backedUp, createdAt FROM passkey WHERE userId = ? ORDER BY createdAt DESC').all(id)
    return {
      user: { ...u, emailVerified: !!u.emailVerified, twoFactorEnabled: !!u.twoFactorEnabled },
      session: { id: req.session!.session.id, fixedUntil: fixedUntil(req), expiresAt: req.session!.session.expiresAt, fresh: identityConfirmed(req.session!.session) },
      hasPassword: accounts.some((a) => a.providerId === 'credential'),
      providers: accounts.filter((a) => a.providerId !== 'credential').map((a) => ({ id: String(a.id), providerId: a.providerId, since: a.createdAt })),
      passkeys,
      mailOtp: mailEnabled() && otpByMail(id),
      invites: quotaOf(id, isAdmin(req)),
    }
  })

  app.put('/me/mail-otp', { preHandler: requireFull }, async (req, reply) => {
    const body = parse(z.object({ on: z.boolean() }), req.body, reply)
    if (!body) return
    if (body.on && !mailEnabled()) return reply.code(400).send({ error: 'mail_disabled', message: 'L’envoi d’e-mails n’est pas configuré.' })
    if (body.on && !req.session!.user.emailVerified) return reply.code(400).send({ error: 'unverified', message: 'Confirme d’abord ton adresse e-mail.' })
    setOtpByMail(uid(req), body.on)
    return { ok: true }
  })

  // Sessions des navigateurs (Better Auth les liste aussi ; ici avec la session courante marquée et sans les jetons)
  app.get('/me/sessions', { preHandler: requireUser }, async (req) => {
    const rows = db
      .prepare('SELECT id, createdAt, updatedAt, expiresAt, ipAddress, userAgent, fixedUntil FROM session WHERE userId = ? AND expiresAt > ? ORDER BY updatedAt DESC')
      .all(uid(req), new Date().toISOString()) as Record<string, unknown>[]
    return rows.map((r) => ({ ...r, current: String(r.id) === String(req.session!.session.id) }))
  })
  app.delete('/me/sessions/:id', { preHandler: requireFull }, async (req, reply) => {
    const id = (req.params as { id: string }).id
    const r = db.prepare('DELETE FROM session WHERE id = ? AND userId = ?').run(id, uid(req))
    if (!r.changes) return reply.code(404).send({ error: 'not_found' })
    audit('session_revoked', { userId: uid(req), ...where(req) })
    return { ok: true }
  })

  // Appareils des apps (familles de jetons)
  app.get('/me/devices', { preHandler: requireUser }, async (req) =>
    listDevices(uid(req)).map((d) => ({ ...d, app: clientName(d.clientId), icon: safeIcon(clientInfo(d.clientId)?.icon ?? null) })),
  )
  app.delete('/me/devices/:key', { preHandler: requireFull }, async (req, reply) => {
    const key = (req.params as { key: string }).key
    if (!/^[0-9a-f]{24}$/.test(key) || !revokeDevice(uid(req), key)) return reply.code(404).send({ error: 'not_found' })
    audit('device_revoked', { userId: uid(req), ...where(req) })
    return { ok: true }
  })

  // Apps autorisées (consentements) : retirer = l'app redemandera l'accord et perd ses jetons
  app.get('/me/apps', { preHandler: requireUser }, async (req) => {
    const rows = db.prepare('SELECT clientId, scopes, createdAt, updatedAt FROM oauthConsent WHERE userId = ? ORDER BY updatedAt DESC').all(uid(req)) as {
      clientId: string
      scopes: string
      createdAt: string
      updatedAt: string
    }[]
    const devices = listDevices(uid(req))
    return rows.map((r) => {
      const c = clientInfo(r.clientId)
      let scopes: string[] = []
      try {
        scopes = JSON.parse(r.scopes)
      } catch {
        scopes = String(r.scopes ?? '').split(' ').filter(Boolean)
      }
      return { clientId: r.clientId, name: c?.name ?? r.clientId, icon: safeIcon(c?.icon ?? null), uri: c?.uri ?? null, scopes, since: r.createdAt, devices: devices.filter((d) => d.clientId === r.clientId).length }
    })
  })
  app.delete('/me/apps/:clientId', { preHandler: requireFull }, async (req) => {
    const clientId = (req.params as { clientId: string }).clientId
    db.prepare('DELETE FROM oauthConsent WHERE userId = ? AND clientId = ?').run(uid(req), clientId)
    dropAllTokens(uid(req), clientId)
    audit('consent_revoked', { userId: uid(req), ...where(req), detail: { clientId } })
    return { ok: true }
  })

  app.get('/me/activity', { preHandler: requireUser }, async (req) => auditOf(uid(req), 80))

  // Invitations
  app.get('/me/invites', { preHandler: requireUser }, async (req) => ({ quota: quotaOf(uid(req), isAdmin(req)), invites: listInvites(uid(req)) }))
  app.post('/me/invites', { preHandler: requireFull }, async (req, reply) => {
    const body = parse(z.object({ email: z.email().max(200).optional().or(z.literal('')), note: z.string().max(120).optional() }), req.body, reply)
    if (!body) return
    if (!isAdmin(req) && config.invitesPerWeek <= 0) return reply.code(403).send({ error: 'forbidden', message: 'Seuls les administrateurs invitent.' })
    const inv = createInvite(uid(req), isAdmin(req), body.email || null, body.note ?? null)
    if (!inv) return reply.code(429).send({ error: 'quota', message: 'Plus d’invitation disponible cette semaine.' })
    audit('invite_created', { userId: uid(req), ...where(req), detail: { invite: inv.id, email: body.email || null } })
    let emailSent = false
    if (body.email && mailEnabled()) {
      sendMailSoon(body.email, `${req.session!.user.name} t’invite sur CONNECT.`, `${req.session!.user.name} t’invite à créer ton compte CONNECT. (valable 7 jours) :\n${inv.url}`)
      emailSent = true
    }
    return { ...inv, emailSent }
  })
  app.delete('/me/invites/:id', { preHandler: requireFull }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id)
    if (!revokeInvite(id, isAdmin(req) ? null : uid(req))) return reply.code(404).send({ error: 'not_found' })
    audit('invite_revoked', { userId: uid(req), ...where(req), detail: { invite: id } })
    return { ok: true }
  })

  // ---------------------------------------------------------------- QR code et appairage (appareil déjà connecté)

  app.get('/qr/:code', { preHandler: requireUser }, async (req, reply) => {
    const r = findQr((req.params as { code: string }).code)
    if (!r) return reply.code(404).send({ error: 'not_found', message: 'Code inconnu ou expiré.' })
    return { code: r.code, status: r.status, ip: r.ip, userAgent: r.userAgent, createdAt: r.createdAt, expiresAt: r.expiresAt, durations: QR_DURATIONS }
  })
  app.post('/qr/:code/answer', { preHandler: requireFull }, async (req, reply) => {
    const body = parse(z.object({ approve: z.boolean(), durationSec: z.number().int().optional() }), req.body, reply)
    if (!body) return
    const r = answerQr((req.params as { code: string }).code, uid(req), body.approve, body.durationSec)
    if (r === 'not_found') return reply.code(404).send({ error: 'not_found', message: 'Code inconnu ou expiré.' })
    if (r === 'already_used') return reply.code(409).send({ error: 'already_used', message: 'Cette demande a déjà reçu une réponse.' })
    if (r === 'bad_duration') return reply.code(400).send({ error: 'bad_duration', message: 'Durée invalide.' })
    if (body.approve) audit('qr_approved', { userId: uid(req), ...where(req), detail: { durationSec: body.durationSec } })
    return { ok: true }
  })

  /** Demande d'appairage par code : quelle app la demande (avant de la valider sur /api/auth/device/approve) */
  app.get('/device/:code', { preHandler: requireUser }, async (req, reply) => {
    const code = (req.params as { code: string }).code.toUpperCase().replace(/[^A-Z0-9]/g, '')
    const d = pendingDevice(code)
    if (!d) return reply.code(404).send({ error: 'not_found', message: 'Code inconnu ou expiré.' })
    const c = d.clientId ? clientInfo(d.clientId) : undefined
    return { status: d.status, clientId: d.clientId, app: c?.name ?? d.clientId, icon: safeIcon(c?.icon ?? null), durations: DEVICE_DURATIONS }
  })
  app.post('/device/:code/duration', { preHandler: requireFull }, async (req, reply) => {
    const body = parse(z.object({ durationSec: z.number().int().nullable() }), req.body, reply)
    if (!body) return
    if (body.durationSec != null && !DEVICE_DURATIONS.includes(body.durationSec)) return reply.code(400).send({ error: 'bad_duration' })
    const code = (req.params as { code: string }).code.toUpperCase().replace(/[^A-Z0-9]/g, '')
    if (!setDeviceDuration(uid(req), code, body.durationSec)) return reply.code(404).send({ error: 'not_found', message: 'Code inconnu ou expiré.' })
    return { ok: true }
  })
  app.post('/device/:code/approved', { preHandler: requireFull }, async (req) => {
    audit('device_approved', { userId: uid(req), ...where(req), detail: { code: (req.params as { code: string }).code.slice(0, 12) } })
    return { ok: true }
  })

  // ---------------------------------------------------------------- administration

  app.get('/admin/overview', { preHandler: requireAdmin }, async () => {
    const one = (sql: string, ...a: unknown[]) => (db.prepare(sql).get(...a) as { n: number }).n
    const now = new Date().toISOString()
    const day = Date.now() - 86_400_000
    return {
      users: one('SELECT COUNT(*) AS n FROM "user"'),
      admins: one(`SELECT COUNT(*) AS n FROM "user" WHERE role = 'admin'`),
      banned: one('SELECT COUNT(*) AS n FROM "user" WHERE banned = 1'),
      twoFactor: one('SELECT COUNT(*) AS n FROM "user" WHERE twoFactorEnabled = 1'),
      passkeys: one('SELECT COUNT(DISTINCT userId) AS n FROM passkey'),
      sessions: one('SELECT COUNT(*) AS n FROM session WHERE expiresAt > ?', now),
      clients: one('SELECT COUNT(*) AS n FROM oauthClient'),
      devices: one('SELECT COUNT(DISTINCT clientId || authorizationCodeId || userId) AS n FROM oauthRefreshToken WHERE revoked IS NULL AND expiresAt > ?', now),
      signIns24h: one(`SELECT COUNT(*) AS n FROM audit WHERE kind = 'sign_in' AND at > ?`, day),
      failures24h: one(`SELECT COUNT(*) AS n FROM audit WHERE kind = 'sign_in_failed' AND at > ?`, day),
      invitesPending: one('SELECT COUNT(*) AS n FROM invitations WHERE used_at IS NULL AND revoked_at IS NULL AND expires_at > ?', Date.now()),
      recent: auditAll({ limit: 12 }),
      mail: mailEnabled(),
      features: authFeatures(),
    }
  })

  app.get('/admin/users', { preHandler: requireAdmin }, async (req) => {
    const q = String((req.query as { q?: string }).q ?? '').trim().toLowerCase()
    const rows = db
      .prepare(
        `SELECT u.id, u.name, u.email, u.emailVerified, u.role, u.banned, u.banReason, u.banExpires, u.twoFactorEnabled, u.createdAt,
           (SELECT COUNT(*) FROM passkey p WHERE p.userId = u.id) AS passkeys,
           (SELECT MAX(at) FROM audit a WHERE a.user_id = u.id AND a.kind = 'sign_in') AS lastSignIn
         FROM "user" u ${q ? 'WHERE lower(u.email) LIKE ? OR lower(u.name) LIKE ?' : ''} ORDER BY u.id LIMIT 500`,
      )
      .all(...(q ? [`%${q}%`, `%${q}%`] : [])) as Record<string, unknown>[]
    return rows.map((r) => ({ ...r, emailVerified: !!r.emailVerified, banned: !!r.banned && isBanned(r as { banned: number; banExpires: string | null }), twoFactorEnabled: !!r.twoFactorEnabled }))
  })

  app.get('/admin/users/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id)
    const u = db.prepare('SELECT id, name, email, emailVerified, image, role, banned, banReason, banExpires, twoFactorEnabled, createdAt, updatedAt FROM "user" WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined
    if (!u) return reply.code(404).send({ error: 'not_found' })
    const sessions = db
      .prepare('SELECT id, createdAt, updatedAt, expiresAt, ipAddress, userAgent, fixedUntil FROM session WHERE userId = ? AND expiresAt > ? ORDER BY updatedAt DESC')
      .all(id, new Date().toISOString())
    const accounts = (db.prepare('SELECT providerId, createdAt FROM account WHERE userId = ?').all(id) as { providerId: string; createdAt: string }[]).map((a) => ({ ...a }))
    const passkeys = db.prepare('SELECT id, name, deviceType, createdAt FROM passkey WHERE userId = ?').all(id)
    const apps = (db.prepare('SELECT clientId, createdAt FROM oauthConsent WHERE userId = ?').all(id) as { clientId: string; createdAt: string }[]).map((a) => ({ ...a, name: clientName(a.clientId) }))
    const devices = listDevices(id).map((d) => ({ ...d, app: clientName(d.clientId) }))
    return {
      user: { ...u, emailVerified: !!u.emailVerified, twoFactorEnabled: !!u.twoFactorEnabled, banned: !!u.banned },
      sessions,
      accounts,
      passkeys,
      apps,
      devices,
      activity: auditAll({ userId: id, limit: 60 }),
      invites: listInvites(id),
    }
  })
  app.delete('/admin/users/:id/devices/:key', { preHandler: requireAdmin }, async (req, reply) => {
    const { id, key } = req.params as { id: string; key: string }
    if (!revokeDevice(Number(id), key)) return reply.code(404).send({ error: 'not_found' })
    audit('device_revoked', { userId: Number(id), actorId: uid(req), ...where(req) })
    return { ok: true }
  })
  app.delete('/admin/users/:id/two-factor', { preHandler: requireAdmin }, async (req) => {
    const id = Number((req.params as { id: string }).id)
    db.transaction(() => {
      db.prepare('DELETE FROM twoFactor WHERE userId = ?').run(id)
      db.prepare('UPDATE "user" SET twoFactorEnabled = 0 WHERE id = ?').run(id)
    })()
    audit('twofa_disabled', { userId: id, actorId: uid(req), ...where(req), detail: { by: 'admin' } })
    return { ok: true }
  })
  app.delete('/admin/users/:id/passkeys/:pk', { preHandler: requireAdmin }, async (req, reply) => {
    const { id, pk } = req.params as { id: string; pk: string }
    if (!db.prepare('DELETE FROM passkey WHERE id = ? AND userId = ?').run(pk, Number(id)).changes) return reply.code(404).send({ error: 'not_found' })
    audit('passkey_removed', { userId: Number(id), actorId: uid(req), ...where(req), detail: { by: 'admin' } })
    return { ok: true }
  })

  // Apps clientes (OIDC)
  const CLIENT_COLS =
    'clientId, name, uri, icon, disabled, skipConsent, enableEndSession, redirectUris, postLogoutRedirectUris, backchannelLogoutUri, tokenEndpointAuthMethod, grantTypes, scopes, requirePKCE, applicationType, createdAt, updatedAt'
  const jsonList = (v: unknown) => {
    if (typeof v !== 'string' || !v) return []
    try {
      const a = JSON.parse(v)
      return Array.isArray(a) ? a : []
    } catch {
      return v.split(/[\s,]+/).filter(Boolean)
    }
  }
  const viewClient = (c: Record<string, unknown>) => ({
    clientId: c.clientId,
    name: c.name,
    uri: c.uri,
    icon: c.icon,
    disabled: !!c.disabled,
    skipConsent: !!c.skipConsent,
    enableEndSession: !!c.enableEndSession,
    redirectUris: jsonList(c.redirectUris),
    postLogoutRedirectUris: jsonList(c.postLogoutRedirectUris),
    backchannelLogoutUri: c.backchannelLogoutUri ?? null,
    tokenEndpointAuthMethod: c.tokenEndpointAuthMethod,
    public: c.tokenEndpointAuthMethod === 'none',
    grantTypes: jsonList(c.grantTypes),
    scopes: jsonList(c.scopes),
    requirePKCE: c.requirePKCE == null ? true : !!c.requirePKCE,
    applicationType: c.applicationType,
    createdAt: c.createdAt,
    access: clientAccess(String(c.clientId)),
    users: (db.prepare('SELECT COUNT(DISTINCT userId) AS n FROM oauthConsent WHERE clientId = ?').get(c.clientId) as { n: number }).n,
  })

  app.get('/admin/clients', { preHandler: requireAdmin }, async () => (db.prepare(`SELECT ${CLIENT_COLS} FROM oauthClient ORDER BY createdAt`).all() as Record<string, unknown>[]).map(viewClient))
  app.get('/admin/clients/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const c = db.prepare(`SELECT ${CLIENT_COLS} FROM oauthClient WHERE clientId = ?`).get((req.params as { id: string }).id) as Record<string, unknown> | undefined
    if (!c) return reply.code(404).send({ error: 'not_found' })
    return viewClient(c)
  })

  const uris = z.array(z.string().trim().min(1).max(500)).max(20)
  const clientBody = z.object({
    name: z.string().trim().min(1).max(80),
    uri: z.url().max(300).optional().or(z.literal('')),
    icon: z.string().max(300).optional().or(z.literal('')),
    redirectUris: uris.min(1),
    postLogoutRedirectUris: uris.optional(),
    backchannelLogoutUri: z.url().max(500).optional().or(z.literal('')),
    kind: z.enum(['web', 'public', 'device']),
    skipConsent: z.boolean().optional(),
    enableEndSession: z.boolean().optional(),
    disabled: z.boolean().optional(),
  })
  const grantsFor = (kind: 'web' | 'public' | 'device') =>
    kind === 'device' ? ['authorization_code', 'refresh_token', 'urn:ietf:params:oauth:grant-type:device_code'] : ['authorization_code', 'refresh_token']
  const apiError = (reply: FastifyReply, e: unknown) => {
    const err = e as { body?: { message?: string; error_description?: string }; message?: string }
    return reply.code(400).send({ error: 'invalid', message: err.body?.error_description ?? err.body?.message ?? err.message ?? 'Requête refusée.' })
  }

  app.post('/admin/clients', { preHandler: requireAdmin }, async (req, reply) => {
    const b = parse(clientBody, req.body, reply)
    if (!b) return
    try {
      const out = (await auth.api.adminCreateOAuthClient({
        headers: headersOf(req),
        body: {
          client_name: b.name,
          client_uri: b.uri || undefined,
          logo_uri: b.icon || undefined,
          redirect_uris: b.redirectUris,
          post_logout_redirect_uris: b.postLogoutRedirectUris?.length ? b.postLogoutRedirectUris : undefined,
          backchannel_logout_uri: b.backchannelLogoutUri || undefined,
          token_endpoint_auth_method: b.kind === 'web' ? 'client_secret_basic' : 'none',
          application_type: b.kind === 'web' ? 'web' : 'native',
          grant_types: grantsFor(b.kind),
          response_types: ['code'],
          scope: 'openid profile email offline_access',
          skip_consent: b.skipConsent ?? false,
          enable_end_session: b.enableEndSession ?? true,
          require_pkce: true,
        },
      })) as { client_id: string; client_secret?: string }
      audit('admin_client_created', { userId: uid(req), ...where(req), detail: { clientId: out.client_id, name: b.name } })
      return { clientId: out.client_id, clientSecret: out.client_secret ?? null }
    } catch (e) {
      return apiError(reply, e)
    }
  })

  app.patch('/admin/clients/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const id = (req.params as { id: string }).id
    const b = parse(clientBody.omit({ kind: true }).partial(), req.body, reply)
    if (!b) return
    try {
      await auth.api.adminUpdateOAuthClient({
        headers: headersOf(req),
        body: {
          client_id: id,
          update: {
            client_name: b.name,
            client_uri: b.uri === '' ? undefined : b.uri,
            logo_uri: b.icon === '' ? undefined : b.icon,
            redirect_uris: b.redirectUris,
            post_logout_redirect_uris: b.postLogoutRedirectUris?.length ? b.postLogoutRedirectUris : undefined,
            backchannel_logout_uri: b.backchannelLogoutUri || undefined,
            skip_consent: b.skipConsent,
            enable_end_session: b.enableEndSession,
            disabled: b.disabled,
          },
        },
      })
      // Champs vidés : la mise à jour de Better Auth ignore les valeurs absentes
      if (b.uri === '') db.prepare('UPDATE oauthClient SET uri = NULL WHERE clientId = ?').run(id)
      if (b.icon === '') db.prepare('UPDATE oauthClient SET icon = NULL WHERE clientId = ?').run(id)
      if (b.backchannelLogoutUri === '') db.prepare('UPDATE oauthClient SET backchannelLogoutUri = NULL WHERE clientId = ?').run(id)
      if (b.postLogoutRedirectUris && !b.postLogoutRedirectUris.length) db.prepare('UPDATE oauthClient SET postLogoutRedirectUris = NULL WHERE clientId = ?').run(id)
      // App désactivée : plus aucun jeton valable
      if (b.disabled) for (const t of ['oauthAccessToken', 'oauthRefreshToken']) db.prepare(`DELETE FROM ${t} WHERE clientId = ?`).run(id)
      audit('admin_client_updated', { userId: uid(req), ...where(req), detail: { clientId: id } })
      return { ok: true }
    } catch (e) {
      return apiError(reply, e)
    }
  })

  app.post('/admin/clients/:id/secret', { preHandler: requireAdmin }, async (req, reply) => {
    const id = (req.params as { id: string }).id
    try {
      const out = (await auth.api.rotateClientSecret({ headers: headersOf(req), body: { client_id: id } })) as { client_secret?: string }
      audit('admin_client_secret', { userId: uid(req), ...where(req), detail: { clientId: id } })
      return { clientSecret: out.client_secret ?? null }
    } catch (e) {
      return apiError(reply, e)
    }
  })

  app.delete('/admin/clients/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const id = (req.params as { id: string }).id
    try {
      await auth.api.deleteOAuthClient({ headers: headersOf(req), body: { client_id: id } })
    } catch (e) {
      return apiError(reply, e)
    }
    db.transaction(() => {
      for (const t of ['oauthAccessToken', 'oauthRefreshToken', 'oauthConsent']) db.prepare(`DELETE FROM ${t} WHERE clientId = ?`).run(id)
      db.prepare('DELETE FROM app_devices WHERE client_id = ?').run(id)
      db.prepare('DELETE FROM client_access WHERE client_id = ?').run(id)
      db.prepare('DELETE FROM client_access_users WHERE client_id = ?').run(id)
    })()
    audit('admin_client_deleted', { userId: uid(req), ...where(req), detail: { clientId: id } })
    return { ok: true }
  })

  app.put('/admin/clients/:id/access', { preHandler: requireAdmin }, async (req, reply) => {
    const id = (req.params as { id: string }).id
    const b = parse(z.object({ mode: z.enum(['all', 'admins', 'list']), users: z.array(z.number().int()).max(1000) }), req.body, reply)
    if (!b) return
    if (!clientInfo(id)) return reply.code(404).send({ error: 'not_found' })
    const before = clientAccess(id)
    setClientAccess(id, { mode: b.mode as AccessMode, users: b.users })
    // Comptes qui perdent l'accès : leurs jetons pour cette app sont retirés tout de suite
    const holders = (db.prepare('SELECT DISTINCT userId FROM oauthRefreshToken WHERE clientId = ?').all(id) as { userId: number }[]).map((r) => r.userId)
    for (const h of holders) {
      const u = db.prepare('SELECT id, role FROM "user" WHERE id = ?').get(h) as { id: number; role: string | null } | undefined
      const { canUseClient } = await import('./access')
      if (!u || !canUseClient(u, id)) dropAllTokens(h, id)
    }
    audit('admin_client_access', { userId: uid(req), ...where(req), detail: { clientId: id, from: before.mode, to: b.mode, users: b.users.length } })
    return { ok: true }
  })

  // Invitations (toutes) et journal
  app.get('/admin/invites', { preHandler: requireAdmin }, async () =>
    listInvites().map((i) => ({
      ...i,
      by: (db.prepare('SELECT name, email FROM "user" WHERE id = ?').get(i.createdBy) as { name: string; email: string } | undefined) ?? null,
      usedByUser: i.usedBy ? ((db.prepare('SELECT name, email FROM "user" WHERE id = ?').get(i.usedBy) as { name: string; email: string } | undefined) ?? null) : null,
    })),
  )
  app.get('/admin/audit', { preHandler: requireAdmin }, async (req) => {
    const q = req.query as { before?: string; kind?: string; user?: string; limit?: string }
    const rows = auditAll({ before: q.before ? Number(q.before) : undefined, kind: q.kind || undefined, userId: q.user ? Number(q.user) : undefined, limit: q.limit ? Number(q.limit) : 100 })
    const names = new Map<number, string>()
    const nameOf = (id: number | null) => {
      if (id == null) return null
      if (!names.has(id)) names.set(id, (db.prepare('SELECT email FROM "user" WHERE id = ?').get(id) as { email: string } | undefined)?.email ?? `#${id}`)
      return names.get(id)!
    }
    return rows.map((r) => ({ ...r, user: nameOf(r.userId), actor: r.actorId !== r.userId ? nameOf(r.actorId) : null }))
  })
}
