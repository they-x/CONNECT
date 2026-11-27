// Reprise des comptes de DISTRACT dans CONNECT. (mêmes identifiants : le « sub » OIDC reste le numéro du compte DISTRACT).
// Repris : comptes (rôle, suspension), mots de passe (empreintes telles quelles), liaisons Discord / Google (sans leurs
// jetons), 2FA TOTP et codes de secours si le secret de DISTRACT est fourni (sinon la 2FA est désactivée, à refaire).
// Non repris : passkeys (liées au domaine distract.inferi.fr), sessions, jetons et apps de DISTRACT.
// Relancé : ajoute les comptes créés depuis, et reporte sur un compte déjà repris ce qui a changé dans DISTRACT depuis
// (profil, rôle, suspension, mot de passe), seulement si DISTRACT est plus récent que CONNECT. (sinon on garde CONNECT.).
// Avec le secret de DISTRACT, ses invitations sont reprises aussi : leurs clés (d1.…) restent valables ici.
import { createHmac } from 'node:crypto'
import Database from 'better-sqlite3'
import { symmetricDecrypt, symmetricEncrypt } from 'better-auth/crypto'
import { audit } from './audit'
import { auth } from './auth'
import { db } from './db'
import { grant } from './access'
import { emitUser } from './events'
import { inviteKeyHash } from './invites'

interface UserRow {
  id: number
  name: string
  email: string
  emailVerified: number
  image: string | null
  createdAt: string
  updatedAt: string
  role: string | null
  banned: number | null
  banReason: string | null
  banExpires: string | null
  twoFactorEnabled: number | null
}

/**
 * `clientId` : l'app DISTRACT dans CONNECT. ; ses comptes y reçoivent l'accès (rôle de DISTRACT : un admin de DISTRACT
 * devient admin de l'app), et ses invitations y donnent accès.
 */
