// Accès aux apps. Un compte CONNECT. ne donne accès à rien de fermé : chaque app a sa règle (ouverte, sur invitation,
// sur demande, admins seulement, fermée) et ses exigences (adresse vérifiée, 2FA), et chaque compte y entre par un accès
// accordé (invitation, admin, demande acceptée, reprise, première visite d'une app ouverte) ou par un groupe.
// L'accès porte un rôle propre à l'app (user / admin) : être admin d'une app ne rend pas admin de CONNECT.
// Vérifié à l'autorisation OIDC, à l'appairage d'un appareil et à chaque renouvellement de jeton.
import { db } from './db'

/** App d'une inscription OIDC : l'app de bureau d'ORGANIZE. est ORGANIZE. (même règle, mêmes accès, un seul nom affiché) */
export const appOf = (clientId: string) => (db.prepare('SELECT app_id FROM app_parts WHERE client_id = ?').get(clientId) as { app_id: string } | undefined)?.app_id ?? clientId
/** Autres inscriptions OIDC de la même app */
export const partsOf = (appId: string) => (db.prepare('SELECT client_id FROM app_parts WHERE app_id = ? ORDER BY client_id').all(appId) as { client_id: string }[]).map((r) => r.client_id)
/** Condition SQL (table oauthClient) : une ligne par app, sans les inscriptions rattachées */
export const ONE_PER_APP = 'clientId NOT IN (SELECT client_id FROM app_parts)'

/**
 * Rattache une inscription à une app. La règle de l'app reste ; un compte qui n'avait d'accès (même retiré) qu'à
 * l'inscription rattachée le garde, sinon c'est l'accès de l'app qui compte.
 */
export function attachClient(clientId: string, appId: string) {
  if (clientId === appId) throw new Error('Une app ne se rattache pas à elle-même')
  for (const id of [clientId, appId]) if (!db.prepare('SELECT 1 FROM oauthClient WHERE clientId = ?').get(id)) throw new Error(`App introuvable : ${id}`)
  if (appOf(appId) !== appId) throw new Error(`${appId} est déjà rattachée à ${appOf(appId)}`)
  if (partsOf(clientId).length) throw new Error(`${clientId} a ses propres inscriptions rattachées`)
  db.transaction(() => {
    for (const t of ['app_grants', 'app_group_grants']) db.prepare(`UPDATE OR IGNORE ${t} SET client_id = ? WHERE client_id = ?`).run(appId, clientId)
    for (const t of ['access_requests', 'app_activity']) db.prepare(`UPDATE ${t} SET client_id = ? WHERE client_id = ?`).run(appId, clientId)
    for (const t of ['app_policies', 'app_grants', 'app_group_grants']) db.prepare(`DELETE FROM ${t} WHERE client_id = ?`).run(clientId)
    db.prepare('INSERT INTO app_parts (client_id, app_id) VALUES (?, ?) ON CONFLICT(client_id) DO UPDATE SET app_id = excluded.app_id').run(clientId, appId)
  })()
}

export type AppMode = 'open' | 'invite' | 'request' | 'admins' | 'closed'
export type AppRole = 'user' | 'admin'
export type GrantSource = 'invite' | 'admin' | 'request' | 'import' | 'open' | 'group'

export interface AppPolicy {
  clientId: string
  mode: AppMode
  requireVerified: boolean
  require2fa: boolean
  /** Qui peut inviter : les membres de l'app (dans leur quota) ou ses admins seulement */
  inviteWho: 'members' | 'admins'
  invitesPerWeek: number
  /** Durée de l'accès donné par une invitation (jours) ; 0 = sans fin */
  accessDays: number
  /** Conservation de l'activité envoyée par l'app (jours) */
  activityDays: number
}

const MODES: AppMode[] = ['open', 'invite', 'request', 'admins', 'closed']
export const isMode = (v: unknown): v is AppMode => MODES.includes(v as AppMode)

