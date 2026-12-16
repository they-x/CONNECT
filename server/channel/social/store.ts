// Social : identité sociale d'un profil (pseudo, bio, confidentialité), amitiés, blocages et notifications.
// La personne sociale est le profil (dans une famille qui partage un compte, chacun est quelqu'un). Les profils d'un
// même compte sont amis d'office (« famille ») : ni demande, ni retrait possible.
import { db } from '../runtime'

db.exec(`
CREATE TABLE IF NOT EXISTS social_profiles (
  profile_id     INTEGER PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  handle         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  bio            TEXT NOT NULL DEFAULT '',
  -- Statut (ce que je regarde / écoute) visible de mes amis
  share_activity INTEGER NOT NULL DEFAULT 1,
  -- Trouvable par la recherche de personnes
  discoverable   INTEGER NOT NULL DEFAULT 1,
  -- Apparaître hors ligne
  invisible      INTEGER NOT NULL DEFAULT 0,
  last_seen      INTEGER,
  created_at     INTEGER NOT NULL
);
-- Une ligne par paire : demande en attente (pending) ou amitié (accepted)
CREATE TABLE IF NOT EXISTS friendships (
  requester   INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  addressee   INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  status      TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  accepted_at INTEGER,
  PRIMARY KEY (requester, addressee)
);
CREATE INDEX IF NOT EXISTS friendships_addressee ON friendships (addressee);
CREATE TABLE IF NOT EXISTS social_blocks (
  profile_id  INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  blocked_id  INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (profile_id, blocked_id)
);
CREATE TABLE IF NOT EXISTS notifications (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  profile_id  INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL,
  actor_id    INTEGER,
  data        TEXT NOT NULL DEFAULT '{}',
  created_at  INTEGER NOT NULL,
  read_at     INTEGER
);
CREATE INDEX IF NOT EXISTS notifications_profile ON notifications (profile_id, created_at);
`)

// ---------------------------------------------------------------- identité

export interface SocialRow {
  profile_id: number
  handle: string
  bio: string
  share_activity: number
  discoverable: number
  invisible: number
  last_seen: number | null
}

interface ProfileBase {
  id: number
  user_id: number
  name: string
  color: number
}

export const HANDLE = /^[a-z0-9][a-z0-9_.]{2,19}$/
/** Pseudos qui feraient passer pour l'équipe de DISTRACT (choix libre seulement : les pseudos tirés du nom restent) */
const RESERVED = /^(admin|administrat|distract|support|aide|modera|staff|system|systeme|equipe|team|root|officiel|official)/

const slug = (name: string) =>
  name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '')
    .slice(0, 16) || 'osmien'

/** Ligne sociale d'un profil, créée au premier besoin (pseudo tiré du nom, rendu unique par un numéro) */
export function socialOf(profileId: number): SocialRow {
  const row = db.prepare('SELECT * FROM social_profiles WHERE profile_id = ?').get(profileId) as SocialRow | undefined
  if (row) return row
  const p = profileBase(profileId)
  if (!p) throw new Error(`profil ${profileId} introuvable`)
  let base = slug(p.name)
  if (base.length < 3) base = `${base}${'000'.slice(base.length)}`
  let handle = base
  for (let i = 2; db.prepare('SELECT 1 FROM social_profiles WHERE handle = ?').get(handle); i++) handle = `${base}${i}`
  db.prepare('INSERT OR IGNORE INTO social_profiles (profile_id, handle, created_at) VALUES (?, ?, ?)').run(profileId, handle, Date.now())
  return db.prepare('SELECT * FROM social_profiles WHERE profile_id = ?').get(profileId) as SocialRow
}

export const profileByHandle = (handle: string) =>
  (db.prepare('SELECT profile_id FROM social_profiles WHERE handle = ?').get(handle) as { profile_id: number } | undefined)?.profile_id

export const profileBase = (id: number) => db.prepare('SELECT id, user_id, name, color FROM profiles WHERE id = ? AND id NOT IN (SELECT id FROM retired_profiles)').get(id) as ProfileBase | undefined

export function updateSocial(profileId: number, patch: { handle?: string; bio?: string; shareActivity?: boolean; discoverable?: boolean; invisible?: boolean }) {
  const cur = socialOf(profileId)
  if (patch.handle !== undefined) {
    const h = patch.handle.trim().toLowerCase()
    if (!HANDLE.test(h)) return { error: 'bad_handle' as const }
    if (h !== cur.handle && RESERVED.test(h.replace(/[_.]/g, ''))) return { error: 'handle_taken' as const }
    const taken = db.prepare('SELECT profile_id FROM social_profiles WHERE handle = ? AND profile_id != ?').get(h, profileId)
    if (taken) return { error: 'handle_taken' as const }
    patch.handle = h
  }
  db.prepare('UPDATE social_profiles SET handle = ?, bio = ?, share_activity = ?, discoverable = ?, invisible = ? WHERE profile_id = ?').run(
    patch.handle ?? cur.handle,
    (patch.bio ?? cur.bio).slice(0, 160),
    Number(patch.shareActivity ?? !!cur.share_activity),
    Number(patch.discoverable ?? !!cur.discoverable),
    Number(patch.invisible ?? !!cur.invisible),
    profileId,
  )
  return { row: socialOf(profileId) }
}

