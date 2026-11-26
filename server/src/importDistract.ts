// Reprise des comptes de DISTRACT dans CONNECT. (mêmes identifiants : le « sub » OIDC reste le numéro du compte DISTRACT).
// Repris : comptes (rôle, suspension), mots de passe (empreintes telles quelles), liaisons Discord / Google (sans leurs
// jetons), 2FA TOTP et codes de secours si le secret de DISTRACT est fourni (sinon la 2FA est désactivée, à refaire).
// Non repris : passkeys (liées au domaine distract.inferi.fr), sessions, jetons et apps de DISTRACT.
import Database from 'better-sqlite3'
import { symmetricDecrypt, symmetricEncrypt } from 'better-auth/crypto'
import { audit } from './audit'
import { auth } from './auth'
import { db } from './db'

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

export async function importDistract(file: string, distractSecret: string | null) {
  const src = new Database(file, { readonly: true, fileMustExist: true })
  const ctx = await auth.$context
  const users = src.prepare('SELECT id, name, email, emailVerified, image, createdAt, updatedAt, role, banned, banReason, banExpires, twoFactorEnabled FROM "user" ORDER BY id').all() as UserRow[]
  const accounts = src.prepare('SELECT userId, providerId, accountId, password, scope, createdAt, updatedAt FROM account').all() as Record<string, string | number | null>[]
  const twofa = src.prepare('SELECT userId, secret, backupCodes, verified FROM twoFactor').all() as { userId: number; secret: string; backupCodes: string; verified: number | null }[]
  const passkeys = (src.prepare('SELECT COUNT(*) AS n FROM passkey').get() as { n: number }).n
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

  const report = { users: 0, skipped: 0, passwords: 0, linked: 0, twoFactor: 0, twoFactorDropped: 0, passkeysNotMoved: passkeys }
  db.transaction(() => {
    for (const u of users) {
      const here = db.prepare('SELECT id, email FROM "user" WHERE id = ? OR lower(email) = lower(?)').all(u.id, u.email) as { id: number; email: string }[]
      if (here.some((h) => h.id === u.id && h.email.toLowerCase() === u.email.toLowerCase())) {
        // Compte déjà là (créé à la main dans CONNECT.) : son mot de passe reste, ses liaisons Discord / Google manquantes s'ajoutent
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
    }
  })()
  return report
}
