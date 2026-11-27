// Dates, durées et appareils en français
const rtf = new Intl.RelativeTimeFormat('fr', { numeric: 'auto' })
const df = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' })
const dtf = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

type When = string | number | Date | null | undefined
export const toMs = (v: When) => (v == null ? 0 : typeof v === 'number' ? v : new Date(v).getTime())

export function ago(v: When) {
  const t = toMs(v)
  if (!t) return '—'
  const s = (t - Date.now()) / 1000
  const a = Math.abs(s)
  if (a < 60) return 'à l’instant'
  if (a < 3600) return rtf.format(Math.round(s / 60), 'minute')
  if (a < 86_400) return rtf.format(Math.round(s / 3600), 'hour')
  if (a < 30 * 86_400) return rtf.format(Math.round(s / 86_400), 'day')
  return df.format(t)
}
export const date = (v: When) => (toMs(v) ? df.format(toMs(v)) : '—')
export const dateTime = (v: When) => (toMs(v) ? dtf.format(toMs(v)) : '—')

export function durationLabel(sec: number | null) {
  if (sec == null) return 'Jusqu’à déconnexion'
  if (sec < 86_400) return `${sec / 3600} h`
  const d = sec / 86_400
  return d === 1 ? '1 jour' : `${d} jours`
}

/** « Firefox · Windows » à partir d'un User-Agent */
export function device(ua: string | null | undefined) {
  if (!ua) return 'Appareil inconnu'
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /OPR\//.test(ua)
      ? 'Opera'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Chrome\//.test(ua)
          ? 'Chrome'
          : /Safari\//.test(ua)
            ? 'Safari'
            : /okhttp|Dalvik/i.test(ua)
              ? 'App Android'
              : /curl|node|undici/i.test(ua)
                ? 'Programme'
                : 'Navigateur'
  const os = /Android/.test(ua)
    ? 'Android'
    : /iPhone|iPad/.test(ua)
      ? 'iOS'
      : /Windows/.test(ua)
        ? 'Windows'
        : /Mac OS X|Macintosh/.test(ua)
          ? 'macOS'
          : /CrOS/.test(ua)
            ? 'ChromeOS'
            : /Linux/.test(ua)
              ? 'Linux'
              : ''
  return os ? `${browser} · ${os}` : browser
}

export const AUDIT_LABELS: Record<string, string> = {
  sign_in: 'Connexion',
  sign_in_failed: 'Échec de connexion',
  sign_out: 'Déconnexion',
  account_created: 'Compte créé',
  password_changed: 'Mot de passe changé',
  password_reset: 'Mot de passe réinitialisé',
  twofa_enabled: 'Double authentification activée',
  twofa_disabled: 'Double authentification désactivée',
  passkey_added: 'Passkey ajoutée',
  passkey_removed: 'Passkey retirée',
  social_linked: 'Compte relié',
  social_unlinked: 'Compte délié',
  session_revoked: 'Session fermée',
  device_approved: 'Appareil autorisé',
  device_revoked: 'Appareil déconnecté',
  qr_approved: 'Connexion par QR validée',
  consent_revoked: 'Accès d’une app retiré',
  invite_created: 'Invitation créée',
  invite_used: 'Invitation utilisée',
  invite_revoked: 'Invitation annulée',
  admin_user_created: 'Compte créé (admin)',
  admin_user_updated: 'Compte modifié (admin)',
  admin_user_banned: 'Compte suspendu',
  admin_user_unbanned: 'Compte rétabli',
  admin_user_removed: 'Compte supprimé',
  admin_password_set: 'Mot de passe défini (admin)',
  admin_sessions_revoked: 'Sessions fermées (admin)',
  admin_client_created: 'App créée',
  admin_client_updated: 'App modifiée',
  admin_client_deleted: 'App supprimée',
  admin_client_secret: 'Secret d’app renouvelé',
  admin_client_access: 'Accès d’une app modifié',
  admin_access_granted: 'Accès à une app donné',
  admin_access_revoked: 'Accès à une app retiré',
  admin_policy_changed: 'Règle d’accès d’une app modifiée',
  admin_group_changed: 'Groupe modifié',
  access_requested: 'Accès demandé',
  access_request_decided: 'Demande d’accès traitée',
  invite_redeemed: 'Invitation utilisée',
}

export const METHOD_LABELS: Record<string, string> = {
  password: 'mot de passe',
  passkey: 'passkey',
  qr: 'QR code',
  register: 'inscription',
  connect: 'CONNECT.',
  '2fa-totp': 'code 2FA',
  '2fa-email': 'code par e-mail',
  '2fa-backup': 'code de secours',
  'social:discord': 'Discord',
  'social:google': 'Google',
}

export function auditText(r: { kind: string; detail: Record<string, unknown> | null }) {
  const label = AUDIT_LABELS[r.kind] ?? r.kind
  const m = r.detail?.method
  return typeof m === 'string' ? `${label} · ${METHOD_LABELS[m] ?? m}` : label
}
