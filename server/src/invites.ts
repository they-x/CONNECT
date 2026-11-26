// Invitations : pas d'inscription libre. Un admin (ou un compte, dans la limite de son quota hebdomadaire) crée une clé
// valable 7 jours et à usage unique ; seule son empreinte est gardée. Une invitation peut être réservée à une adresse.
import { createHash, randomBytes } from 'node:crypto'
import { config } from './config'
import { db } from './db'

const VALID_MS = 7 * 86_400_000
const hash = (key: string) => createHash('sha256').update(key.trim()).digest('hex')

export interface InviteRow {
  id: number
  createdBy: number
  email: string | null
  note: string | null
  createdAt: number
  expiresAt: number
  usedBy: number | null
  usedAt: number | null
  revokedAt: number | null
}

const SELECT = 'SELECT id, created_by AS createdBy, email, note, created_at AS createdAt, expires_at AS expiresAt, used_by AS usedBy, used_at AS usedAt, revoked_at AS revokedAt FROM invitations'

/** Début de la semaine en cours (lundi 0 h, heure de Paris approximée par l'heure locale du serveur) */
function weekStart() {
  const d = new Date()
  const day = (d.getDay() + 6) % 7
  d.setHours(0, 0, 0, 0)
  d.setDate(d.getDate() - day)
  return d.getTime()
}

export function quotaOf(userId: number, isAdmin: boolean) {
  if (isAdmin) return { limit: null as number | null, used: 0, left: null as number | null }
  const used = (db.prepare('SELECT COUNT(*) AS n FROM invitations WHERE created_by = ? AND created_at >= ?').get(userId, weekStart()) as { n: number }).n
  return { limit: config.invitesPerWeek, used, left: Math.max(0, config.invitesPerWeek - used) }
}

export function createInvite(userId: number, isAdmin: boolean, email: string | null, note: string | null) {
  const q = quotaOf(userId, isAdmin)
  if (q.left === 0) return null
  const key = `cx_${randomBytes(24).toString('base64url')}`
  const now = Date.now()
  const r = db
    .prepare('INSERT INTO invitations (key_hash, created_by, email, note, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(hash(key), userId, email?.trim().toLowerCase() || null, note?.trim().slice(0, 120) || null, now, now + VALID_MS)
  return { id: Number(r.lastInsertRowid), key, url: `${config.publicUrl}/register?invite=${encodeURIComponent(key)}`, expiresAt: now + VALID_MS }
}

export const listInvites = (userId?: number) =>
  (userId == null ? db.prepare(`${SELECT} ORDER BY created_at DESC LIMIT 300`).all() : db.prepare(`${SELECT} WHERE created_by = ? ORDER BY created_at DESC LIMIT 100`).all(userId)) as InviteRow[]

export function revokeInvite(id: number, userId: number | null) {
  const r = db
    .prepare(`UPDATE invitations SET revoked_at = ? WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL${userId == null ? '' : ' AND created_by = ?'}`)
    .run(...(userId == null ? [Date.now(), id] : [Date.now(), id, userId]))
  return r.changes > 0
}

/** Invitation utilisable (null sinon) */
export function findInvite(key: string) {
  if (!/^cx_[\w-]{20,60}$/.test(key.trim())) return null
  const row = db.prepare(`${SELECT} WHERE key_hash = ?`).get(hash(key)) as InviteRow | undefined
  if (!row || row.usedAt || row.revokedAt || row.expiresAt < Date.now()) return null
  return row
}

/** Consomme l'invitation (une seule fois, même si deux inscriptions arrivent ensemble) */
export function consumeInvite(id: number, userId: number) {
  return db.prepare('UPDATE invitations SET used_by = ?, used_at = ? WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL').run(userId, Date.now(), id).changes > 0
}