export const DEFAULT_POLICY: Omit<AppPolicy, 'clientId'> = {
  mode: 'invite',
  requireVerified: false,
  require2fa: false,
  inviteWho: 'members',
  invitesPerWeek: 3,
  accessDays: 0,
  activityDays: 90,
}

interface PolicyRow {
  client_id: string
  mode: AppMode
  require_verified: number
  require_2fa: number
  invite_who: 'members' | 'admins'
  invites_per_week: number
  access_days: number
  activity_days: number
}

export function policyOf(id: string): AppPolicy {
  const clientId = appOf(id)
  const r = db.prepare('SELECT * FROM app_policies WHERE client_id = ?').get(clientId) as PolicyRow | undefined
  if (!r) return { clientId, ...DEFAULT_POLICY }
  return {
    clientId,
    mode: r.mode,
    requireVerified: !!r.require_verified,
    require2fa: !!r.require_2fa,
    inviteWho: r.invite_who,
    invitesPerWeek: r.invites_per_week,
    accessDays: r.access_days,
    activityDays: r.activity_days,
  }
}

export function setPolicy(id: string, patch: Partial<Omit<AppPolicy, 'clientId'>>) {
  const clientId = appOf(id)
  const p = { ...policyOf(clientId), ...patch }
  db.prepare(
    `INSERT INTO app_policies (client_id, mode, require_verified, require_2fa, invite_who, invites_per_week, access_days, activity_days, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(client_id) DO UPDATE SET mode = excluded.mode, require_verified = excluded.require_verified, require_2fa = excluded.require_2fa,
       invite_who = excluded.invite_who, invites_per_week = excluded.invites_per_week, access_days = excluded.access_days,
       activity_days = excluded.activity_days, updated_at = excluded.updated_at`,
  ).run(clientId, p.mode, p.requireVerified ? 1 : 0, p.require2fa ? 1 : 0, p.inviteWho, p.invitesPerWeek, p.accessDays, p.activityDays, Date.now())
  return p
}

/** App supprimée : sa règle, ses accès, ses groupes, ses demandes et son activité partent avec elle */
export function deleteClientAccess(clientId: string) {
  db.transaction(() => {
    for (const t of ['app_policies', 'app_grants', 'app_group_grants', 'access_requests', 'app_activity', 'app_parts']) db.prepare(`DELETE FROM ${t} WHERE client_id = ?`).run(clientId)
  })()
}

// ---------------------------------------------------------------- calcul de l'accès

export interface Access {
  allowed: boolean
  role: AppRole
  /** Groupes du compte (identifiants courts), transmis à l'app (revendication « groups ») */
  groups: string[]
  via: 'grant' | 'group' | 'open' | 'global-admin' | null
  /** Fin de l'accès accordé (ms) */
  expiresAt: number | null
  /** Raison du refus */
  reason: null | 'unknown' | 'banned' | 'closed' | 'verify_email' | 'need_2fa' | 'invite' | 'request' | 'admins'
}

interface UserFacts {
  id: number
  role: string | null
  banned: number | null
  banExpires: number | string | null
  emailVerified: number | null
  twoFactorEnabled: number | null
}

const factsOf = (userId: number) =>
  db.prepare('SELECT id, role, banned, banExpires, emailVerified, twoFactorEnabled FROM "user" WHERE id = ?').get(userId) as UserFacts | undefined

const isBannedRow = (u: UserFacts) => !!u.banned && (u.banExpires == null || new Date(u.banExpires).getTime() > Date.now())

export const groupsOf = (userId: number) =>
  (db.prepare('SELECT g.slug FROM group_members m JOIN groups g ON g.id = m.group_id WHERE m.user_id = ? ORDER BY g.slug').all(userId) as { slug: string }[]).map((r) => r.slug)

