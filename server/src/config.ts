// Configuration de CONNECT. : tout passe par des variables d'environnement (voir deploy/connect.env.example).
import path from 'node:path'

const env = process.env
const pair = (a?: string, b?: string) => (a && b ? { clientId: a, clientSecret: b } : null)
const list = (v?: string) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean)

const publicUrl = (env.CONNECT_URL ?? 'http://localhost:3100').replace(/\/+$/, '')

function mailConfig() {
  const from = env.MAIL_FROM
  if (!from) return null
  if (env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS)
    return {
      kind: 'smtp' as const,
      from,
      host: env.SMTP_HOST,
      port: Number(env.SMTP_PORT ?? 587),
      secure: env.SMTP_SECURE === '1' || Number(env.SMTP_PORT) === 465,
      user: env.SMTP_USER,
      pass: env.SMTP_PASS,
    }
  if (env.RESEND_API_KEY) return { kind: 'resend' as const, from, key: env.RESEND_API_KEY }
  return null
}

export const config = {
  /** Adresse publique (https://connect.inferi.fr) : émetteur OIDC, origine des cookies et des passkeys */
  publicUrl,
  host: env.HOST ?? '127.0.0.1',
  port: Number(env.PORT ?? 3100),
  dataDir: env.DATA_DIR ?? path.resolve('data'),
  /** Secret de signature (sessions, chiffrement) ; sinon généré dans DATA_DIR/auth.secret */
  authSecret: env.AUTH_SECRET || null,
  /** Compte qui garde toujours le rôle admin */
  adminEmail: (env.ADMIN_EMAIL ?? '').trim().toLowerCase(),
  secureCookies: env.SECURE_COOKIES ? env.SECURE_COOKIES === '1' : publicUrl.startsWith('https://'),
  /** Proxys de confiance (IP ou plage), pour lire l'IP du client dans X-Forwarded-For */
  trustProxy: list(env.TRUST_PROXY),
  sessionDays: Number(env.SESSION_DAYS ?? 30),
  /** Domaine des passkeys : par défaut le nom d'hôte ; « inferi.fr » les rend utilisables sur tous ses sous-domaines */
  passkeyRpId: env.PASSKEY_RP_ID || new URL(publicUrl).hostname,
  /** Hôtes où une app web peut recevoir le retour en http (essais en réseau local) ; vide = https exigé */
  httpRedirectHosts: list(env.ALLOW_HTTP_REDIRECT_HOSTS).map((h) => h.toLowerCase()),
  /** Origines supplémentaires admises (développement : http://localhost:5174) */
  extraOrigins: list(env.EXTRA_ORIGINS),
  hcaptcha: env.HCAPTCHA_SITE_KEY && env.HCAPTCHA_SECRET ? { siteKey: env.HCAPTCHA_SITE_KEY, secret: env.HCAPTCHA_SECRET } : null,
  discord: pair(env.DISCORD_CLIENT_ID, env.DISCORD_CLIENT_SECRET),
  google: pair(env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET),
  mail: mailConfig(),
  /** Invitations qu'un compte (non admin) peut émettre par semaine ; 0 = réservé aux admins */
  invitesPerWeek: Number(env.INVITES_PER_WEEK ?? 3),
  timeZone: env.CONNECT_TZ ?? 'Europe/Paris',
  /** Inscription : « open » = chacun crée son compte (l'accès aux apps reste à part), « invite » = sur invitation seulement */
  signup: env.SIGNUP === 'invite' ? ('invite' as const) : ('open' as const),
  /**
   * Apps maison reliées à CONNECT. (SERVICE_APPS=distract,…) : chacune a son jeton d'API de service
   * (SERVICE_TOKEN_<ID>, qui signe aussi les événements qu'elle reçoit) et l'adresse de son webhook (EVENT_HOOK_<ID>).
   */
  serviceApps: list(env.SERVICE_APPS).map((clientId) => {
    const key = clientId.toUpperCase().replace(/[^A-Z0-9]/g, '_')
    return { clientId, token: env[`SERVICE_TOKEN_${key}`] || null, hook: env[`EVENT_HOOK_${key}`] || null }
  }),
  /** Apps qu'une connexion par QR code (accès prêté) peut ouvrir : l'app reçoit un accès qui finit à la même date */
  qrClients: list(env.QR_CLIENTS),
  /**
   * App Links Android : les QR codes de connexion (/link) s'ouvrent dans ces apps (ex. DISTRACT, qui les valide au nom du
   * compte). Paquets et empreintes SHA-256 du certificat de signature, publiés dans /.well-known/assetlinks.json
   */
  androidPackages: list(env.ANDROID_APP_PACKAGES),
  androidCertSha256: list(env.ANDROID_CERT_SHA256),
}

export type MailConfig = NonNullable<ReturnType<typeof mailConfig>>