/** Profil d'un compte administrateur (rôle actuel : un admin rétrogradé perd l'accès aux conversations d'aide) */
export const isAdminProfile = (profileId: number) =>
  !!db.prepare(`SELECT 1 FROM profiles p JOIN "user" u ON u.id = p.user_id WHERE p.id = ? AND u.role = 'admin'`).get(profileId)

export const touchSeen = (profileId: number) => db.prepare('UPDATE social_profiles SET last_seen = ? WHERE profile_id = ?').run(Date.now(), profileId)

// ---------------------------------------------------------------- relations

export type Relation = 'self' | 'family' | 'friend' | 'incoming' | 'outgoing' | 'blocked' | 'blocked_by' | 'none'

export function isBlocked(a: number, b: number) {
  return !!db.prepare('SELECT 1 FROM social_blocks WHERE (profile_id = ? AND blocked_id = ?) OR (profile_id = ? AND blocked_id = ?)').get(a, b, b, a)
}

export function relation(me: number, other: number): Relation {
  if (me === other) return 'self'
  if (db.prepare('SELECT 1 FROM social_blocks WHERE profile_id = ? AND blocked_id = ?').get(me, other)) return 'blocked'
  if (db.prepare('SELECT 1 FROM social_blocks WHERE profile_id = ? AND blocked_id = ?').get(other, me)) return 'blocked_by'
  const a = profileBase(me)
  const b = profileBase(other)
  if (!a || !b) return 'none'
  if (a.user_id === b.user_id) return 'family'
  const f = db.prepare('SELECT requester, status FROM friendships WHERE (requester = ? AND addressee = ?) OR (requester = ? AND addressee = ?)').get(me, other, other, me) as
    | { requester: number; status: string }
    | undefined
  if (!f) return 'none'
  if (f.status === 'accepted') return 'friend'
  return f.requester === me ? 'outgoing' : 'incoming'
}

/** Amis (acceptés) et profils du même compte, sans les blocages */
export function friendIds(me: number): number[] {
  const rows = db
    .prepare(
      `SELECT CASE WHEN requester = ? THEN addressee ELSE requester END AS id FROM friendships
       WHERE status = 'accepted' AND (requester = ? OR addressee = ?)
       UNION SELECT p.id FROM profiles p JOIN profiles me ON me.user_id = p.user_id WHERE me.id = ? AND p.id != ?`,
    )
    .all(me, me, me, me, me) as { id: number }[]
  return rows.map((r) => r.id).filter((id) => !isBlocked(me, id))
}

export const areFriends = (a: number, b: number) => {
  const r = relation(a, b)
  return r === 'friend' || r === 'family'
}

export function pendingIds(me: number) {
  const incoming = db.prepare("SELECT requester AS id, created_at AS at FROM friendships WHERE addressee = ? AND status = 'pending' ORDER BY created_at DESC").all(me) as { id: number; at: number }[]
  const outgoing = db.prepare("SELECT addressee AS id, created_at AS at FROM friendships WHERE requester = ? AND status = 'pending' ORDER BY created_at DESC").all(me) as { id: number; at: number }[]
  return { incoming, outgoing }
}

export const blockedIds = (me: number) =>
  (db.prepare('SELECT blocked_id AS id FROM social_blocks WHERE profile_id = ? ORDER BY created_at DESC').all(me) as { id: number }[]).map((r) => r.id)

/** Demande d'ami ; si l'autre m'avait déjà demandé, c'est une acceptation */
export function requestFriend(me: number, other: number): 'sent' | 'accepted' | 'already' | 'blocked' | 'too_many' {
  const r = relation(me, other)
  if (r === 'friend' || r === 'family' || r === 'outgoing' || r === 'self') return 'already'
  if (r === 'blocked' || r === 'blocked_by') return 'blocked'
  if (r === 'incoming') {
    acceptFriend(me, other)
    return 'accepted'
  }
  const pending = (db.prepare("SELECT COUNT(*) AS n FROM friendships WHERE requester = ? AND status = 'pending'").get(me) as { n: number }).n
  if (pending >= 30) return 'too_many'
  db.prepare("INSERT INTO friendships (requester, addressee, status, created_at) VALUES (?, ?, 'pending', ?)").run(me, other, Date.now())
  return 'sent'
}