interface GrantRow {
  role: AppRole
  source: GrantSource
  expires_at: number | null
  revoked_at: number | null
}
const grantRow = (clientId: string, userId: number) =>
  db.prepare('SELECT role, source, expires_at, revoked_at FROM app_grants WHERE client_id = ? AND user_id = ?').get(clientId, userId) as GrantRow | undefined
const activeGrant = (g?: GrantRow) => !!g && g.revoked_at == null && (g.expires_at == null || g.expires_at > Date.now())

/** Rôle le plus fort donné par les groupes du compte à cette app (null = aucun groupe n'y a accès) */
function groupRole(clientId: string, userId: number): AppRole | null {
  const rows = db
    .prepare('SELECT gg.role FROM app_group_grants gg JOIN group_members m ON m.group_id = gg.group_id WHERE gg.client_id = ? AND m.user_id = ?')
    .all(clientId, userId) as { role: AppRole }[]
  if (!rows.length) return null
  return rows.some((r) => r.role === 'admin') ? 'admin' : 'user'
}

export function accessOf(userId: number | string, client: string): Access {
  const clientId = appOf(client)
  const id = Number(userId)
  const u = factsOf(id)
  const groups = u ? groupsOf(id) : []
  const deny = (reason: Access['reason']): Access => ({ allowed: false, role: 'user', groups, via: null, expiresAt: null, reason })
  if (!u) return deny('unknown')
  if (isBannedRow(u)) return deny('banned')
  const p = policyOf(clientId)
  if (p.mode === 'closed') return deny('closed')
  const g = grantRow(clientId, id)
  const grant = activeGrant(g) ? g! : null
  const fromGroups = groupRole(clientId, id)
  const role: AppRole = grant?.role === 'admin' || fromGroups === 'admin' ? 'admin' : 'user'
  const expiresAt = grant && !fromGroups ? grant.expires_at : null
  // Les admins de CONNECT. entrent partout (sauf app fermée), avec le rôle que l'app leur donne
  if (u.role === 'admin') return { allowed: true, role, groups, via: 'global-admin', expiresAt: null, reason: null }
  if (p.requireVerified && !u.emailVerified) return deny('verify_email')
  if (p.require2fa && !u.twoFactorEnabled) return deny('need_2fa')
  if (p.mode === 'admins') return role === 'admin' ? { allowed: true, role, groups, via: grant ? 'grant' : 'group', expiresAt, reason: null } : deny('admins')
  if (grant) return { allowed: true, role, groups, via: 'grant', expiresAt, reason: null }
  if (fromGroups) return { allowed: true, role, groups, via: 'group', expiresAt: null, reason: null }
  if (p.mode === 'open') return { allowed: true, role: 'user', groups, via: 'open', expiresAt: null, reason: null }
  return deny(p.mode)
}

export const canUseClient = (user: { id: number | string }, clientId: string) => accessOf(user.id, clientId).allowed

// ---------------------------------------------------------------- accès accordés

export interface Grant {
  clientId: string
  userId: number
  role: AppRole
  source: GrantSource
  grantedBy: number | null
  createdAt: number
  expiresAt: number | null
  revokedAt: number | null
  note: string | null
}

const GRANT_COLS =
  'client_id AS clientId, user_id AS userId, role, source, granted_by AS grantedBy, created_at AS createdAt, expires_at AS expiresAt, revoked_at AS revokedAt, note'

/**
 * Donne (ou rend) l'accès. `exact` (geste d'un admin) pose le rôle et la fin tels quels ; sinon (invitation, demande,
 * reprise) un accès déjà actif n'est jamais réduit : il garde le rôle le plus fort et la fin la plus lointaine.
 */
