// Vues des personnes (ce qu'un profil voit d'un autre) et envoi des notifications (gardées + poussées en direct)
import type { SocialMe, SocialNotification, SocialPerson } from '../types'
import { db } from '../runtime'
import { avatarOf } from '../runtime'
import { presenceOf, send } from './hub'
import { addNotification, type NotificationRow, profileBase, relation, socialOf, unreadCount } from './store'

/** Rôle admin du compte (Better Auth, tenu par CONNECT.) : relu au plus toutes les minutes */
const adminCache = new Map<number, { admin: boolean; at: number }>()
export function isAdminAccount(userId: number): boolean {
  const c = adminCache.get(userId)
  if (c && Date.now() - c.at < 60_000) return c.admin
  const row = db.prepare('SELECT role FROM "user" WHERE id = ?').get(userId) as { role: string | null } | undefined
  const admin = !!row?.role && row.role.split(',').map((r) => r.trim()).includes('admin')
  adminCache.set(userId, { admin, at: Date.now() })
  return admin
}

/** Personne vue par [viewer] : la présence n'est donnée qu'aux amis, à la famille et à soi */
export function person(viewer: number, id: number): SocialPerson | null {
  const p = profileBase(id)
  if (!p) return null
  const s = socialOf(id)
  const rel = relation(viewer, id)
  const close = rel === 'friend' || rel === 'family' || rel === 'self'
  return {
    id: String(id),
    handle: s.handle,
    name: p.name,
    color: p.color,
    avatar: avatarOf(id),
    admin: isAdminAccount(p.user_id) || undefined,
    bio: s.bio || undefined,
    relation: rel,
    presence: close ? presenceOf(id, viewer) : undefined,
  }
}

export const people = (viewer: number, ids: number[]) => ids.map((id) => person(viewer, id)).filter((p): p is SocialPerson => !!p)

export function me(profileId: number): SocialMe {
  const s = socialOf(profileId)
  return { ...person(profileId, profileId)!, shareActivity: !!s.share_activity, discoverable: !!s.discoverable, invisible: !!s.invisible }
}

export function notificationView(viewer: number, n: NotificationRow): SocialNotification {
  let data: Record<string, unknown> = {}
  try {
    data = JSON.parse(n.data)
  } catch {
    /* ligne abîmée : sans données */
  }
  return {
    id: n.id,
    kind: n.kind,
    actor: n.actor_id != null ? (person(viewer, n.actor_id) ?? undefined) : undefined,
    data,
    createdAt: n.created_at,
    read: n.read_at != null,
  }
}

/** Notification gardée (centre de notifications) et poussée aux connexions ouvertes du profil */
export function notify(profileId: number, kind: string, actorId: number | null, data: Record<string, unknown> = {}) {
  const row = addNotification(profileId, kind, actorId, data)
  send(profileId, { type: 'notification', notification: notificationView(profileId, row), unread: unreadCount(profileId) })
}