export function acceptFriend(me: number, requester: number) {
  return db.prepare("UPDATE friendships SET status = 'accepted', accepted_at = ? WHERE requester = ? AND addressee = ? AND status = 'pending'").run(Date.now(), requester, me).changes > 0
}

/** Retire un ami, refuse une demande reçue ou annule une demande envoyée */
export function removeFriend(me: number, other: number) {
  return db.prepare('DELETE FROM friendships WHERE (requester = ? AND addressee = ?) OR (requester = ? AND addressee = ?)').run(me, other, other, me).changes > 0
}

export function block(me: number, other: number) {
  db.transaction(() => {
    removeFriend(me, other)
    db.prepare('INSERT OR IGNORE INTO social_blocks (profile_id, blocked_id, created_at) VALUES (?, ?, ?)').run(me, other, Date.now())
  })()
}

export const unblock = (me: number, other: number) => db.prepare('DELETE FROM social_blocks WHERE profile_id = ? AND blocked_id = ?').run(me, other).changes > 0

/**
 * Peut-on voir la fiche de [other] (et lui demander d'être ami par son id) ? Oui s'il y a déjà un lien (ami, demande,
 * famille, blocage), s'il accepte d'être trouvé, ou si l'on partage une conversation (groupe d'un ami). Sinon non :
 * sans quoi parcourir les ids ferait la liste de tous les profils, y compris ceux qui ne veulent pas être trouvés.
 */
export function canSee(me: number, other: number) {
  const rel = relation(me, other)
  if (rel === 'blocked_by') return false
  if (rel !== 'none' || socialOf(other).discoverable) return true
  return !!db
    .prepare('SELECT 1 FROM conversation_members a JOIN conversation_members b ON b.conversation_id = a.conversation_id WHERE a.profile_id = ? AND b.profile_id = ? LIMIT 1')
    .get(me, other)
}

/** Recherche de personnes : pseudo ou nom, profils trouvables, hors blocages ; famille et amis toujours trouvés */
export function searchPeople(me: number, q: string): number[] {
  const like = `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`
  const rows = db
    .prepare(
      `SELECT p.id FROM profiles p LEFT JOIN social_profiles s ON s.profile_id = p.id
       WHERE p.id NOT IN (SELECT id FROM retired_profiles) AND p.id != ? AND (s.handle LIKE ? ESCAPE '\\' OR p.name LIKE ? ESCAPE '\\')
       ORDER BY (s.handle = ?) DESC, p.name LIMIT 40`,
    )
    .all(me, like, like, q.toLowerCase()) as { id: number }[]
  return rows
    .map((r) => r.id)
    .filter((id) => {
      const rel = relation(me, id)
      if (rel === 'blocked_by') return false
      if (rel !== 'none') return true
      return !!socialOf(id).discoverable
    })
    .slice(0, 20)
}

// ---------------------------------------------------------------- notifications

export interface NotificationRow {
  id: number
  kind: string
  actor_id: number | null
  data: string
  created_at: number
  read_at: number | null
}

export function addNotification(profileId: number, kind: string, actorId: number | null, data: Record<string, unknown> = {}) {
  const r = db
    .prepare('INSERT INTO notifications (profile_id, kind, actor_id, data, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(profileId, kind, actorId, JSON.stringify(data), Date.now())
  // On garde 3 mois et 300 notifications par profil
  db.prepare('DELETE FROM notifications WHERE profile_id = ? AND (created_at < ? OR id NOT IN (SELECT id FROM notifications WHERE profile_id = ? ORDER BY id DESC LIMIT 300))').run(
    profileId,
    Date.now() - 90 * 86_400_000,
    profileId,
  )
  return db.prepare('SELECT * FROM notifications WHERE id = ?').get(r.lastInsertRowid) as NotificationRow
}

export const listNotifications = (profileId: number, limit = 60) =>
  db.prepare('SELECT * FROM notifications WHERE profile_id = ? ORDER BY id DESC LIMIT ?').all(profileId, limit) as NotificationRow[]

export const unreadCount = (profileId: number) =>
  (db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE profile_id = ? AND read_at IS NULL').get(profileId) as { n: number }).n

export function markRead(profileId: number, ids?: number[]) {
  if (!ids) return db.prepare('UPDATE notifications SET read_at = ? WHERE profile_id = ? AND read_at IS NULL').run(Date.now(), profileId).changes
  const stmt = db.prepare('UPDATE notifications SET read_at = ? WHERE profile_id = ? AND id = ? AND read_at IS NULL')
  return db.transaction(() => ids.reduce((n, id) => n + stmt.run(Date.now(), profileId, id).changes, 0))()
}

/** Notification devenue sans objet (demande d'ami retirée…) */
export const dropNotifications = (profileId: number, kind: string, actorId: number) =>
  db.prepare('DELETE FROM notifications WHERE profile_id = ? AND kind = ? AND actor_id = ?').run(profileId, kind, actorId)
