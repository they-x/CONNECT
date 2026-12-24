// Invitations : une clé qui donne accès à une ou plusieurs apps (avec un rôle dans ces apps, une durée d'accès
// éventuelle, et en option l'entrée dans un groupe). Valable 7 jours, à usage unique ou à N utilisations, réservable à
// une adresse. Seule l'empreinte de la clé est gardée. Une personne sans compte le crée avec la clé ; une personne déjà
// inscrite la saisit (ou suit le lien) et reçoit l'accès. Quand l'inscription est sur invitation (SIGNUP=invite), une
// clé sans app sert seulement à créer un compte.
// Qui peut inviter à une app : ses admins et les admins de CONNECT. sans limite ; ses membres si la règle de l'app le
// permet, dans un quota par semaine et par app.
import { createHash, randomBytes } from 'node:crypto'
import { accessOf, addMember, grant, policyOf, type AppRole } from './access'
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
  apps: string[]
  groupId: number | null
  appRole: AppRole
  maxUses: number
  uses: number
  accessDays: number | null
}

const SELECT = `SELECT id, created_by AS createdBy, email, note, created_at AS createdAt, expires_at AS expiresAt, used_by AS usedBy, used_at AS usedAt,
  revoked_at AS revokedAt, apps, group_id AS groupId, app_role AS appRole, max_uses AS maxUses, uses, access_days AS accessDays FROM invitations`

const toInvite = (r: Omit<InviteRow, 'apps'> & { apps: string }): InviteRow => {
  let apps: string[] = []
  try {
    apps = JSON.parse(r.apps) as string[]
  } catch {
    /* clé ancienne */
  }
  return { ...r, apps }
}

/** Début de la semaine en cours (lundi 0 h, heure locale du serveur) */
function weekStart() {
  const d = new Date()
  const day = (d.getDay() + 6) % 7
  d.setHours(0, 0, 0, 0)
  d.setDate(d.getDate() - day)
  return d.getTime()
}

const resetAt = (userId: number) => (db.prepare('SELECT at FROM invite_quota_resets WHERE user_id = ?').get(userId) as { at: number } | undefined)?.at ?? 0

/** Invitations créées cette semaine par ce compte (pour une app, ou sans app) */
function usedThisWeek(userId: number, clientId: string | null) {
  const since = Math.max(weekStart(), resetAt(userId) + 1)
  const rows = db.prepare('SELECT apps FROM invitations WHERE created_by = ? AND created_at >= ?').all(userId, since) as { apps: string }[]
  return rows.filter((r) => {
    const apps = JSON.parse(r.apps || '[]') as string[]
    return clientId ? apps.includes(clientId) : apps.length === 0
  }).length
}

const isGlobalAdmin = (userId: number) => (db.prepare('SELECT role FROM "user" WHERE id = ?').get(userId) as { role: string | null } | undefined)?.role === 'admin'

export interface InviteRight {
  clientId: string | null
  allowed: boolean
  /** null = sans limite */
  limit: number | null
  used: number
  left: number | null
}

/** Ce compte peut-il inviter à cette app (null = invitation qui crée seulement un compte) ? */
export function inviteRight(userId: number, clientId: string | null): InviteRight {
  if (isGlobalAdmin(userId)) return { clientId, allowed: true, limit: null, used: 0, left: null }
  if (!clientId) {
    const used = usedThisWeek(userId, null)
    const limit = config.invitesPerWeek
    return { clientId, allowed: limit > 0, limit, used, left: Math.max(0, limit - used) }
  }
  const a = accessOf(userId, clientId)
  if (!a.allowed) return { clientId, allowed: false, limit: 0, used: 0, left: 0 }
  if (a.role === 'admin') return { clientId, allowed: true, limit: null, used: 0, left: null }
  const p = policyOf(clientId)
  if (p.inviteWho !== 'members' || p.invitesPerWeek <= 0 || p.mode === 'admins' || p.mode === 'closed') return { clientId, allowed: false, limit: 0, used: 0, left: 0 }
  const used = usedThisWeek(userId, clientId)
  return { clientId, allowed: true, limit: p.invitesPerWeek, used, left: Math.max(0, p.invitesPerWeek - used) }
}

