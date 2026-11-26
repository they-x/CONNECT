// CONNECT. (Better Auth) : mot de passe + hCaptcha, Discord / Google (liaison seulement), passkeys, TOTP, codes par
// e-mail, rôles et administration, fournisseur OpenID Connect (code + PKCE, appairage par code RFC 8628, jetons de
// rafraîchissement). Repris du portail d'identité de DISTRACT, dont il prend la suite.
import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto'
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { getOAuthProviderApi, oauthDeviceAuthorization, oauthProvider, type OAuthOptions } from '@better-auth/oauth-provider'
import { passkey } from '@better-auth/passkey'
import { compare } from 'bcryptjs'
import { betterAuth, type BetterAuthOptions, type BetterAuthPlugin } from 'better-auth'
import { APIError, createAuthEndpoint, createAuthMiddleware, getSessionFromCtx, sessionMiddleware } from 'better-auth/api'
import { deleteSessionCookie, setSessionCookie } from 'better-auth/cookies'
import { generateRandomString, hashPassword, verifyPassword } from 'better-auth/crypto'
import { getMigrations } from 'better-auth/db/migration'
import { admin, captcha, haveIBeenPwned, jwt, twoFactor } from 'better-auth/plugins'
import { z } from 'zod'
import { canUseClient, deleteClientAccess } from './access'
import { audit, CLIENT_IP_HEADER, origin, type AuditKind } from './audit'
import { config } from './config'
import { db } from './db'
import { cleanDeviceName, dropAllTokens, expiredFamily, noteDevice, pendingDevice, takeDeviceDuration } from './devices'
import { otpByMail, sendMail, sendMailSoon } from './mail'
import { consumeInvite, findInvite } from './invites'
import { claimQr } from './qr'

function authSecret() {
  if (config.authSecret) return config.authSecret
  const file = path.join(config.dataDir, 'auth.secret')
  if (!existsSync(file)) {
    writeFileSync(file, randomBytes(48).toString('base64'), { mode: 0o600 })
    console.log('[auth] secret généré :', file)
  }
  chmodSync(file, 0o600)
  return readFileSync(file, 'utf8').trim()
}

export const publicUrl = new URL(config.publicUrl)
/** Origines d'où l'interface est servie : seules autorisées à écrire avec la session */
export const appOrigins = new Set([config.publicUrl, ...config.extraOrigins])

// ---------------------------------------------------------------- mots de passe

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>

/** Empreintes d'avant Better Auth (« scrypt$sel$hash ») reprises de DISTRACT */
async function verifyLegacy(password: string, stored: string) {
  const [, saltB64, hashB64] = stored.split('$')
  if (!saltB64 || !hashB64) return false
  const expected = Buffer.from(hashB64, 'base64')
  const actual = await scrypt(password, Buffer.from(saltB64, 'base64'), expected.length)
  return timingSafeEqual(actual, expected)
}

export async function assertStrongPassword(password: string) {
  if (password.length < 10) throw new Error('10 caractères minimum')
  if (password.length > 128) throw new Error('128 caractères maximum')
  const { isPasswordCompromised } = await import('better-auth/plugins/haveibeenpwned')
  if (await isPasswordCompromised(password)) throw new Error('Ce mot de passe apparaît dans des fuites de données connues : choisis-en un autre.')
}

// ---------------------------------------------------------------- clients OIDC (lecture directe)

interface ClientRow {
  clientId: string
  name: string | null
  grantTypes: string | null
  disabled: number | null
}
const clientRow = (clientId: string) => db.prepare('SELECT clientId, name, grantTypes, disabled FROM oauthClient WHERE clientId = ?').get(clientId) as ClientRow | undefined
const grantsOf = (c?: ClientRow) => {
  try {
    return c?.grantTypes ? (JSON.parse(c.grantTypes) as string[]) : []
  } catch {
    return []
  }
}
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code'

const userRow = (id: number | string) =>
  db.prepare('SELECT id, email, name, role, banned, banExpires FROM "user" WHERE id = ?').get(Number(id)) as
    | { id: number; email: string; name: string; role: string | null; banned: number | null; banExpires: number | string | null }
    | undefined
export const isBanned = (u: { banned: number | null; banExpires: number | string | null }) =>
  !!u.banned && (u.banExpires == null || new Date(u.banExpires).getTime() > Date.now())

const providerApi = (ctx: Parameters<typeof getOAuthProviderApi>[0]) => {
  const opts = (ctx.context.getPlugin('oauth-provider') as unknown as { options: OAuthOptions<string[]> }).options
  return getOAuthProviderApi(ctx, opts)
}