export function grant(client: string, userId: number, o: { role?: AppRole; source: GrantSource; by?: number | null; expiresAt?: number | null; note?: string | null; exact?: boolean }) {
  const clientId = appOf(client)
  const prev = grantRow(clientId, userId)
  const merge = activeGrant(prev) && !o.exact
  let role: AppRole = o.role ?? (prev && activeGrant(prev) ? prev.role : 'user')
  let expiresAt = o.expiresAt ?? null
  if (merge) {
    if (prev!.role === 'admin') role = 'admin'
    expiresAt = prev!.expires_at == null || expiresAt == null ? null : Math.max(prev!.expires_at, expiresAt)
  }
  const source = merge ? prev!.source : o.source
  db.prepare(
    `INSERT INTO app_grants (client_id, user_id, role, source, granted_by, created_at, expires_at, revoked_at, note) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)
     ON CONFLICT(client_id, user_id) DO UPDATE SET role = excluded.role, source = excluded.source, granted_by = COALESCE(excluded.granted_by, app_grants.granted_by),
       expires_at = excluded.expires_at, revoked_at = NULL, note = COALESCE(excluded.note, app_grants.note)`,
  ).run(clientId, userId, role, source, o.by ?? null, Date.now(), expiresAt, o.note ?? null)
}

export function revokeGrant(clientId: string, userId: number) {
  return db.prepare('UPDATE app_grants SET revoked_at = ? WHERE client_id = ? AND user_id = ? AND revoked_at IS NULL').run(Date.now(), appOf(clientId), userId).changes > 0
}

export const grantsOfClient = (clientId: string) =>
  db.prepare(`SELECT ${GRANT_COLS} FROM app_grants WHERE client_id = ? ORDER BY revoked_at IS NOT NULL, created_at DESC`).all(appOf(clientId)) as Grant[]
export const grantsOfUser = (userId: number) => db.prepare(`SELECT ${GRANT_COLS} FROM app_grants WHERE user_id = ? ORDER BY created_at DESC`).all(userId) as Grant[]

/** Comptes dont l'accès accordé vient d'arriver à sa fin (pour couper leurs appareils) */
export function expiredGrantsSince(since: number) {
  return db.prepare('SELECT client_id AS clientId, user_id AS userId FROM app_grants WHERE revoked_at IS NULL AND expires_at IS NOT NULL AND expires_at <= ? AND expires_at > ?').all(Date.now(), since) as {
    clientId: string
    userId: number
  }[]
}

// ---------------------------------------------------------------- groupes

export interface Group {
  id: number
  slug: string
  name: string
  description: string | null
  createdAt: number
  members: number
}

export const slugify = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40)

export const listGroups = () =>
  db.prepare('SELECT g.id, g.slug, g.name, g.description, g.created_at AS createdAt, (SELECT COUNT(*) FROM group_members m WHERE m.group_id = g.id) AS members FROM groups g ORDER BY g.name').all() as Group[]
export const groupById = (id: number) =>
  db.prepare('SELECT g.id, g.slug, g.name, g.description, g.created_at AS createdAt, (SELECT COUNT(*) FROM group_members m WHERE m.group_id = g.id) AS members FROM groups g WHERE g.id = ?').get(id) as Group | undefined

export function createGroup(name: string, description: string | null, slug?: string) {
  const s = slugify(slug || name)
  if (!s) throw new Error('Nom invalide')
  if (db.prepare('SELECT 1 FROM groups WHERE slug = ?').get(s)) throw new Error('Un groupe porte déjà cet identifiant')
  const r = db.prepare('INSERT INTO groups (slug, name, description, created_at) VALUES (?, ?, ?, ?)').run(s, name.trim().slice(0, 60), description?.trim().slice(0, 200) || null, Date.now())
  return groupById(Number(r.lastInsertRowid))!
}
export const updateGroup = (id: number, name: string, description: string | null) =>
  db.prepare('UPDATE groups SET name = ?, description = ? WHERE id = ?').run(name.trim().slice(0, 60), description?.trim().slice(0, 200) || null, id).changes > 0
