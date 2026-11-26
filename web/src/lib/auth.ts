// Client Better Auth : connexion, 2FA, passkeys, sessions, administration, consentement OIDC.
import { oauthProviderClient } from '@better-auth/oauth-provider/client'
import { passkeyClient } from '@better-auth/passkey/client'
import { adminClient, twoFactorClient } from 'better-auth/client/plugins'
import { createAuthClient } from 'better-auth/react'

export const authClient = createAuthClient({
  baseURL: window.location.origin,
  basePath: '/api/auth',
  plugins: [twoFactorClient(), passkeyClient(), adminClient(), oauthProviderClient()],
})

type AuthError = { status?: number; code?: string; message?: string } | null | undefined

const MESSAGES: Record<string, string> = {
  INVALID_EMAIL_OR_PASSWORD: 'Adresse e-mail ou mot de passe incorrect.',
  INVALID_PASSWORD: 'Mot de passe incorrect.',
  PASSWORD_COMPROMISED: 'Ce mot de passe apparaît dans des fuites de données connues : choisis-en un autre.',
  PASSWORD_TOO_SHORT: 'Le mot de passe doit faire au moins 10 caractères.',
  PASSWORD_TOO_LONG: 'Le mot de passe est trop long.',
  INVALID_CODE: 'Code incorrect.',
  INVALID_TWO_FACTOR_COOKIE: 'La vérification a expiré : reconnecte-toi.',
  TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE: 'Trop de codes faux : reconnecte-toi.',
  ACCOUNT_TEMPORARILY_LOCKED: 'Trop de codes faux : la double authentification est bloquée quelques minutes.',
  TOTP_ALREADY_ENABLED: 'La double authentification est déjà active.',
  INVALID_BACKUP_CODE: 'Code de secours incorrect ou déjà utilisé.',
  BANNED_USER: 'Ce compte est suspendu.',
  SESSION_EXPIRED: 'Pour cette action, reconnecte-toi (session de plus de 24 h).',
  SOCIAL_ACCOUNT_ALREADY_LINKED: 'Ce compte est déjà relié à un autre utilisateur.',
  FAILED_TO_UNLINK_LAST_ACCOUNT: 'Impossible de retirer ta dernière méthode de connexion.',
  MISSING_RESPONSE: 'Valide le captcha.',
  VERIFICATION_FAILED: 'Le captcha n’a pas pu être vérifié, réessaie.',
  SERVICE_UNAVAILABLE: 'Le service de captcha ne répond pas, réessaie.',
  USER_ALREADY_EXISTS: 'Un compte existe déjà avec cette adresse.',
  INVALID_TOKEN: 'Lien invalide ou expiré.',
  YOU_CANNOT_BAN_YOURSELF: 'Tu ne peux pas te suspendre toi-même.',
}

/** Message français pour une erreur Better Auth */
export function authErrorMessage(error: AuthError, fallback = 'Une erreur est survenue, réessaie.') {
  if (!error) return fallback
  if (error.status === 429) return 'Trop de tentatives : réessaie dans quelques minutes.'
  if (error.code && MESSAGES[error.code]) return MESSAGES[error.code]
  return error.message || fallback
}

/** Adresse interne sûre (pas de redirection ouverte) */
export const safeNext = (next: string | null | undefined, fallback = '/') =>
  next && next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/\\') ? next : fallback