/** Ancienne forme gardée pour l'espace du compte : quota des invitations sans app */
export function quotaOf(userId: number, isAdmin: boolean) {
  if (isAdmin) return { limit: null as number | null, used: 0, left: null as number | null }
  const r = inviteRight(userId, null)
  return { limit: r.limit, used: r.used, left: r.left }
}

export interface InviteSpec {
  apps: string[]
  email?: string | null
  note?: string | null
  groupId?: number | null
  appRole?: AppRole
  maxUses?: number
  accessDays?: number | null
}

/**
 * Crée l'invitation si le compte en a le droit pour chacune des apps (rôle admin dans les apps, groupe, plusieurs
 * utilisations : réservés aux admins de l'app ou de CONNECT.). Renvoie null quand un quota est atteint.
 */
export function createInvite(userId: number, spec: InviteSpec): { id: number; key: string; url: string; expiresAt: number } | { error: string } {
  const apps = [...new Set(spec.apps)]
  const rights = apps.length ? apps.map((c) => inviteRight(userId, c)) : [inviteRight(userId, null)]
  const denied = rights.find((r) => !r.allowed)
  if (denied) return { error: denied.clientId ? `Tu ne peux pas inviter à ${denied.clientId}.` : 'Seuls les administrateurs invitent.' }
  if (rights.some((r) => r.left === 0)) return { error: 'quota' }
  const privileged = rights.every((r) => r.limit === null)
  if (!privileged && (spec.appRole === 'admin' || spec.groupId || (spec.maxUses ?? 1) > 1 || spec.accessDays))
    return { error: 'Rôle admin, groupe, plusieurs utilisations et durée d’accès sont réservés aux admins.' }
  const key = `cx_${randomBytes(24).toString('base64url')}`
  const now = Date.now()
  const r = db
    .prepare(
      'INSERT INTO invitations (key_hash, created_by, email, note, created_at, expires_at, apps, group_id, app_role, max_uses, access_days) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .run(
      hash(key),
      userId,
      spec.email?.trim().toLowerCase() || null,
      spec.note?.trim().slice(0, 120) || null,
      now,
      now + VALID_MS,
      JSON.stringify(apps),
      spec.groupId ?? null,
      spec.appRole ?? 'user',
      Math.min(Math.max(1, spec.maxUses ?? 1), 100),
      spec.accessDays && spec.accessDays > 0 ? Math.min(spec.accessDays, 3650) : null,
    )
  return { id: Number(r.lastInsertRowid), key, url: inviteUrl(key), expiresAt: now + VALID_MS }
}

export const inviteUrl = (key: string) => `${config.publicUrl}/invite/${encodeURIComponent(key)}`

export const listInvites = (userId?: number) =>
  (userId == null ? db.prepare(`${SELECT} ORDER BY created_at DESC LIMIT 300`).all() : db.prepare(`${SELECT} WHERE created_by = ? ORDER BY created_at DESC LIMIT 100`).all(userId)).map((r) =>
    toInvite(r as Omit<InviteRow, 'apps'> & { apps: string }),
  )

export const inviteById = (id: number) => {
  const r = db.prepare(`${SELECT} WHERE id = ?`).get(id) as (Omit<InviteRow, 'apps'> & { apps: string }) | undefined
  return r ? toInvite(r) : undefined
}

export function revokeInvite(id: number, userId: number | null) {
  const r = db
    .prepare(`UPDATE invitations SET revoked_at = ? WHERE id = ? AND uses < max_uses AND revoked_at IS NULL${userId == null ? '' : ' AND created_by = ?'}`)
    .run(...(userId == null ? [Date.now(), id] : [Date.now(), id, userId]))
  return r.changes > 0
}