export async function importDistract(file: string, distractSecret: string | null, clientId: string | null = null) {
  const src = new Database(file, { readonly: true, fileMustExist: true })
  const ctx = await auth.$context
  const users = src.prepare('SELECT id, name, email, emailVerified, image, createdAt, updatedAt, role, banned, banReason, banExpires, twoFactorEnabled FROM "user" ORDER BY id').all() as UserRow[]
  const accounts = src.prepare('SELECT userId, providerId, accountId, password, scope, createdAt, updatedAt FROM account').all() as Record<string, string | number | null>[]
  const twofa = src.prepare('SELECT userId, secret, backupCodes, verified FROM twoFactor').all() as { userId: number; secret: string; backupCodes: string; verified: number | null }[]
  const passkeys = (src.prepare('SELECT COUNT(*) AS n FROM passkey').get() as { n: number }).n
  const hasInvites = !!src.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'invitations'`).get()
  const invites = hasInvites
    ? (src.prepare('SELECT id, issuer, createdAt, expiresAt, redeemedBy, redeemedAt, revokedAt FROM invitations').all() as {
        id: string
        issuer: number | null
        createdAt: number
        expiresAt: number
        redeemedBy: number | null
        redeemedAt: number | null
        revokedAt: number | null
      }[])
    : []
  src.close()

  // 2FA : secrets déchiffrés avec la clé de DISTRACT puis rechiffrés avec celle de CONNECT. (hors transaction : asynchrone)
  const moved = new Map<number, { secret: string; backupCodes: string; verified: number | null }>()
  if (distractSecret)
    for (const t of twofa) {
      try {
        const secret = await symmetricDecrypt({ key: distractSecret, data: t.secret })
        const codes = await symmetricDecrypt({ key: distractSecret, data: t.backupCodes })
        moved.set(t.userId, {
          secret: await symmetricEncrypt({ key: ctx.secretConfig, data: secret }),
          backupCodes: await symmetricEncrypt({ key: ctx.secretConfig, data: codes }),
          verified: t.verified,
        })
      } catch {
        console.warn(`2FA du compte ${t.userId} illisible (secret de DISTRACT incorrect ?) : désactivée`)
      }
    }

  const report = { users: 0, skipped: 0, updated: 0, passwordsUpdated: 0, passwords: 0, linked: 0, twoFactor: 0, twoFactorDropped: 0, passkeysNotMoved: passkeys, invites: 0, grants: 0 }
  const touched = new Set<number>()
  const time = (v: unknown) => (v == null ? 0 : new Date(typeof v === 'number' ? v : String(v)).getTime() || 0)
  db.transaction(() => {
    for (const u of users) {
      const here = db.prepare('SELECT id, email FROM "user" WHERE id = ? OR lower(email) = lower(?)').all(u.id, u.email) as { id: number; email: string }[]
      if (here.some((h) => h.id === u.id && h.email.toLowerCase() === u.email.toLowerCase())) {
        // Déjà là : ce qui a changé dans DISTRACT depuis la reprise (DISTRACT plus récent) est reporté
        const mine = db.prepare('SELECT updatedAt FROM "user" WHERE id = ?').get(u.id) as { updatedAt: unknown }
        if (time(u.updatedAt) > time(mine.updatedAt)) {
          db.prepare('UPDATE "user" SET name = ?, emailVerified = ?, image = ?, role = ?, banned = ?, banReason = ?, banExpires = ?, updatedAt = ? WHERE id = ?').run(
            u.name, u.emailVerified ? 1 : 0, u.image, u.role ?? 'user', u.banned ? 1 : 0, u.banReason, u.banExpires, u.updatedAt, u.id,
          )
          touched.add(u.id)
          report.updated++
        }
        const theirs = accounts.find((x) => x.userId === u.id && x.providerId === 'credential' && x.password)
        const ours = db.prepare(`SELECT id, password, updatedAt FROM account WHERE userId = ? AND providerId = 'credential'`).get(u.id) as { id: number; password: string | null; updatedAt: unknown } | undefined
        if (theirs && (!ours || (ours.password !== theirs.password && time(theirs.updatedAt) > time(ours.updatedAt)))) {
          if (ours) db.prepare('UPDATE account SET password = ?, updatedAt = ? WHERE id = ?').run(theirs.password, theirs.updatedAt, ours.id)
          else db.prepare(`INSERT INTO account (accountId, providerId, userId, password, createdAt, updatedAt) VALUES (?, 'credential', ?, ?, ?, ?)`).run(String(u.id), u.id, theirs.password, theirs.createdAt, theirs.updatedAt)
          report.passwordsUpdated++
        }
        // Liaisons Discord / Google manquantes ajoutées
        for (const a of accounts.filter((x) => x.userId === u.id && x.providerId !== 'credential')) {
          const known = db.prepare('SELECT 1 FROM account WHERE userId = ? AND providerId = ?').get(u.id, a.providerId)
          const taken = db.prepare('SELECT 1 FROM account WHERE providerId = ? AND accountId = ?').get(a.providerId, a.accountId)
          if (known || taken) continue
          db.prepare('INSERT INTO account (accountId, providerId, userId, scope, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)').run(a.accountId, a.providerId, u.id, a.scope, a.createdAt, a.updatedAt)
          report.linked++
        }
        report.skipped++
        continue
      }
      if (here.length) throw new Error(`Conflit pour le compte ${u.id} (${u.email}) : identifiant ou adresse déjà pris dans CONNECT. Import annulé, rien n'a été écrit.`)
      const has2fa = !!u.twoFactorEnabled && moved.has(u.id)
      db.prepare(
        'INSERT INTO "user" (id, name, email, emailVerified, image, createdAt, updatedAt, role, banned, banReason, banExpires, twoFactorEnabled) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ).run(u.id, u.name, u.email.toLowerCase(), u.emailVerified ? 1 : 0, u.image, u.createdAt, u.updatedAt, u.role ?? 'user', u.banned ? 1 : 0, u.banReason, u.banExpires, has2fa ? 1 : 0)
      report.users++
      if (u.twoFactorEnabled && !has2fa) report.twoFactorDropped++
      if (has2fa) {
        const t = moved.get(u.id)!
        db.prepare('INSERT INTO twoFactor (secret, backupCodes, userId, verified) VALUES (?, ?, ?, ?)').run(t.secret, t.backupCodes, u.id, t.verified ?? 1)
        report.twoFactor++
      }
      for (const a of accounts.filter((x) => x.userId === u.id)) {
        db.prepare('INSERT INTO account (accountId, providerId, userId, password, scope, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
          a.accountId,
          a.providerId,
          u.id,
          a.providerId === 'credential' ? a.password : null,
          a.providerId === 'credential' ? null : a.scope,
          a.createdAt,
          a.updatedAt,
        )
        if (a.providerId === 'credential') report.passwords++
        else report.linked++
      }
      audit('account_created', { userId: u.id, actorId: null, detail: { from: 'distract' } })
      touched.add(u.id)
    }

    // Invitations de DISTRACT : la clé se recalcule avec son secret (HMAC de l'identifiant), seule l'empreinte est gardée
    if (distractSecret) {
      const firstAdmin = (db.prepare(`SELECT id FROM "user" WHERE role = 'admin' ORDER BY id LIMIT 1`).get() as { id: number } | undefined)?.id
      for (const i of invites) {
        const sig = createHmac('sha256', distractSecret).update(`distract-invitation-v1:${i.id}`).digest('base64url')
        const keyHash = inviteKeyHash(`d1.${i.id}.${sig}`)
        if (db.prepare('SELECT 1 FROM invitations WHERE key_hash = ?').get(keyHash)) continue
        const by = i.issuer ?? firstAdmin
        if (by == null) continue
        const r = db
          .prepare('INSERT INTO invitations (key_hash, created_by, email, note, created_at, expires_at, used_by, used_at, revoked_at, apps, uses) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(keyHash, by, 'Reprise de DISTRACT', i.createdAt, i.expiresAt, i.redeemedBy, i.redeemedAt, i.revokedAt, JSON.stringify(clientId ? [clientId] : []), i.redeemedAt ? 1 : 0)
        if (i.redeemedBy && i.redeemedAt && db.prepare('SELECT 1 FROM "user" WHERE id = ?').get(i.redeemedBy))
          db.prepare('INSERT OR IGNORE INTO invite_uses (invite_id, user_id, at) VALUES (?, ?, ?)').run(Number(r.lastInsertRowid), i.redeemedBy, i.redeemedAt)
        report.invites++
      }
    }

    // Accès à l'app DISTRACT : chaque compte de DISTRACT le garde, avec son rôle (jamais réduit s'il existe déjà)
    if (clientId)
      for (const u of users) {
        if (!db.prepare('SELECT 1 FROM "user" WHERE id = ?').get(u.id)) continue
        const had = db.prepare('SELECT 1 FROM app_grants WHERE client_id = ? AND user_id = ? AND revoked_at IS NULL').get(clientId, u.id)
        grant(clientId, u.id, { role: u.role === 'admin' ? 'admin' : 'user', source: 'import', note: 'Compte repris de DISTRACT' })
        if (!had) {
          report.grants++
          touched.add(u.id)
        }
      }
  })()
  // Les apps maison reçoivent l'état des comptes ajoutés ou modifiés
  for (const id of touched) emitUser(id)
  return report
}