// ---------------------------------------------------------------- 2FA aussi après Discord / Google

/**
 * Better Auth ne demande le code qu'après un mot de passe : un compte protégé resterait ouvert à qui contrôle son
 * Discord ou son Google. Au retour OAuth, la session tout juste créée est retirée et l'écran de connexion demande le code.
 */
const socialTwoFactor = (): BetterAuthPlugin => ({
  id: 'connect-social-2fa',
  hooks: {
    after: [
      {
        matcher: (ctx) => !!ctx.path?.startsWith('/callback/'),
        handler: createAuthMiddleware(async (ctx) => {
          const data = ctx.context.newSession
          if (!data || !(data.user as { twoFactorEnabled?: boolean }).twoFactorEnabled) return
          deleteSessionCookie(ctx, true)
          await ctx.context.internalAdapter.deleteSession(data.session.token)
          ctx.context.setNewSession(null)
          const maxAge = 600
          const cookie = ctx.context.createAuthCookie('two_factor', { maxAge })
          const identifier = `2fa-${generateRandomString(20)}`
          const expiresAt = new Date(Date.now() + maxAge * 1000)
          await ctx.context.internalAdapter.createVerificationValue({ value: String(data.user.id), identifier, expiresAt })
          await ctx.context.internalAdapter.createVerificationValue({ value: '0', identifier: `2fa-attempts-${identifier}`, expiresAt })
          await ctx.setSignedCookie(cookie.name, identifier, ctx.context.secret, cookie.attributes)
          // Retour prévu (page de connexion d'une autorisation OIDC, ou page demandée) gardé pour après le code
          const returned = ctx.context.returned as { headers?: Headers } | undefined
          const prev = new URL(returned?.headers?.get('location') ?? ctx.context.responseHeaders?.get('location') ?? '/', config.publicUrl)
          const target = prev.origin === publicUrl.origin && prev.pathname === '/login' ? new URLSearchParams(prev.search) : new URLSearchParams()
          if (prev.origin === publicUrl.origin && prev.pathname !== '/login') target.set('next', prev.pathname + prev.search)
          target.delete('error')
          target.set('mfa', '1')
          throw ctx.redirect(`/login?${target}`)
        }),
      },
    ],
  },
})

// ---------------------------------------------------------------- confirmation d'identité

/** Autoriser un appareil ou toucher à l'administration exige une identité confirmée il y a moins de 5 min */
export const REAUTH_MS = 5 * 60_000
/** Session → dernière confirmation par mot de passe (passkeys et reconnexions créent une session neuve) */
const reauthAt = new Map<string, number>()

export const identityConfirmed = (session: { id: string | number; createdAt: Date | string }) =>
  Math.max(new Date(session.createdAt).getTime(), reauthAt.get(String(session.id)) ?? 0) >= Date.now() - REAUTH_MS

const deviceReauth = (): BetterAuthPlugin => ({
  id: 'connect-reauth',
  endpoints: {
    connectConfirmIdentity: createAuthEndpoint(
      '/connect/confirm-identity',
      { method: 'POST', body: z.object({ password: z.string().min(1).max(256) }), use: [sessionMiddleware] },
      async (ctx) => {
        const session = ctx.context.session
        const account = (await ctx.context.internalAdapter.findAccounts(session.user.id)).find((a) => a.providerId === 'credential' && a.password)
        if (!account?.password) throw new APIError('BAD_REQUEST', { code: 'NO_PASSWORD', message: 'Ce compte n’a pas de mot de passe : utilise ta passkey ou reconnecte-toi.' })
        if (!(await ctx.context.password.verify({ hash: account.password, password: ctx.body.password })))
          throw new APIError('BAD_REQUEST', { code: 'INVALID_PASSWORD', message: 'Mot de passe incorrect.' })
        for (const [k, t] of reauthAt) if (t < Date.now() - REAUTH_MS) reauthAt.delete(k)
        reauthAt.set(String(session.session.id), Date.now())
        return ctx.json({ ok: true })
      },
    ),
  },
  hooks: {
    before: [
      {
        matcher: (ctx) => ctx.path === '/device/approve',
        handler: createAuthMiddleware(async (ctx) => {
          const s = await getSessionFromCtx(ctx)
          if (!s) return
          if (!identityConfirmed(s.session)) throw new APIError('FORBIDDEN', { code: 'REAUTH_REQUIRED', message: 'Confirme ton identité pour autoriser cet appareil.' })
        }),
      },
    ],
  },
})

// ---------------------------------------------------------------- connexion par QR code

