// Routes du social : /api/social/* (identité, amis, blocages, statut, notifications, WebSocket)
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { pid } from '../runtime'
import { chatRoutes, unreadChats } from './chat'
import { attach, broadcastPresence, cleanActivity, send, setActivity } from './hub'
import { me, notificationView, notify, people, person } from './people'
import {
  acceptFriend,
  block,
  blockedIds,
  canSee,
  dropNotifications,
  friendIds,
  listNotifications,
  markRead,
  pendingIds,
  profileBase,
  profileByHandle,
  relation,
  removeFriend,
  requestFriend,
  searchPeople,
  socialOf,
  unblock,
  unreadCount,
  updateSocial,
} from './store'

/** Id de profil d'un paramètre, 404 s'il n'existe pas */
function target(req: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) {
  const id = Number(req.params.id)
  if (!Number.isInteger(id) || id <= 0 || !profileBase(id)) {
    reply.code(404).send({ error: 'not_found' })
    return null
  }
  return id
}

/** Les deux côtés relisent leur liste d'amis (et la présence de l'autre) */
function relationsChanged(a: number, b: number) {
  send(a, { type: 'friends' })
  send(b, { type: 'friends' })
  broadcastPresence(a, true)
  broadcastPresence(b, true)
}

export async function socialRoutes(api: FastifyInstance) {
  await api.register(chatRoutes, { prefix:'/chats' })
  // ---- Mon identité sociale
  api.get('/me', (req) => me(pid(req)))
  api.patch<{ Body: { handle?: string; bio?: string; shareActivity?: boolean; discoverable?: boolean; invisible?: boolean } }>(
    '/me',
    {
      schema: {
        body: {
          type: 'object',
          properties: {
            handle: { type: 'string', maxLength: 20 },
            bio: { type: 'string', maxLength: 160 },
            shareActivity: { type: 'boolean' },
            discoverable: { type: 'boolean' },
            invisible: { type: 'boolean' },
          },
        },
      },
    },
    async (req, reply) => {
      const r = updateSocial(pid(req), req.body)
      if ('error' in r) return reply.code(r.error === 'handle_taken' ? 409 : 400).send({ error: r.error })
      broadcastPresence(pid(req), true)
      return me(pid(req))
    },
  )

  // ---- Amis
  api.get('/friends', (req) => {
    const id = pid(req)
    const { incoming, outgoing } = pendingIds(id)
    const online = (p: { presence?: { status: string; activity?: unknown } }) => (p.presence?.activity ? 2 : p.presence?.status === 'online' ? 1 : 0)
    return {
      friends: people(id, friendIds(id)).sort((a, b) => online(b) - online(a) || a.name.localeCompare(b.name, 'fr')),
      incoming: incoming.map((r) => ({ ...person(id, r.id)!, at: r.at })).filter((p) => p.id),
      outgoing: outgoing.map((r) => ({ ...person(id, r.id)!, at: r.at })).filter((p) => p.id),
      blocked: people(id, blockedIds(id)),
    }
  })

  api.get<{ Querystring: { q?: string } }>('/search', (req) => {
    const q = String(req.query.q ?? '').trim().replace(/^@/, '').slice(0, 40)
    return q.length < 2 ? [] : people(pid(req), searchPeople(pid(req), q))
  })

  api.get<{ Params: { id: string } }>('/people/:id', (req, reply) => {
    const id = target(req, reply)
    if (id == null) return
    if (!canSee(pid(req), id)) return reply.code(404).send({ error: 'not_found' })
    return person(pid(req), id)
  })

  // Demande d'ami, par pseudo (« @lucas ») ou par id
  api.post<{ Body: { handle?: string; id?: string } }>(
    '/friends',
    { schema: { body: { type: 'object', properties: { handle: { type: 'string', maxLength: 21 }, id: { type: 'string', maxLength: 12 } } } } },
    async (req, reply) => {
      const me = pid(req)
      let other = Number(req.body.id)
      // Par id : seulement une personne qu'on a le droit de voir ; par pseudo : quiconque le connaît
      if (other && (!Number.isInteger(other) || !profileBase(other) || !canSee(me, other))) other = 0
      else if (!other && req.body.handle) {
        const h = req.body.handle.trim().replace(/^@/, '').toLowerCase()
        other = profileByHandle(h) ?? 0
      }
      if (!other || !profileBase(other) || relation(me, other) === 'blocked_by') return reply.code(404).send({ error: 'not_found' })
      socialOf(other)
      const r = requestFriend(me, other)
      if (r === 'blocked') return reply.code(403).send({ error: 'blocked' })
      if (r === 'too_many') return reply.code(429).send({ error: 'too_many_requests', message: 'Trop de demandes en attente : attends des réponses.' })
      if (r === 'sent') notify(other, 'friend_request', me)
      if (r === 'accepted') {
        dropNotifications(me, 'friend_request', other)
        notify(other, 'friend_accepted', me)
      }
      relationsChanged(me, other)
      return { result: r, person: person(me, other) }
    },
  )

  api.post<{ Params: { id: string } }>('/friends/:id/accept', (req, reply) => {
    const other = target(req, reply)
    if (other == null) return
    if (!acceptFriend(pid(req), other)) return reply.code(404).send({ error: 'no_request' })
    dropNotifications(pid(req), 'friend_request', other)
    notify(other, 'friend_accepted', pid(req))
    relationsChanged(pid(req), other)
    return person(pid(req), other)
  })

  // Retirer un ami, refuser une demande reçue ou annuler une demande envoyée
  api.delete<{ Params: { id: string } }>('/friends/:id', (req, reply) => {
    const other = target(req, reply)
    if (other == null) return
    const rel = relation(pid(req), other)
    if (rel === 'self') return reply.code(400).send({ error: 'self' })
    if (rel === 'family') return reply.code(400).send({ error: 'family', message: 'Les profils de ton compte restent dans tes amis.' })
    removeFriend(pid(req), other)
    dropNotifications(other, 'friend_request', pid(req))
    dropNotifications(pid(req), 'friend_request', other)
    relationsChanged(pid(req), other)
    return { ok: true }
  })

  api.post<{ Params: { id: string } }>('/blocks/:id', (req, reply) => {
    const other = target(req, reply)
    if (other == null) return
    const rel = relation(pid(req), other)
    if (rel === 'self' || rel === 'family') return reply.code(400).send({ error: 'cannot_block' })
    block(pid(req), other)
    dropNotifications(pid(req), 'friend_request', other)
    relationsChanged(pid(req), other)
    return { ok: true }
  })
  api.delete<{ Params: { id: string } }>('/blocks/:id', (req, reply) => {
    const other = target(req, reply)
    if (other == null) return
    unblock(pid(req), other)
    relationsChanged(pid(req), other)
    return { ok: true }
  })

  // ---- Statut annoncé sans WebSocket (app en arrière-plan, future app de bureau / Discord)
  api.post<{ Body: { activity?: unknown } }>('/activity', (req) => {
    setActivity(pid(req), req.body?.activity == null ? null : cleanActivity(req.body.activity))
    return { ok: true }
  })

  // ---- Notifications
  api.get('/notifications', (req) => ({ items: listNotifications(pid(req)).map((n) => notificationView(pid(req), n)), unread: unreadCount(pid(req)) }))
  api.post<{ Body: { ids?: number[] } }>(
    '/notifications/read',
    { schema: { body: { type: 'object', properties: { ids: { type: 'array', items: { type: 'integer' }, maxItems: 200 } } } } },
    (req) => {
      markRead(pid(req), req.body?.ids)
      const unread = unreadCount(pid(req))
      send(pid(req), { type: 'unread', unread })
      return { unread }
    },
  )
}

export function connectSocket(socket:import("ws").WebSocket, userId:number, profileId:number, app:string, check:()=>Promise<string[]|null>, log:import("fastify").FastifyBaseLogger) {
  socket.send(JSON.stringify({type:'hello',me:me(profileId),unread:unreadCount(profileId),unreadChats:unreadChats(profileId)}))
  attach(socket,{userId,profileId,app,features:['social'],check},log)
}

export { kick, restrictApps, deliverRoom } from './hub'
