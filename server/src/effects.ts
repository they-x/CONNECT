// Effets d'un changement d'accès (accès accordé ou retiré, rôle dans une app, groupe, règle d'une app, fin d'un accès) :
// une app que le compte ne peut plus utiliser perd ses jetons et ses appareils, et les apps maison reçoivent le nouvel
// état (rôle, groupes, refus) ; celles qui l'ont perdu reçoivent l'ordre de couper leurs sessions.
import { accessOf, appOf, expiredGrantsSince, ONE_PER_APP, partsOf, pruneActivity } from './access'
import { db } from './db'
import { dropAllTokens } from './devices'
import { emitRevoke, emitUser } from './events'

const allClients = () => (db.prepare(`SELECT clientId FROM oauthClient WHERE ${ONE_PER_APP}`).all() as { clientId: string }[]).map((r) => r.clientId)

/** Après un changement d'accès d'un compte, pour une app ou pour toutes */
export function accessChanged(userId: number, client?: string) {
  const clientId = client && appOf(client)
  for (const c of clientId ? [clientId] : allClients()) {
    if (accessOf(userId, c).allowed) continue
    // Toutes les inscriptions de l'app : le site et l'app de bureau sont coupés ensemble
    for (const id of [c, ...partsOf(c)]) dropAllTokens(userId, id)
    emitRevoke(userId, 'access_removed', c)
  }
  emitUser(userId, clientId)
}

/** Après un changement de règle d'une app : chaque compte est réévalué */
export function policyChanged(clientId: string) {
  for (const { id } of db.prepare('SELECT id FROM "user"').all() as { id: number }[]) accessChanged(id, clientId)
}

// Au démarrage : les accès finis pendant un arrêt (jusqu'à 7 jours) sont aussi traités (sans effet s'ils l'étaient déjà)
let lastSweep = Date.now() - 7 * 86_400_000
/** Accès arrivés à leur fin : appareils coupés, apps prévenues (toutes les 5 min) ; ménage de l'activité (chaque jour) */
export function startAccessSweeps() {
  setInterval(() => {
    const since = lastSweep
    lastSweep = Date.now()
    for (const g of expiredGrantsSince(since)) accessChanged(g.userId, g.clientId)
  }, 5 * 60_000).unref()
  setInterval(pruneActivity, 24 * 3600_000).unref()
  pruneActivity()
}