/**
 * Une session ouverte par QR code est un accès prêté : elle ne peut pas s'en fabriquer un durable (passkey, compte
 * relié, appareil ou autre QR validés, autorisation d'une app) ni toucher à la sécurité du compte ou à l'administration.
 */
const qrRestricted = (p: string) =>
  (p.startsWith('/passkey/') && !p.includes('authenticat')) ||
  ['/link-social', '/unlink-account', '/change-password', '/set-password', '/change-email', '/update-user', '/revoke-session', '/revoke-sessions', '/revoke-other-sessions', '/device/approve', '/connect/confirm-identity', '/oauth2/authorize', '/oauth2/consent', '/oauth2/delete-consent'].includes(p) ||
  /^\/two-factor\/(enable|disable|generate-backup-codes|get-totp-uri|view-backup-codes)$/.test(p) ||
  p.startsWith('/admin/') ||
  /^\/oauth2\/(create-client|update-client|delete-client|client\/rotate-secret|get-clients)$/.test(p)

const qrLogin = (): BetterAuthPlugin => ({
  id: 'connect-qr-login',
  endpoints: {
    connectQrClaim: createAuthEndpoint('/connect/qr-claim', { method: 'POST', body: z.object({ token: z.string().min(20).max(100) }), requireHeaders: true }, async (ctx) => {
      // Seule la page de connexion de CONNECT. relève une demande (pas un site tiers qui connaîtrait le jeton)
      if (!appOrigins.has(ctx.headers?.get('origin') ?? '')) throw new APIError('FORBIDDEN', { code: 'BAD_ORIGIN', message: 'Origine refusée.' })
      const r = claimQr(ctx.body.token)
      if (r.status !== 'approved' || !r.userId || !r.durationSec) return ctx.json({ status: r.status })
      const user = await ctx.context.internalAdapter.findUserById(String(r.userId))
      const u = userRow(r.userId)
      if (!user || !u || isBanned(u)) return ctx.json({ status: 'denied' })
      const until = new Date(Date.now() + r.durationSec * 1000)
      const session = await ctx.context.internalAdapter.createSession(user.id, false, { expiresAt: until, fixedUntil: until.getTime() }, true)
      await setSessionCookie(ctx, { session, user }, false, { maxAge: r.durationSec })
      audit('sign_in', { userId: user.id, ...origin(ctx.headers), detail: { method: 'qr', until: until.getTime() } })
      return ctx.json({ status: 'approved', expiresAt: until.getTime() })
    }),
  },
  hooks: {
    before: [
      {
        matcher: (ctx) => !!ctx.path && qrRestricted(ctx.path),
        handler: createAuthMiddleware(async (ctx) => {
          const s = await getSessionFromCtx(ctx).catch(() => null)
          if ((s?.session as { fixedUntil?: number | null } | undefined)?.fixedUntil)
            throw new APIError('FORBIDDEN', { code: 'QR_SESSION_RESTRICTED', message: 'Impossible depuis une connexion par QR code : connecte-toi normalement.' })
        }),
      },
    ],
  },
})

// ---------------------------------------------------------------- inscription sur invitation

const invitedSignUp = (): BetterAuthPlugin => ({
  id: 'connect-register',
  endpoints: {
    connectRegister: createAuthEndpoint(
      '/connect/register',
      {
        method: 'POST',
        requireHeaders: true,
        body: z.object({ invite: z.string().min(10).max(100), email: z.email().max(200), name: z.string().trim().min(1).max(60), password: z.string().min(1).max(128) }),
      },
      async (ctx) => {
        if (!appOrigins.has(ctx.headers?.get('origin') ?? '')) throw new APIError('FORBIDDEN', { code: 'BAD_ORIGIN', message: 'Origine refusée.' })
        const invite = findInvite(ctx.body.invite)
        if (!invite) throw new APIError('BAD_REQUEST', { code: 'INVALID_INVITE', message: 'Invitation invalide, expirée ou déjà utilisée.' })
        const email = ctx.body.email.trim().toLowerCase()
        if (invite.email && invite.email !== email) throw new APIError('BAD_REQUEST', { code: 'INVITE_EMAIL', message: 'Cette invitation est réservée à une autre adresse.' })
        try {
          await assertStrongPassword(ctx.body.password)
        } catch (e) {
          throw new APIError('BAD_REQUEST', { code: 'WEAK_PASSWORD', message: (e as Error).message })
        }
        let user
        try {
          // Adresse vérifiée d'office si l'invitation lui était réservée (le lien est arrivé dans cette boîte)
          user = await createAccount(email, ctx.body.name, ctx.body.password, 'user', invite.email === email)
        } catch (e) {
          throw new APIError('BAD_REQUEST', { code: 'EMAIL_TAKEN', message: (e as Error).message })
        }
        if (!consumeInvite(invite.id, Number(user.id))) {
          await ctx.context.internalAdapter.deleteUser(user.id)
          throw new APIError('BAD_REQUEST', { code: 'INVALID_INVITE', message: 'Invitation déjà utilisée.' })
        }
        const where = origin(ctx.headers)
        audit('account_created', { userId: user.id, actorId: user.id, ...where, detail: { invite: invite.id, by: invite.createdBy } })
        audit('invite_used', { userId: invite.createdBy, actorId: user.id, ...where, detail: { invite: invite.id, account: user.id } })
        if (config.mail && !user.emailVerified) await auth.api.sendVerificationEmail({ body: { email, callbackURL: '/' } }).catch(() => undefined)
        const session = await ctx.context.internalAdapter.createSession(user.id, false)
        await setSessionCookie(ctx, { session, user }, false)
        audit('sign_in', { userId: user.id, ...where, detail: { method: 'register' } })
        return ctx.json({ ok: true })
      },
    ),
  },
})