/** Supprime le groupe ; renvoie ses membres (leur accès peut changer) */
export function deleteGroup(id: number) {
  const members = groupMembers(id)
  db.transaction(() => {
    db.prepare('DELETE FROM group_members WHERE group_id = ?').run(id)
    db.prepare('DELETE FROM app_group_grants WHERE group_id = ?').run(id)
    db.prepare('DELETE FROM groups WHERE id = ?').run(id)
  })()
  return members
}
export const groupMembers = (id: number) => (db.prepare('SELECT user_id FROM group_members WHERE group_id = ?').all(id) as { user_id: number }[]).map((r) => r.user_id)
export const addMember = (groupId: number, userId: number) => db.prepare('INSERT OR IGNORE INTO group_members (group_id, user_id, added_at) VALUES (?, ?, ?)').run(groupId, userId, Date.now()).changes > 0
export const removeMember = (groupId: number, userId: number) => db.prepare('DELETE FROM group_members WHERE group_id = ? AND user_id = ?').run(groupId, userId).changes > 0
export const groupsOfUserFull = (userId: number) =>
  db.prepare('SELECT g.id, g.slug, g.name FROM group_members m JOIN groups g ON g.id = m.group_id WHERE m.user_id = ? ORDER BY g.name').all(userId) as { id: number; slug: string; name: string }[]

export const groupGrantsOfClient = (clientId: string) =>
  db.prepare('SELECT gg.group_id AS groupId, g.name, g.slug, gg.role FROM app_group_grants gg JOIN groups g ON g.id = gg.group_id WHERE gg.client_id = ? ORDER BY g.name').all(appOf(clientId)) as {
    groupId: number
    name: string
    slug: string
    role: AppRole
  }[]
export const groupGrantsOfGroup = (groupId: number) =>
  db.prepare('SELECT client_id AS clientId, role FROM app_group_grants WHERE group_id = ?').all(groupId) as { clientId: string; role: AppRole }[]
export function setGroupGrant(client: string, groupId: number, role: AppRole | null) {
  const clientId = appOf(client)
  if (role == null) db.prepare('DELETE FROM app_group_grants WHERE client_id = ? AND group_id = ?').run(clientId, groupId)
  else db.prepare('INSERT INTO app_group_grants (client_id, group_id, role) VALUES (?, ?, ?) ON CONFLICT(client_id, group_id) DO UPDATE SET role = excluded.role').run(clientId, groupId, role)
}

// ---------------------------------------------------------------- demandes d'accès

export interface AccessRequest {
  id: number
  clientId: string
  userId: number
  message: string | null
  createdAt: number
  decidedAt: number | null
  decidedBy: number | null
  decision: 'approved' | 'denied' | null
}
const REQ_COLS = 'id, client_id AS clientId, user_id AS userId, message, created_at AS createdAt, decided_at AS decidedAt, decided_by AS decidedBy, decision'

export function requestAccess(client: string, userId: number, message: string | null) {
  const clientId = appOf(client)
  const pending = db.prepare('SELECT id FROM access_requests WHERE client_id = ? AND user_id = ? AND decided_at IS NULL').get(clientId, userId) as { id: number } | undefined
  if (pending) return pending.id
  return Number(db.prepare('INSERT INTO access_requests (client_id, user_id, message, created_at) VALUES (?, ?, ?, ?)').run(clientId, userId, message?.trim().slice(0, 300) || null, Date.now()).lastInsertRowid)
}
export const requestById = (id: number) => db.prepare(`SELECT ${REQ_COLS} FROM access_requests WHERE id = ?`).get(id) as AccessRequest | undefined
export const pendingRequestOf = (clientId: string, userId: number) =>
  db.prepare(`SELECT ${REQ_COLS} FROM access_requests WHERE client_id = ? AND user_id = ? AND decided_at IS NULL`).get(appOf(clientId), userId) as AccessRequest | undefined
export const requestsOfClient = (clientId: string, pendingOnly = true) =>
  db.prepare(`SELECT ${REQ_COLS} FROM access_requests WHERE client_id = ?${pendingOnly ? ' AND decided_at IS NULL' : ''} ORDER BY created_at DESC LIMIT 200`).all(appOf(clientId)) as AccessRequest[]
