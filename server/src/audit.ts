// Journal de CONNECT. : ce que chacun voit dans « Activité » et ce que les admins voient dans le journal.
import { db } from './db'

/** En-tête interne portant l'IP du client vue par Fastify (proxys de confiance seulement) */
export const CLIENT_IP_HEADER = 'x-connect-client-ip'

export type AuditKind =
  | 'sign_in'
  | 'sign_in_failed'
  | 'sign_out'
  | 'account_created'
  | 'password_changed'
  | 'password_reset'
  | 'twofa_enabled'
  | 'twofa_disabled'
  | 'passkey_added'
  | 'passkey_removed'
  | 'social_linked'
  | 'social_unlinked'
  | 'session_revoked'
  | 'device_approved'
  | 'device_revoked'
  | 'qr_approved'
  | 'consent_revoked'
  | 'invite_created'
  | 'invite_used'
  | 'invite_revoked'
  | 'admin_user_created'
  | 'admin_user_updated'
  | 'admin_user_banned'
  | 'admin_user_unbanned'
  | 'admin_user_removed'
  | 'admin_password_set'
  | 'admin_sessions_revoked'
  | 'admin_client_created'
  | 'admin_client_updated'
  | 'admin_client_deleted'
  | 'admin_client_secret'
  | 'admin_client_access'
  | 'admin_access_granted'
  | 'admin_access_revoked'
  | 'admin_policy_changed'
  | 'admin_group_changed'
  | 'access_requested'
  | 'access_request_decided'
  | 'invite_redeemed'

interface Entry {
  userId?: number | string | null
  actorId?: number | string | null
  ip?: string | null
  ua?: string | null
  detail?: Record<string, unknown> | null
}

const num = (v: number | string | null | undefined) => (v == null || v === '' ? null : Number(v))

export function audit(kind: AuditKind, e: Entry = {}) {
  try {
    db.prepare('INSERT INTO audit (at, user_id, actor_id, kind, ip, ua, detail) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      Date.now(),
      num(e.userId),
      num(e.actorId ?? e.userId),
      kind,
      e.ip?.slice(0, 64) ?? null,
      e.ua?.slice(0, 300) ?? null,
      e.detail ? JSON.stringify(e.detail).slice(0, 2000) : null,
    )
  } catch (err) {
    console.error('[journal]', (err as Error).message)
  }
}

/** IP et navigateur d'une requête Better Auth */
export const origin = (headers?: Headers | null) => ({
  ip: headers?.get(CLIENT_IP_HEADER) ?? null,
  ua: headers?.get('user-agent') ?? null,
})

export interface AuditRow {
  id: number
  at: number
  userId: number | null
  actorId: number | null
  kind: string
  ip: string | null
  ua: string | null
  detail: Record<string, unknown> | null
}

const parse = (r: { id: number; at: number; user_id: number | null; actor_id: number | null; kind: string; ip: string | null; ua: string | null; detail: string | null }): AuditRow => ({
  id: r.id,
  at: r.at,
  userId: r.user_id,
  actorId: r.actor_id,
  kind: r.kind,
  ip: r.ip,
  ua: r.ua,
  detail: r.detail ? (JSON.parse(r.detail) as Record<string, unknown>) : null,
})

export function auditOf(userId: number, limit = 50) {
  return (db.prepare('SELECT * FROM audit WHERE user_id = ? ORDER BY at DESC LIMIT ?').all(userId, limit) as Parameters<typeof parse>[0][]).map(parse)
}

export function auditAll(opts: { limit?: number; before?: number; kind?: string; userId?: number }) {
  const where: string[] = []
  const args: unknown[] = []
  if (opts.before) (where.push('at < ?'), args.push(opts.before))
  if (opts.kind) (where.push('kind = ?'), args.push(opts.kind))
  if (opts.userId) (where.push('(user_id = ? OR actor_id = ?)'), args.push(opts.userId, opts.userId))
  const sql = `SELECT * FROM audit ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY at DESC LIMIT ?`
  return (db.prepare(sql).all(...args, Math.min(opts.limit ?? 100, 500)) as Parameters<typeof parse>[0][]).map(parse)
}