// ---------------------------------------------------------------- droits par app, jetons, appareils

/**
 * Une app refusée à un compte ne s'autorise pas (page « Accès refusé » au lieu du consentement), ne s'appaire pas, et
 * ne renouvelle plus ses jetons. Un jeton de rafraîchissement rejoué trop tard ne coupe que son appareil (le fournisseur
 * supprimerait sinon tous les jetons du compte pour cette app) ; un appareil arrivé à sa fin d'accès est déconnecté.
 */
const accessGuard = (): BetterAuthPlugin => ({
  id: 'connect-access',
  hooks: {
    before: [
      {
        matcher: (ctx) => ctx.path === '/oauth2/authorize' || ctx.path === '/device/approve',
        handler: createAuthMiddleware(async (ctx) => {
          const s = await getSessionFromCtx(ctx).catch(() => null)
          if (!s) return
          const user = { id: s.user.id, role: (s.user as { role?: string }).role }
          if (ctx.path === '/device/approve') {
            const userCode = String((ctx.body as { userCode?: unknown } | undefined)?.userCode ?? '')
            const app = pendingDevice(userCode)?.clientId
            if (app && !canUseClient(user, app)) throw new APIError('FORBIDDEN', { code: 'ACCESS_DENIED', message: 'Ton compte n’a pas accès à cette application.' })
            return
          }
          const clientId = String((ctx.query as Record<string, unknown> | undefined)?.client_id ?? '')
          if (clientId && !canUseClient(user, clientId)) throw ctx.redirect(`/acces-refuse?app=${encodeURIComponent(clientId)}`)
        }),
      },
      {
        matcher: (ctx) => ctx.path === '/oauth2/token',
        handler: createAuthMiddleware(async (ctx) => {
          const body = ctx.body as { grant_type?: string; refresh_token?: string; client_id?: string } | undefined
          if (body?.grant_type !== 'refresh_token' || !body.refresh_token) return
          const stored = (await providerApi(ctx).hashToken(body.refresh_token, 'refresh_token')) as string
          const row = db
            .prepare('SELECT userId, clientId, authorizationCodeId AS family, revoked, rotatedAt, rotationReplayExpiresAt FROM oauthRefreshToken WHERE token = ?')
            .get(stored) as { userId: number; clientId: string; family: string | null; revoked: string | null; rotatedAt: string | null; rotationReplayExpiresAt: string | null } | undefined
          if (!row) return
          const deny = (why: string) => {
            console.warn(`[auth] renouvellement refusé (${row.clientId}, compte ${row.userId}) : ${why}`)
            return new APIError('BAD_REQUEST', { error: 'invalid_grant', error_description: 'refresh token revoked' })
          }
          const u = userRow(row.userId)
          if (!u || isBanned(u)) throw deny('compte suspendu ou supprimé')
          if (!canUseClient(u, row.clientId)) throw deny('accès à l’app retiré')
          if (expiredFamily(row.userId, row.clientId, row.family)) throw deny('fin d’accès de l’appareil atteinte')
          if (!row.revoked) return
          if (row.rotatedAt && row.rotationReplayExpiresAt && new Date(row.rotationReplayExpiresAt).getTime() >= Date.now()) return
          if (row.family && row.rotatedAt) {
            const now = new Date().toISOString()
            for (const t of ['oauthRefreshToken', 'oauthAccessToken'])
              db.prepare(`UPDATE "${t}" SET revoked = ? WHERE userId = ? AND clientId = ? AND authorizationCodeId = ? AND revoked IS NULL`).run(now, row.userId, row.clientId, row.family)
          }
          throw deny(row.rotatedAt ? 'jeton déjà utilisé, appareil déconnecté' : 'appareil révoqué')
        }),
      },
    ],
    after: [
      {
        matcher: (ctx) => ctx.path === '/oauth2/token',
        handler: createAuthMiddleware(async (ctx) => {
          const body = (ctx.body ?? {}) as { grant_type?: string; device_code?: string }
          const out = ctx.context.returned as { access_token?: string; refresh_token?: string } | undefined
          if (!out?.access_token) return
          // L'app vient de la ligne du jeton : une app à secret s'identifie dans l'en-tête Authorization, pas dans le corps
          const stored = (await providerApi(ctx).hashToken(out.access_token, 'access_token')) as string
          const owner = db.prepare('SELECT userId, clientId FROM oauthAccessToken WHERE token = ?').get(stored) as { userId: number | string | null; clientId: string } | undefined
          if (!owner?.userId) return
          // Une app qui garde l'accès (offline_access) vit plus longtemps que la session du navigateur qui l'a autorisée :
          // ses jetons en sont détachés et se coupent par appareil, mot de passe, retrait de l'accès ou suspension du compte
          if (out.refresh_token)
            for (const t of ['oauthAccessToken', 'oauthRefreshToken'])
              db.prepare(`UPDATE ${t} SET sessionId = NULL WHERE sessionId IS NOT NULL AND clientId = ? AND userId = ?`).run(owner.clientId, owner.userId)
          const duration = body.grant_type === DEVICE_GRANT && body.device_code ? takeDeviceDuration(body.device_code) : null
          if (out.refresh_token || duration) noteDevice(Number(owner.userId), owner.clientId, stored, cleanDeviceName(ctx.headers?.get('x-device-name')), duration)
        }),
      },
    ],
  },
})