export const pendingRequests = () => db.prepare(`SELECT ${REQ_COLS} FROM access_requests WHERE decided_at IS NULL ORDER BY created_at DESC LIMIT 300`).all() as AccessRequest[]
export const decideRequest = (id: number, approve: boolean, by: number) =>
  db.prepare('UPDATE access_requests SET decided_at = ?, decided_by = ?, decision = ? WHERE id = ? AND decided_at IS NULL').run(Date.now(), by, approve ? 'approved' : 'denied', id).changes > 0

// ---------------------------------------------------------------- activité envoyée par les apps

export interface ActivityItem {
  kind: string
  label: string
  detail?: Record<string, unknown> | null
  at?: number
}

const cleanKind = (k: string) => k.replace(/[^a-z0-9_.-]/gi, '').slice(0, 40) || 'event'

/** Enregistre l'activité d'un compte dans une app (seulement s'il y a accès) ; renvoie le nombre de lignes gardées */
export function recordActivity(client: string, userId: number, items: ActivityItem[]) {
  const clientId = appOf(client)
  const now = Date.now()
  const ins = db.prepare('INSERT INTO app_activity (client_id, user_id, at, kind, label, detail) VALUES (?, ?, ?, ?, ?, ?)')
  let n = 0
  db.transaction(() => {
    for (const it of items.slice(0, 200)) {
      // Horodatage de l'app admis s'il est plausible (pas dans le futur, pas plus vieux qu'un jour)
      const at = typeof it.at === 'number' && it.at <= now + 60_000 && it.at > now - 86_400_000 ? Math.round(it.at) : now
      const detail = it.detail && typeof it.detail === 'object' ? JSON.stringify(it.detail).slice(0, 2000) : null
      ins.run(clientId, userId, at, cleanKind(String(it.kind ?? '')), String(it.label ?? '').slice(0, 200), detail)
      n++
    }
  })()
  db.prepare('UPDATE app_grants SET last_seen = ? WHERE client_id = ? AND user_id = ?').run(now, clientId, userId)
  return n
}

export interface ActivityRow {
  id: number
  clientId: string
  userId: number
  at: number
  kind: string
  label: string
  detail: Record<string, unknown> | null
}
const toActivity = (r: Omit<ActivityRow, 'detail'> & { detail: string | null }): ActivityRow => ({ ...r, detail: r.detail ? (JSON.parse(r.detail) as Record<string, unknown>) : null })

export function activityOf(o: { userId?: number; clientId?: string; before?: number; limit?: number }) {
  const where: string[] = []
  const args: unknown[] = []
  if (o.userId != null) (where.push('user_id = ?'), args.push(o.userId))
  if (o.clientId) (where.push('client_id = ?'), args.push(o.clientId))
  if (o.before) (where.push('at < ?'), args.push(o.before))
  const rows = db
    .prepare(`SELECT id, client_id AS clientId, user_id AS userId, at, kind, label, detail FROM app_activity ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY at DESC LIMIT ?`)
    .all(...args, Math.min(o.limit ?? 100, 500)) as (Omit<ActivityRow, 'detail'> & { detail: string | null })[]
  return rows.map(toActivity)
}

/** Dernière activité de chaque app pour un compte */
export const lastSeenOf = (userId: number) =>
  db.prepare('SELECT client_id AS clientId, MAX(at) AS at FROM app_activity WHERE user_id = ? GROUP BY client_id').all(userId) as { clientId: string; at: number }[]

/** Ménage : activité plus vieille que la conservation de son app */
export function pruneActivity() {
  const clients = db.prepare('SELECT DISTINCT client_id AS c FROM app_activity').all() as { c: string }[]
  for (const { c } of clients) db.prepare('DELETE FROM app_activity WHERE client_id = ? AND at < ?').run(c, Date.now() - policyOf(c).activityDays * 86_400_000)
}
