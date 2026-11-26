// Qui peut utiliser une app cliente : tout le monde (par défaut), seulement les admins, ou une liste de comptes.
// Vérifié à l'autorisation OIDC, à l'appairage d'un appareil et à chaque renouvellement de jeton.
import { db } from './db'

export type AccessMode = 'all' | 'admins' | 'list'

export interface ClientAccess {
  mode: AccessMode
  users: number[]
}

export function clientAccess(clientId: string): ClientAccess {
  const row = db.prepare('SELECT mode FROM client_access WHERE client_id = ?').get(clientId) as { mode: AccessMode } | undefined
  const users = (db.prepare('SELECT user_id FROM client_access_users WHERE client_id = ? ORDER BY user_id').all(clientId) as { user_id: number }[]).map((r) => r.user_id)
  return { mode: row?.mode ?? 'all', users }
}

export function setClientAccess(clientId: string, a: ClientAccess) {
  db.transaction(() => {
    db.prepare('INSERT INTO client_access (client_id, mode, updated_at) VALUES (?, ?, ?) ON CONFLICT(client_id) DO UPDATE SET mode = excluded.mode, updated_at = excluded.updated_at').run(
      clientId,
      a.mode,
      Date.now(),
    )
    db.prepare('DELETE FROM client_access_users WHERE client_id = ?').run(clientId)
    const add = db.prepare('INSERT OR IGNORE INTO client_access_users (client_id, user_id) VALUES (?, ?)')
    for (const u of a.users) add.run(clientId, u)
  })()
}

export function deleteClientAccess(clientId: string) {
  db.prepare('DELETE FROM client_access WHERE client_id = ?').run(clientId)
  db.prepare('DELETE FROM client_access_users WHERE client_id = ?').run(clientId)
}

export function canUseClient(user: { id: number | string; role?: string | null }, clientId: string) {
  if (user.role === 'admin') return true
  const a = clientAccess(clientId)
  if (a.mode === 'all') return true
  if (a.mode === 'admins') return false
  return a.users.includes(Number(user.id))
}