// ---------------------------------------------------------------- journal et effets des actions sensibles

type Ctx = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0]

const AUDITED: Record<string, AuditKind> = {
  '/sign-out': 'sign_out',
  '/change-password': 'password_changed',
  '/reset-password': 'password_reset',
  '/two-factor/enable': 'twofa_enabled',
  '/two-factor/disable': 'twofa_disabled',
  '/passkey/verify-registration': 'passkey_added',
  '/passkey/delete-passkey': 'passkey_removed',
  '/unlink-account': 'social_unlinked',
  '/revoke-session': 'session_revoked',
  '/revoke-sessions': 'session_revoked',
  '/revoke-other-sessions': 'session_revoked',
  '/oauth2/delete-consent': 'consent_revoked',
  '/admin/create-user': 'admin_user_created',
  '/admin/update-user': 'admin_user_updated',
  '/admin/set-role': 'admin_user_updated',
  '/admin/ban-user': 'admin_user_banned',
  '/admin/unban-user': 'admin_user_unbanned',
  '/admin/remove-user': 'admin_user_removed',
  '/admin/set-user-password': 'admin_password_set',
  '/admin/revoke-user-sessions': 'admin_sessions_revoked',
  '/admin/revoke-user-session': 'admin_sessions_revoked',
  '/oauth2/create-client': 'admin_client_created',
  '/admin/oauth2/create-client': 'admin_client_created',
  '/oauth2/update-client': 'admin_client_updated',
  '/admin/oauth2/update-client': 'admin_client_updated',
  '/oauth2/delete-client': 'admin_client_deleted',
  '/oauth2/client/rotate-secret': 'admin_client_secret',
}

const SIGN_IN: Record<string, string> = {
  '/sign-in/email': 'password',
  '/passkey/verify-authentication': 'passkey',
  '/two-factor/verify-totp': '2fa-totp',
  '/two-factor/verify-otp': '2fa-email',
  '/two-factor/verify-backup-code': '2fa-backup',
}

const failed = (ctx: Ctx) => ctx.context.returned instanceof Error || ctx.context.returned instanceof APIError