/** Remet à zéro le quota de la semaine d'un compte */
export function resetQuota(userId: number) {
  db.prepare('INSERT INTO invite_quota_resets (user_id, at) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET at = excluded.at').run(userId, Date.now())
}

/** Clés reconnues : celles de CONNECT. (cx_…) et celles de DISTRACT reprises avec leurs invitations (d1.<id>.<signature>) */
const KEY_FORMAT = /^(cx_[\w-]{20,60}|d1\.[\w-]{32}\.[\w-]{43})$/

/** Empreinte d'une clé, pour la reprise des invitations de DISTRACT */
export const inviteKeyHash = hash

/** Invitation utilisable (null sinon) */
export function findInvite(key: string) {
  if (!KEY_FORMAT.test(key.trim())) return null
  const row = db.prepare(`${SELECT} WHERE key_hash = ?`).get(hash(key)) as (Omit<InviteRow, 'apps'> & { apps: string }) | undefined
  if (!row || row.revokedAt || row.uses >= row.maxUses || row.expiresAt < Date.now()) return null
  return toInvite(row)
}

/**
 * Utilise l'invitation pour ce compte : accès aux apps (rôle, durée), groupe. Une seule fois par compte, et dans la
 * limite des utilisations (même si deux personnes arrivent ensemble). Renvoie les apps ouvertes, null si refusée.
 */
export function redeemInvite(id: number, userId: number) {
  return db
    .transaction(() => {
      const inv = inviteById(id)
      if (!inv || inv.revokedAt || inv.expiresAt < Date.now()) return null
      if (db.prepare('SELECT 1 FROM invite_uses WHERE invite_id = ? AND user_id = ?').get(id, userId)) return null
      const took = db.prepare('UPDATE invitations SET uses = uses + 1, used_by = ?, used_at = ? WHERE id = ? AND uses < max_uses AND revoked_at IS NULL').run(userId, Date.now(), id)
      if (!took.changes) return null
      db.prepare('INSERT INTO invite_uses (invite_id, user_id, at) VALUES (?, ?, ?)').run(id, userId, Date.now())
      const expiresAt = inv.accessDays ? Date.now() + inv.accessDays * 86_400_000 : null
      for (const clientId of inv.apps) {
        const days = policyOf(clientId).accessDays
        grant(clientId, userId, { role: inv.appRole, source: 'invite', by: inv.createdBy, expiresAt: expiresAt ?? (days ? Date.now() + days * 86_400_000 : null), note: `Invitation n° ${id}` })
      }
      if (inv.groupId) addMember(inv.groupId, userId)
      return inv.apps
    })
    .immediate()
}

/** Ancien nom (inscription) : l'invitation est consommée par redeemInvite */
export const consumeInvite = (id: number, userId: number) => redeemInvite(id, userId) !== null

// Seul le client maison enregistré peut déclencher le retour SSO automatique.
// Aucun paramètre d’URL fourni par le navigateur ne pilote cette redirection.
export function invitationReturn(apps: string[]) {
  if (apps.length !== 1 || apps[0] !== 'distract') return null
  const client = db.prepare('SELECT redirectUris FROM oauthClient WHERE clientId = ? AND NOT COALESCE(disabled, 0)').get(apps[0]) as {redirectUris: string} | undefined
  try {
    const redirects: unknown = JSON.parse(client?.redirectUris ?? '[]')
    // Retour enregistré par l'admin pour cette instance, jamais une adresse de la requête
    const callback = Array.isArray(redirects) && redirects.find((r) => typeof r === 'string' && /^https:\/\/[^/?#]+\/api\/auth\/connect\/callback$/.test(r))
    if (callback) return callback.replace(/callback$/, 'start')
  } catch { /* configuration incomplète */ }
  return null
}
