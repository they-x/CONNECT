// Connexion par QR code (ordinateur de passage, navigateur d'un autre) : la page de connexion affiche un QR et un code,
// un appareil déjà connecté le valide et choisit combien de temps l'accès dure. Le navigateur demandeur (seul à
// connaître le jeton secret) relève alors une session qui finit à la date choisie, sans prolongation possible.
import { randomBytes, randomInt } from 'node:crypto'
import { config } from './config'

/** Durées proposées (secondes) : la valeur envoyée doit en faire partie */
export const QR_DURATIONS = [3600, 4 * 3600, 86_400, 7 * 86_400, 30 * 86_400]
const REQUEST_MS = 5 * 60_000
const MAX_PER_IP = 5
const MAX_PENDING = 500
/** Sans voyelles ni caractères ambigus (0/O, 1/I) */
const ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ23456789'

export interface QrRequest {
  code: string
  token: string
  ip: string
  userAgent: string
  createdAt: number
  expiresAt: number
  status: 'pending' | 'approved' | 'denied' | 'claimed'
  userId?: number
  durationSec?: number
}

const byCode = new Map<string, QrRequest>()
const byToken = new Map<string, QrRequest>()

function sweep() {
  const now = Date.now()
  for (const r of byCode.values())
    if (r.expiresAt < now) {
      byCode.delete(r.code)
      byToken.delete(r.token)
    }
}

const newCode = () => Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')
export const normalizeQrCode = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8)

export function createQr(ip: string, userAgent: string) {
  sweep()
  const mine = [...byCode.values()].filter((r) => r.ip === ip && r.status === 'pending')
  if (mine.length >= MAX_PER_IP || byCode.size >= MAX_PENDING) return null
  let code = newCode()
  while (byCode.has(code)) code = newCode()
  const now = Date.now()
  const r: QrRequest = { code, token: randomBytes(32).toString('base64url'), ip, userAgent: userAgent.slice(0, 300), createdAt: now, expiresAt: now + REQUEST_MS, status: 'pending' }
  byCode.set(code, r)
  byToken.set(r.token, r)
  return { code, token: r.token, url: `${config.publicUrl}/link?code=${code}`, expiresAt: r.expiresAt }
}

export function findQr(code: string) {
  sweep()
  return byCode.get(normalizeQrCode(code)) ?? null
}

export function answerQr(code: string, userId: number, approve: boolean, durationSec?: number) {
  const r = findQr(code)
  if (!r) return 'not_found' as const
  if (r.status !== 'pending') return 'already_used' as const
  if (!approve) {
    r.status = 'denied'
    return 'ok' as const
  }
  if (!durationSec || !QR_DURATIONS.includes(durationSec)) return 'bad_duration' as const
  r.status = 'approved'
  r.userId = userId
  r.durationSec = durationSec
  // Laisse au navigateur le temps de relever la validation, pas plus
  r.expiresAt = Math.min(r.expiresAt, Date.now() + 60_000)
  return 'ok' as const
}

/** Session à créer pour ce jeton si la demande a été validée ; la demande est consommée (usage unique) */
export function claimQr(token: string): { status: QrRequest['status'] | 'expired'; userId?: number; durationSec?: number } {
  sweep()
  const r = byToken.get(token)
  if (!r) return { status: 'expired' }
  if (r.status !== 'approved') return { status: r.status }
  r.status = 'claimed'
  byCode.delete(r.code)
  byToken.delete(r.token)
  return { status: 'approved', userId: r.userId, durationSec: r.durationSec }
}