const connectAudit = (): BetterAuthPlugin => ({
  id: 'connect-audit',
  hooks: {
    after: [
      {
        matcher: (ctx) => !!ctx.path && (ctx.path in SIGN_IN || ctx.path.startsWith('/callback/')),
        handler: createAuthMiddleware(async (ctx) => {
          const where = origin(ctx.headers)
          const method = SIGN_IN[ctx.path] ?? `social:${ctx.path.slice('/callback/'.length)}`
          const s = ctx.context.newSession
          if (s) return audit('sign_in', { userId: s.user.id, ...where, detail: { method } })
          if (ctx.path === '/sign-in/email' && failed(ctx)) {
            const email = String((ctx.body as { email?: unknown } | undefined)?.email ?? '').toLowerCase()
            const u = db.prepare('SELECT id FROM "user" WHERE lower(email) = ?').get(email) as { id: number } | undefined
            if (u) audit('sign_in_failed', { userId: u.id, ...where, detail: { method } })
          }
        }),
      },
      {
        matcher: (ctx) => !!ctx.path && ctx.path in AUDITED,
        handler: createAuthMiddleware(async (ctx) => {
          if (failed(ctx)) return
          const kind = AUDITED[ctx.path]
          const actor = ctx.context.session?.user.id ?? (await getSessionFromCtx(ctx).catch(() => null))?.user.id ?? null
          const body = (ctx.body ?? {}) as Record<string, unknown>
          const target = typeof body.userId === 'string' || typeof body.userId === 'number' ? body.userId : null
          const detail: Record<string, unknown> = {}
          for (const k of ['role', 'banReason', 'client_id', 'clientId', 'providerId', 'client_name', 'email']) if (typeof body[k] === 'string') detail[k] = body[k]
          if (ctx.path === '/admin/create-user') {
            const created = (ctx.context.returned as { user?: { id?: string | number } } | undefined)?.user?.id
            if (created) detail.userId = created
          }
          audit(kind, { userId: target ?? actor, actorId: actor, ...origin(ctx.headers), detail: Object.keys(detail).length ? detail : null })
          // Effets : un compte suspendu, supprimé, ou dont le mot de passe change, perd l'accès de toutes ses apps
          if (ctx.path === '/admin/ban-user' || ctx.path === '/admin/set-user-password' || ctx.path === '/admin/revoke-user-sessions') if (target) dropAllTokens(target)
          if (ctx.path === '/admin/remove-user' && target) {
            dropAllTokens(target)
            db.prepare('DELETE FROM client_access_users WHERE user_id = ?').run(Number(target))
            db.prepare('DELETE FROM mail_prefs WHERE user_id = ?').run(Number(target))
          }
          if ((ctx.path === '/change-password' || ctx.path === '/reset-password') && actor) dropAllTokens(actor)
          if (ctx.path === '/oauth2/delete-client' && typeof body.client_id === 'string') deleteClientAccess(body.client_id)
        }),
      },
    ],
  },
})

// ---------------------------------------------------------------- configuration

const socialProviders: NonNullable<BetterAuthOptions['socialProviders']> = {}
// Liaison depuis un compte connecté uniquement : jamais de création de compte ni de liaison automatique
if (config.discord) socialProviders.discord = { ...config.discord, disableSignUp: true, disableImplicitSignUp: true }
if (config.google) socialProviders.google = { ...config.google, disableSignUp: true, disableImplicitSignUp: true, prompt: 'select_account' }

const options = {
  appName: 'CONNECT.',
  baseURL: config.publicUrl,
  basePath: '/api/auth',
  secret: authSecret(),
  database: db,
  telemetry: { enabled: false },
  trustedOrigins: [...appOrigins],
  emailAndPassword: {
    enabled: true,
    // Pas d'inscription libre : sur invitation (POST /api/register) ou par un admin
    disableSignUp: true,
    minPasswordLength: 10,
    maxPasswordLength: 128,
    revokeSessionsOnPasswordReset: true,
    ...(config.mail
      ? {
          resetPasswordTokenExpiresIn: 30 * 60,
          sendResetPassword: async ({ user, url }: { user: { email: string }; url: string }) =>
            sendMailSoon(user.email, 'Réinitialisation de ton mot de passe CONNECT.', `Choisis un nouveau mot de passe dans les 30 minutes :\n${url}\n\nSi tu n’as rien demandé, ignore ce message.`),
        }
      : {}),
    password: {
      hash: hashPassword,
      verify: ({ hash, password }: { hash: string; password: string }) => {
        if (hash.startsWith('scrypt$')) return verifyLegacy(password, hash)
        // Empreintes bcrypt (comptes repris d'Oculus par DISTRACT)
        if (/^\$2[aby]\$/.test(hash)) return compare(password, hash)
        return verifyPassword({ hash, password })
      },
    },
  },
  ...(config.mail
    ? {
        emailVerification: {
          sendVerificationEmail: async ({ user, url }: { user: { email: string }; url: string }) =>
            sendMailSoon(user.email, 'Confirme ton adresse CONNECT.', `Confirme ton adresse e-mail :\n${url}`),
        },
      }
    : {}),
  socialProviders,
  account: {
    accountLinking: { enabled: true, disableImplicitLinking: true, allowDifferentEmails: true, updateUserInfoOnLink: false },
    encryptOAuthTokens: true,
  },
  user: {
    changeEmail: { enabled: false },
    deleteUser: { enabled: false },
  },
  databaseHooks: {
    session: {
      update: {
        // Le rafraîchissement d'une session ne dépasse jamais sa fin fixée (connexion par QR code)
        before: async (data, ctx) => {
          const fixed = (ctx?.context.session?.session as { fixedUntil?: number | null } | undefined)?.fixedUntil
          if (fixed && data.expiresAt && new Date(data.expiresAt).getTime() > fixed) return { data: { ...data, expiresAt: new Date(fixed) } }
        },
      },
    },
  },
  session: {
    expiresIn: config.sessionDays * 86_400,
    updateAge: 86_400,
    // Opérations sensibles (mot de passe, 2FA, passkeys) : session de moins de 24 h
    freshAge: 86_400,
    additionalFields: {
      /** Connexion par QR code : fin fixée par l'appareil qui l'a validée (ms), jamais repoussée */
      fixedUntil: { type: 'number', required: false, input: false },
    },
  },
  rateLimit: {
    enabled: true,
    storage: 'database',
    window: 60,
    max: 150,
    customRules: {
      '/sign-in/*': { window: 300, max: 10 },
      '/connect/confirm-identity': { window: 300, max: 5 },
      '/connect/qr-claim': { window: 60, max: 40 },
      '/connect/register': { window: 900, max: 10 },
      '/two-factor/*': { window: 300, max: 10 },
      '/passkey/*': { window: 60, max: 30 },
      '/change-password': { window: 600, max: 5 },
      '/request-password-reset': { window: 900, max: 5 },
      '/send-verification-email': { window: 900, max: 5 },
      '/link-social': { window: 300, max: 10 },
      // Par adresse : un foyer entier (téléphones, TV, ordinateurs) partage la même
      '/oauth2/token': { window: 60, max: 240 },
      '/device/code': { window: 300, max: 10 },
      '/device': { window: 60, max: 20 },
      '/device/*': { window: 60, max: 20 },
    },
  },
  advanced: {
    cookiePrefix: 'connect',
    useSecureCookies: config.secureCookies,
    ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
    // Identifiants numériques, comme DISTRACT (mêmes identifiants après la reprise des comptes)
    database: { generateId: 'serial', validateSchema: false },
  },
  // Le plugin JWT ne sert qu'à signer les jetons OIDC : pas de jeton de session à la demande
  disabledPaths: ['/token'],
  plugins: [
    admin({ defaultRole: 'user', adminRoles: ['admin'], bannedUserMessage: 'Ce compte est suspendu.', allowImpersonatingAdmins: false }),
    twoFactor({
      issuer: 'CONNECT.',
      trustDeviceMaxAge: 30 * 86_400,
      ...(config.mail
        ? {
            otpOptions: {
              storeOTP: 'hashed' as const,
              period: 5,
              allowedAttempts: 5,
              sendOTP: ({ user, otp }: { user: { id: string | number; email: string; emailVerified: boolean }; otp: string }) => {
                if (!user.emailVerified || !otpByMail(Number(user.id)))
                  throw APIError.from('FORBIDDEN', { message: 'Les codes par e-mail sont désactivés sur ce compte.', code: 'EMAIL_OTP_DISABLED' })
                return sendMail(user.email, 'Ton code de connexion CONNECT.', `Ton code, valable 5 minutes : ${otp}`)
              },
            },
          }
        : {}),
    }),
    passkey({
      rpID: config.passkeyRpId,
      rpName: 'CONNECT.',
      origin: [...appOrigins],
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
    }),
    haveIBeenPwned({ customPasswordCompromisedMessage: 'Ce mot de passe apparaît dans des fuites de données connues : choisis-en un autre.' }),
    ...(config.hcaptcha ? [captcha({ provider: 'hcaptcha', secretKey: config.hcaptcha.secret, siteKey: config.hcaptcha.siteKey, endpoints: ['/sign-in/email', '/connect/register'] })] : []),
    // Avant oauthProvider : la session d'un retour Discord / Google doit être retirée (2FA) avant que l'autorisation reprenne
    socialTwoFactor(),
    deviceReauth(),
    qrLogin(),
    invitedSignUp(),
    accessGuard(),
    connectAudit(),
    jwt(),
    oauthProvider({
      loginPage: '/login',
      consentPage: '/consent',
      scopes: ['openid', 'profile', 'email', 'offline_access'],
      allowDynamicClientRegistration: false,
      // https exigé pour les apps web, sauf hôtes déclarés pour des essais en réseau local
      allowInsecureRedirectUri: (url) => config.httpRedirectHosts.includes(url.hostname.toLowerCase()),
      // Jetons d'accès courts (révocation rapide) ; les apps se maintiennent avec le jeton de rafraîchissement
      accessTokenExpiresIn: 900,
      // Appareil peu utilisé (TV, ordinateur des vacances) : six mois sans ouvrir l'app avant de redemander la connexion
      refreshTokenExpiresIn: 180 * 86_400,
      // Réponse perdue pendant un renouvellement : l'app qui rejoue le même jeton reçoit la même réponse
      refreshTokenReuseInterval: 3600,
      // Seul un administrateur enregistre, consulte ou supprime les apps clientes
      clientPrivileges: ({ user }) => (user as { role?: string } | undefined)?.role === 'admin',
      customIdTokenClaims: ({ user }) => ({ role: (user as { role?: string }).role ?? 'user' }),
      customUserInfoClaims: ({ user }) => ({ role: (user as { role?: string }).role ?? 'user' }),
    }),
    // Appairage par code (TV, ordinateur) : l'appareil affiche un code et un QR, un appareil connecté valide sur /device
    oauthDeviceAuthorization({
      verificationUri: '/device',
      expiresIn: '10m',
      interval: '5s',
      userCodeLength: 8,
      validateClient: (clientId) => {
        const c = clientRow(clientId)
        return !!c && !c.disabled && grantsOf(c).includes(DEVICE_GRANT)
      },
    }),
  ],
} satisfies BetterAuthOptions

export const auth = betterAuth(options)

export const authFeatures = () => ({
  discord: !!config.discord,
  google: !!config.google,
  hcaptchaSiteKey: config.hcaptcha?.siteKey ?? null,
  mail: !!config.mail,
  invitesPerWeek: config.invitesPerWeek,
})

// ---------------------------------------------------------------- démarrage

export async function initAuth() {
  const { runMigrations } = await getMigrations(auth.options)
  await runMigrations()
  if (config.adminEmail) {
    const r = db.prepare(`UPDATE "user" SET role = 'admin' WHERE lower(email) = ? AND (role IS NULL OR role <> 'admin')`).run(config.adminEmail)
    if (r.changes) console.log(`[auth] rôle admin rendu à ${config.adminEmail}`)
  }
  if (!config.hcaptcha) console.warn('[auth] hCaptcha non configuré : connexion sans captcha')
  if (!config.mail) console.warn('[auth] e-mail non configuré : ni vérification d’adresse, ni mot de passe oublié, ni codes par e-mail')
}

// ---------------------------------------------------------------- comptes

export async function createAccount(email: string, name: string, password: string | null, role: 'user' | 'admin', emailVerified: boolean) {
  const ctx = await auth.$context
  email = email.trim().toLowerCase()
  if (db.prepare('SELECT 1 FROM "user" WHERE lower(email) = ?').get(email)) throw new Error('Un compte existe déjà avec cette adresse')
  if (password) await assertStrongPassword(password)
  const user = await ctx.internalAdapter.createUser({ email, name: name.trim() || email.split('@')[0], emailVerified, role }, { method: 'admin' } as never)
  if (password) await ctx.internalAdapter.linkAccount({ userId: user.id, providerId: 'credential', accountId: String(user.id), password: await hashPassword(password) })
  return user
}

export async function setPassword(email: string, password: string) {
  const ctx = await auth.$context
  const row = db.prepare('SELECT id FROM "user" WHERE lower(email) = ?').get(email.trim().toLowerCase()) as { id: number } | undefined
  if (!row) throw new Error('Compte introuvable')
  await assertStrongPassword(password)
  const hash = await hashPassword(password)
  const updated = db.prepare(`UPDATE account SET password = ?, updatedAt = ? WHERE userId = ? AND providerId = 'credential'`).run(hash, new Date().toISOString(), row.id)
  if (!updated.changes) await ctx.internalAdapter.linkAccount({ userId: String(row.id), providerId: 'credential', accountId: String(row.id), password: hash })
  // Un nouveau mot de passe déconnecte partout, apps comprises
  await ctx.internalAdapter.deleteUserSessions(String(row.id))
  dropAllTokens(row.id)
}
