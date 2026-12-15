// Chat : messages privés (entre amis), groupes, et plus tard les salons d'aide (support) et de watch party (party).
// Messages gardés en base ; envoi en direct aux membres connectés (événements « chat.* » du hub).
import type { Readable } from 'node:stream'
import type { FastifyInstance, FastifyReply } from 'fastify'
import type { ChatFile, ChatMessage, ChatReply, ChatSummary, SharedMedia } from '../types'
import { pid } from '../runtime'
import { db } from '../runtime'
import { safeId, safeImage } from './clean'
import { attach, claimable, discard, duplicate, FileError, fileRow, fileView, filesOf, MAX_FILES, MAX_UPLOAD, receive, receiveGif, recentGifs, removeOf, serve, type FileRow } from './files'
import { gifData, gifPreview, gifsEnabled, searchGifs } from './gifs'
import { on, send } from './hub'
import { people } from './people'
import { areFriends, isAdminProfile, isBlocked, profileBase } from './store'
import { headerFileName } from '../core/fileName'

db.exec(`
CREATE TABLE IF NOT EXISTS conversations (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  kind        TEXT NOT NULL,
  title       TEXT NOT NULL DEFAULT '',
  owner_id    INTEGER REFERENCES profiles(id) ON DELETE SET NULL,
  -- Rattachement (salon de watch party, demande d'aide…)
  ref         TEXT,
  created_at  INTEGER NOT NULL,
  last_at     INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS conversation_members (
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  profile_id      INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  joined_at       INTEGER NOT NULL,
  last_read_id    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (conversation_id, profile_id)
);
CREATE INDEX IF NOT EXISTS conversation_members_profile ON conversation_members (profile_id);
CREATE TABLE IF NOT EXISTS messages (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  author_id       INTEGER REFERENCES profiles(id) ON DELETE SET NULL,
  body            TEXT NOT NULL DEFAULT '',
  media           TEXT,
  created_at      INTEGER NOT NULL,
  edited_at       INTEGER,
  deleted_at      INTEGER
);
CREATE INDEX IF NOT EXISTS messages_conversation ON messages (conversation_id, id);
CREATE TABLE IF NOT EXISTS message_reactions (
  message_id  INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  profile_id  INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  emoji       TEXT NOT NULL,
  PRIMARY KEY (message_id, profile_id, emoji)
);
`)
// Réponse à un message (2026-11-25)
if (!(db.prepare('PRAGMA table_info(messages)').all() as { name: string }[]).some((c) => c.name === 'reply_to'))
  db.exec('ALTER TABLE messages ADD COLUMN reply_to INTEGER')

export type ChatKind = ChatSummary['kind']
const MAX_GROUP = 20
const MAX_BODY = 2000
/** Réactions proposées (une liste fermée : pas de texte libre caché dans une « réaction ») */
export const REACTIONS = ['❤️', '😂', '😮', '😢', '🔥', '👍', '👎', '🍿']

export interface ConvRow {
  id: number
  kind: ChatKind
  title: string
  owner_id: number | null
  ref: string | null
  created_at: number
  last_at: number
}
interface MsgRow {
  id: number
  conversation_id: number
  author_id: number | null
  body: string
  media: string | null
  reply_to: number | null
  created_at: number
  edited_at: number | null
  deleted_at: number | null
}

// ---------------------------------------------------------------- lecture

export const conversation = (id: number) => db.prepare('SELECT * FROM conversations WHERE id = ?').get(id) as ConvRow | undefined
export const memberIds = (conv: number) =>
  (db.prepare('SELECT profile_id FROM conversation_members WHERE conversation_id = ? ORDER BY joined_at').all(conv) as { profile_id: number }[]).map((r) => r.profile_id)
export const isMember = (conv: number, profileId: number) =>
  !!db.prepare('SELECT 1 FROM conversation_members WHERE conversation_id = ? AND profile_id = ?').get(conv, profileId)

/** Qui reçoit les événements en direct d'une conversation (aide : plus les admins rétrogradés) */
function audience(conv: number) {
  const ids = memberIds(conv)
  const c = conversation(conv)
  return c?.kind === 'support' ? ids.filter((id) => supportAllowed(c, id)) : ids
}

function reactionsOf(ids: number[]) {
  const out = new Map<number, Record<string, string[]>>()
  if (!ids.length) return out
  const rows = db
    .prepare(`SELECT message_id, profile_id, emoji FROM message_reactions WHERE message_id IN (${ids.map(() => '?').join(',')})`)
    .all(...ids) as { message_id: number; profile_id: number; emoji: string }[]
  for (const r of rows) {
    const m = out.get(r.message_id) ?? {}
    ;(m[r.emoji] ??= []).push(String(r.profile_id))
    out.set(r.message_id, m)
  }
  return out
}

const MEDIA_LABEL: Record<SharedMedia['kind'], string> = {
  movie: 'Film', series: 'Série', episode: 'Épisode', album: 'Album', track: 'Titre', artist: 'Artiste', playlist: 'Playlist', channel: 'Chaîne', book: 'Livre', game: 'Jeu', party: 'Invitation', video: 'Vidéo', ytplaylist: 'Playlist vidéo',
}
const FILE_LABEL: Record<ChatFile['kind'], string> = { image: 'Photo', gif: 'GIF', video: 'Vidéo', audio: 'Son', file: 'Fichier' }

/** Extrait du message auquel on répond (même conversation seulement) */
function replyView(id: number, conv: number): ChatReply | undefined {
  const r = message(id)
  if (!r || r.conversation_id !== conv) return undefined
  const base = { id: r.id, authorId: r.author_id == null ? null : String(r.author_id) }
  if (r.deleted_at != null) return { ...base, text: '' }
  if (r.body) return { ...base, text: r.body.slice(0, 140) }
  if (r.media)
    try {
      const m = cleanMedia(JSON.parse(r.media))
      if (m) return { ...base, text: `${MEDIA_LABEL[m.kind]} · ${m.title}` }
    } catch {
      /* carte abîmée : ignorée */
    }
  const f = filesOf([r.id]).get(r.id)?.[0]
  return { ...base, text: f ? (f.kind === 'file' ? f.name : FILE_LABEL[f.kind]) : '' }
}

function messageView(r: MsgRow, reactions: Record<string, string[]> = {}, files: ChatFile[] | undefined = r.deleted_at == null ? filesOf([r.id]).get(r.id) : undefined): ChatMessage {
  const deleted = r.deleted_at != null
  let media: SharedMedia | undefined
  // Renettoyée à la lecture : une carte gardée avant un durcissement des règles ne passe pas pour autant
  if (r.media && !deleted)
    try {
      media = cleanMedia(JSON.parse(r.media))
    } catch {
      /* carte abîmée : ignorée */
    }
  return {
    id: r.id,
    chatId: String(r.conversation_id),
    authorId: r.author_id == null ? null : String(r.author_id),
    body: deleted ? '' : r.body,
    media,
    files: deleted ? undefined : files,
    replyTo: r.reply_to && !deleted ? replyView(r.reply_to, r.conversation_id) : undefined,
    reactions: deleted ? {} : reactions,
    createdAt: r.created_at,
    editedAt: r.edited_at ?? undefined,
    deleted: deleted || undefined,
  }
}

export function messagesOf(conv: number, before?: number, limit = 50): ChatMessage[] {
  const rows = (
    before
      ? db.prepare('SELECT * FROM messages WHERE conversation_id = ? AND id < ? ORDER BY id DESC LIMIT ?').all(conv, before, limit)
      : db.prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT ?').all(conv, limit)
  ) as MsgRow[]
  const ids = rows.map((r) => r.id)
  const reactions = reactionsOf(ids)
  const files = filesOf(ids)
  return rows.reverse().map((r) => messageView(r, reactions.get(r.id), files.get(r.id) ?? []))
}

const message = (id: number) => db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as MsgRow | undefined

function unreadIn(conv: number, profileId: number) {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n FROM messages m JOIN conversation_members c ON c.conversation_id = m.conversation_id AND c.profile_id = ?
       WHERE m.conversation_id = ? AND m.id > c.last_read_id AND m.author_id IS NOT NULL AND m.author_id != ? AND m.deleted_at IS NULL`,
    )
    .get(profileId, conv, profileId) as { n: number }
  return row.n
}

export function summary(conv: ConvRow, viewer: number): ChatSummary {
  const ids = memberIds(conv.id)
  const members = people(viewer, ids)
  const lastRow = db.prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT 1').get(conv.id) as MsgRow | undefined
  const reads = db.prepare('SELECT profile_id, last_read_id FROM conversation_members WHERE conversation_id = ?').all(conv.id) as { profile_id: number; last_read_id: number }[]
  const others = members.filter((m) => m.id !== String(viewer))
  return {
    id: String(conv.id),
    kind: conv.kind,
    // Aide : « Aide » pour la personne, « Aide · Maïté » pour les admins
    title:
      conv.kind === 'support'
        ? conv.ref === `support:${viewer}`
          ? 'Aide (admins)'
          : `Aide · ${members.find((m) => conv.ref === `support:${m.id}`)?.name ?? '…'}`
        : conv.title || (conv.kind === 'direct' ? (others[0]?.name ?? 'Conversation') : others.map((m) => m.name).join(', ') || 'Groupe'),
    members,
    last: lastRow ? messageView(lastRow) : undefined,
    unread: unreadIn(conv.id, viewer),
    readBy: Object.fromEntries(reads.map((r) => [String(r.profile_id), r.last_read_id])),
    createdAt: conv.created_at,
    ownerId: conv.owner_id != null ? String(conv.owner_id) : undefined,
  }
}

/** Conversations d'un profil (les plus récentes d'abord) ; [kinds] : filtre */
export function listChats(profileId: number, kinds: ChatKind[] = ['direct', 'group', 'support']) {
  const rows = db
    .prepare(
      `SELECT c.* FROM conversations c JOIN conversation_members m ON m.conversation_id = c.id
       WHERE m.profile_id = ? AND c.kind IN (${kinds.map(() => '?').join(',')}) ORDER BY c.last_at DESC LIMIT 100`,
    )
    .all(profileId, ...kinds) as ConvRow[]
  return rows.filter((c) => c.kind !== 'support' || supportAllowed(c, profileId)).map((c) => summary(c, profileId))
}

/** Conversations avec des messages non lus (pastille) */
export function unreadChats(profileId: number) {
  const row = db
    .prepare(
      `SELECT COUNT(DISTINCT m.conversation_id) AS n FROM messages m
       JOIN conversation_members c ON c.conversation_id = m.conversation_id AND c.profile_id = ?
       JOIN conversations v ON v.id = m.conversation_id AND v.kind IN ('direct', 'group', 'support')
       WHERE m.id > c.last_read_id AND m.author_id IS NOT NULL AND m.author_id != ? AND m.deleted_at IS NULL`,
    )
    .get(profileId, profileId) as { n: number }
  return row.n
}

// ---------------------------------------------------------------- écriture

export function createConversation(kind: ChatKind, owner: number | null, members: number[], title = '', ref: string | null = null) {
  const now = Date.now()
  return db.transaction(() => {
    const r = db.prepare('INSERT INTO conversations (kind, title, owner_id, ref, created_at, last_at) VALUES (?, ?, ?, ?, ?, ?)').run(kind, title, owner, ref, now, now)
    const id = Number(r.lastInsertRowid)
    const add = db.prepare('INSERT OR IGNORE INTO conversation_members (conversation_id, profile_id, joined_at) VALUES (?, ?, ?)')
    for (const m of new Set(members)) add.run(id, m, now)
    return id
  })()
}

export function findDirect(a: number, b: number) {
  const row = db
    .prepare(
      `SELECT c.id FROM conversations c
       WHERE c.kind = 'direct'
         AND EXISTS (SELECT 1 FROM conversation_members WHERE conversation_id = c.id AND profile_id = ?)
         AND EXISTS (SELECT 1 FROM conversation_members WHERE conversation_id = c.id AND profile_id = ?)`,
    )
    .get(a, b) as { id: number } | undefined
  return row?.id
}

export function addMembers(conv: number, ids: number[]) {
  const add = db.prepare('INSERT OR IGNORE INTO conversation_members (conversation_id, profile_id, joined_at, last_read_id) VALUES (?, ?, ?, ?)')
  const last = (db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM messages WHERE conversation_id = ?').get(conv) as { id: number }).id
  return db.transaction(() => ids.filter((id) => add.run(conv, id, Date.now(), last).changes > 0))()
}

export function removeMember(conv: number, profileId: number) {
  db.prepare('DELETE FROM conversation_members WHERE conversation_id = ? AND profile_id = ?').run(conv, profileId)
  const c = conversation(conv)
  const left = memberIds(conv)
  if (!left.length) db.prepare('DELETE FROM conversations WHERE id = ?').run(conv)
  else if (c?.owner_id === profileId) db.prepare('UPDATE conversations SET owner_id = ? WHERE id = ?').run(left[0], conv)
}

/** Page interne d'un contenu partagé, toujours reconstruite ici : un lien envoyé par un client n'est jamais repris */
const PAGE: Record<SharedMedia['kind'], (id: string) => string | undefined> = {
  movie: (id) => (/^movie-\d+$/.test(id) ? `/video/title/${id}` : undefined),
  series: (id) => (/^tv-\d+$/.test(id) ? `/video/title/${id}` : undefined),
  episode: (id) => {
    const m = /^(tv-\d+):(S\d{1,3}E\d{1,4})$/.exec(id)
    return m ? `/video/title/${m[1]}?ep=${m[2]}` : undefined
  },
  album: (id) => `/music/album/${encodeURIComponent(id)}`,
  artist: (id) => `/music/artist/${encodeURIComponent(id)}`,
  // Mixes et listes intelligentes : propres à un profil, rien à partager
  playlist: (id) => (/^os(mix|mart)-/.test(id) ? undefined : `/music/playlist/${encodeURIComponent(id)}`),
  track: (id) => (/^[\w-]{11}$/.test(id) ? `/music/track/${id}` : undefined),
  channel: (id) => `/live/watch/${encodeURIComponent(id)}`,
  book: (id) => (/^\d+$/.test(id) ? `/books/book/${id}` : undefined),
  game: (id) => (/^\d+$/.test(id) ? `/jeux/jeu/${id}` : undefined),
  party: (id) => (/^[\w-]{6,12}$/.test(id) ? `/party/${id}` : undefined),
  // Vidéo YouTube (mode Vidéos), 0.40.0
  video: (id) => (/^[\w-]{11}$/.test(id) ? `/videos/v/${id}` : undefined),
  // Playlist YouTube (mode Vidéos), 0.40.0 : distincte d'une playlist musicale
  ytplaylist: (id) => (/^[\w-]{12,64}$/.test(id) ? `/videos/playlist/${id}` : undefined),
}

/** Contenu partagé, nettoyé (page reconstruite, image d'un hébergeur connu) */
export function cleanMedia(raw: unknown): SharedMedia | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const r = raw as Record<string, unknown>
  const s = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined)
  if (typeof r.kind !== 'string' || !Object.hasOwn(PAGE, r.kind)) return undefined
  const kind = r.kind as SharedMedia['kind']
  const id = safeId(s(r.id, 80))
  const title = s(r.title, 140)
  const href = id && PAGE[kind](id)
  if (!id || !title || !href) return undefined
  return { kind, id, title, subtitle: s(r.subtitle, 140), imageUrl: safeImage(s(r.imageUrl, 500)), href }
}

/** Appelés après chaque message (aide : prévenir les admins) */
export const afterPost: ((conv: ConvRow, msg: ChatMessage) => void)[] = []

/** Nouveau message (authorId null : message du système), envoyé en direct aux membres */
export function postMessage(conv: number, authorId: number | null, body: string, media?: SharedMedia, extra: { files?: FileRow[]; replyTo?: number } = {}) {
  const now = Date.now()
  const id = db.transaction(() => {
    const r = db.prepare('INSERT INTO messages (conversation_id, author_id, body, media, reply_to, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(conv, authorId, body.slice(0, MAX_BODY), media ? JSON.stringify(media) : null, extra.replyTo ?? null, now)
    const id = Number(r.lastInsertRowid)
    if (extra.files?.length) attach(extra.files, id)
    db.prepare('UPDATE conversations SET last_at = ? WHERE id = ?').run(now, conv)
    if (authorId != null) db.prepare('UPDATE conversation_members SET last_read_id = ? WHERE conversation_id = ? AND profile_id = ?').run(id, conv, authorId)
    return id
  })()
  const msg = messageView(message(id)!)
  for (const m of audience(conv)) send(m, { type: 'chat.message', chatId: String(conv), message: msg, unreadChats: unreadChats(m) })
  const c = conversation(conv)
  if (c) for (const h of afterPost) h(c, msg)
  return msg
}

function markRead(conv: number, profileId: number, lastId: number) {
  const max = (db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM messages WHERE conversation_id = ?').get(conv) as { id: number }).id
  const id = Math.min(lastId, max)
  const changed = db.prepare('UPDATE conversation_members SET last_read_id = ? WHERE conversation_id = ? AND profile_id = ? AND last_read_id < ?').run(id, conv, profileId, id).changes
  if (!changed) return
  for (const m of audience(conv)) send(m, { type: 'chat.read', chatId: String(conv), profileId: String(profileId), lastId: id })
  send(profileId, { type: 'chat.unread', unreadChats: unreadChats(profileId) })
}

const chatUpdated = (conv: number, ids = audience(conv)) => {
  for (const m of ids) send(m, { type: 'chat.updated', chatId: String(conv) })
}

// Débit : 20 messages par 10 s et par profil
const sent = new Map<number, number[]>()
function allowSend(profileId: number) {
  const now = Date.now()
  const list = (sent.get(profileId) ?? []).filter((t) => now - t < 10_000)
  if (list.length >= 20) return false
  list.push(now)
  sent.set(profileId, list)
  return true
}

// « En train d'écrire » : relayé aux autres membres (rien n'est gardé)
on('chat.typing', (c, m) => {
  const conv = memberConv(String(m.chatId), c.profileId)
  if (!conv || !canWrite(conv, c.profileId)) return
  for (const id of audience(conv.id)) if (id !== c.profileId) send(id, { type: 'chat.typing', chatId: String(conv.id), profileId: String(c.profileId) })
})

// ---------------------------------------------------------------- routes (/social/chats)

/** Aide : la personne qui l'a ouverte, ou un admin (rôle actuel) */
const supportAllowed = (c: ConvRow, profileId: number) => c.ref === `support:${profileId}` || isAdminProfile(profileId)

/** Conversation dont le profil est membre, sinon 404 */
function memberConv(id: string, profileId: number) {
  const n = Number(id)
  const c = Number.isInteger(n) ? conversation(n) : undefined
  if (!c || !isMember(c.id, profileId)) return null
  return c.kind !== 'support' || supportAllowed(c, profileId) ? c : null
}

/** Salons (branchés par party.ts) : encore ouvert pour ce membre ? carte d'invitation, invités ajoutés au passage */
export const partyChat = {
  open: (_ref: string | null, _profileId: number) => false,
  invite: (_partyId: string, _by: number, _ids: number[]): SharedMedia | undefined => undefined,
}

/**
 * Peut-on écrire dans cette conversation ? Message privé : plus amis ou blocage → non. Watch party : seulement les
 * membres d'un salon encore ouvert (le chat d'un salon fini ou quitté se relit, ne s'écrit plus).
 */
function canWrite(c: ConvRow, me: number) {
  if (c.kind === 'party') return partyChat.open(c.ref, me)
  if (c.kind !== 'direct') return true
  const other = memberIds(c.id).find((id) => id !== me)
  return other != null && areFriends(me, other) && !isBlocked(me, other)
}

const fileFail = (reply: FastifyReply, e: unknown) => {
  if (e instanceof FileError) return reply.code(e.status).send({ error: 'file', message: e.message })
  throw e
}

export async function chatRoutes(api: FastifyInstance) {
  api.get('/', (req) => listChats(pid(req)))

  // ---- Pièces jointes (nom encodé dans X-File-Name, corps = le fichier)
  await api.register(async (up) => {
    up.addContentTypeParser('application/octet-stream', { bodyLimit: MAX_UPLOAD }, (_req, payload, done) => done(null, payload))
    up.post<{ Params: { id: string } }>('/:id/files', { bodyLimit: MAX_UPLOAD }, async (req, reply) => {
      const me = pid(req)
      const c = memberConv(req.params.id, me)
      if (!c) return reply.code(404).send({ error: 'not_found' })
      if (!canWrite(c, me)) return reply.code(403).send({ error: 'cannot_write', message: 'Vous n’êtes plus amis : impossible d’écrire.' })
      if (Number(req.headers['content-length'] ?? 0) > MAX_UPLOAD) return reply.code(413).send({ error: 'file', message: 'Fichier trop lourd (80 Mo au plus).' })
      let name: string
      try {
        name = headerFileName(req.headers['x-file-name']).slice(0, 300)
      } catch {
        return reply.code(400).send({ error: 'bad_name' })
      }
      if (!req.body) return reply.code(400).send({ error: 'empty' })
      try {
        return fileView(await receive(c.id, me, name, req.body as Readable))
      } catch (e) {
        return fileFail(reply, e)
      }
    })
  })
  api.get<{ Params: { id: string; fid: string } }>('/:id/files/:fid', (req, reply) => {
    const c = memberConv(req.params.id, pid(req))
    const f = c && fileRow(c.id, req.params.fid)
    // Pas encore envoyé : visible de son auteur seulement
    if (!f || (f.message_id === null && f.uploader_id !== pid(req))) return reply.code(404).send({ error: 'not_found' })
    return serve(req, reply, f)
  })
  api.delete<{ Params: { id: string; fid: string } }>('/:id/files/:fid', async (req, reply) => {
    const c = memberConv(req.params.id, pid(req))
    const f = c && fileRow(c.id, req.params.fid)
    if (!f || f.message_id !== null || f.uploader_id !== pid(req)) return reply.code(404).send({ error: 'not_found' })
    await discard(f)
    return { ok: true }
  })
  // Reprendre un fichier d'une conversation dont on est membre (GIF récent, transfert)
  api.post<{ Params: { id: string }; Body: { chatId: string; fileId: string } }>(
    '/:id/files/copy',
    { schema: { body: { type: 'object', required: ['chatId', 'fileId'], properties: { chatId: { type: 'string', maxLength: 12 }, fileId: { type: 'string', maxLength: 40 } } } } },
    async (req, reply) => {
      const me = pid(req)
      const c = memberConv(req.params.id, me)
      const from = memberConv(req.body.chatId, me)
      const src = from && fileRow(from.id, req.body.fileId)
      if (!c || !src || src.message_id === null) return reply.code(404).send({ error: 'not_found' })
      if (!canWrite(c, me)) return reply.code(403).send({ error: 'cannot_write' })
      try {
        return fileView(await duplicate(src, c.id, me))
      } catch (e) {
        return fileFail(reply, e)
      }
    },
  )
  // ---- GIF : récents de ce profil, recherche GIPHY relayée (si configurée)
  api.get<{ Querystring: { q?: string } }>('/gifs', async (req) => ({
    enabled: gifsEnabled(),
    recent: recentGifs(pid(req))
      .filter((r) => memberConv(String(r.conversation_id), pid(req)))
      .map((r) => ({ ...fileView(r), chatId: String(r.conversation_id) })),
    items: gifsEnabled() ? await searchGifs(String(req.query.q ?? '')).catch(() => []) : [],
  }))
  api.get<{ Params: { gif: string } }>('/gifs/:gif/preview', async (req, reply) => {
    const data = await gifPreview(req.params.gif)?.catch(() => null)
    if (!data) return reply.code(404).send({ error: 'not_found' })
    return reply.header('Content-Type', 'image/gif').header('Content-Security-Policy', "default-src 'none'; sandbox").header('Cache-Control', 'private, max-age=86400').send(data)
  })
  api.post<{ Params: { id: string }; Body: { gif: string } }>(
    '/:id/gif',
    { schema: { body: { type: 'object', required: ['gif'], properties: { gif: { type: 'string', maxLength: 40 } } } } },
    async (req, reply) => {
      const me = pid(req)
      const c = memberConv(req.params.id, me)
      if (!c || !canWrite(c, me)) return reply.code(404).send({ error: 'not_found' })
      try {
        const g = await gifData(req.body.gif)
        if (!g) return reply.code(404).send({ error: 'not_found' })
        return fileView(await receiveGif(c.id, me, g.title, g.data))
      } catch (e) {
        return e instanceof FileError ? fileFail(reply, e) : reply.code(502).send({ error: 'gif', message: 'Ce GIF n’est pas disponible.' })
      }
    },
  )

  // Nouveau message privé (ou celui qui existe déjà) ou nouveau groupe, avec des amis seulement
  api.post<{ Body: { members: string[]; title?: string } }>(
    '/',
    {
      schema: {
        body: {
          type: 'object',
          required: ['members'],
          properties: { members: { type: 'array', items: { type: 'string', maxLength: 12 }, minItems: 1, maxItems: MAX_GROUP - 1 }, title: { type: 'string', maxLength: 60 } },
        },
      },
    },
    (req, reply) => {
      const me = pid(req)
      const ids = [...new Set(req.body.members.map(Number))].filter((id) => id !== me)
      if (!ids.length || ids.some((id) => !profileBase(id) || !areFriends(me, id))) return reply.code(403).send({ error: 'not_friends', message: 'On ne peut écrire qu’à ses amis.' })
      if (ids.length === 1 && !req.body.title) {
        const existing = findDirect(me, ids[0])
        const id = existing ?? createConversation('direct', null, [me, ids[0]])
        return summary(conversation(id)!, me)
      }
      const id = createConversation('group', me, [me, ...ids], req.body.title?.trim() ?? '')
      postMessage(id, null, `${profileBase(me)!.name} a créé le groupe`)
      chatUpdated(id)
      return summary(conversation(id)!, me)
    },
  )

  api.get<{ Params: { id: string } }>('/:id', (req, reply) => {
    const c = memberConv(req.params.id, pid(req))
    return c ? summary(c, pid(req)) : reply.code(404).send({ error: 'not_found' })
  })

  api.get<{ Params: { id: string }; Querystring: { before?: string; limit?: string } }>('/:id/messages', (req, reply) => {
    const c = memberConv(req.params.id, pid(req))
    if (!c) return reply.code(404).send({ error: 'not_found' })
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50))
    return messagesOf(c.id, Number(req.query.before) || undefined, limit)
  })

  api.post<{ Params: { id: string }; Body: { body?: string; media?: unknown; files?: string[]; replyTo?: number } }>(
    '/:id/messages',
    {
      schema: {
        body: {
          type: 'object',
          properties: {
            body: { type: 'string', maxLength: MAX_BODY },
            media: { type: 'object' },
            files: { type: 'array', items: { type: 'string', maxLength: 40 }, maxItems: MAX_FILES, uniqueItems: true },
            replyTo: { type: 'integer', minimum: 1 },
          },
        },
      },
    },
    (req, reply) => {
      const me = pid(req)
      const c = memberConv(req.params.id, me)
      if (!c) return reply.code(404).send({ error: 'not_found' })
      if (!canWrite(c, me)) return reply.code(403).send({ error: 'cannot_write', message: 'Vous n’êtes plus amis : impossible d’écrire.' })
      const body = (req.body.body ?? '').trim()
      let media = cleanMedia(req.body.media)
      const files = claimable(c.id, me, req.body.files ?? [])
      if (!files) return reply.code(400).send({ error: 'bad_files', message: 'Une pièce jointe a expiré : renvoie-la.' })
      if (!body && !media && !files.length) return reply.code(400).send({ error: 'empty' })
      if (!allowSend(me)) return reply.code(429).send({ error: 'slow_down', message: 'Doucement : trop de messages d’un coup.' })
      // Invitation à un salon : carte écrite par le serveur, membres de la conversation invités
      if (media?.kind === 'party') {
        media = partyChat.invite(media.id, me, memberIds(c.id))
        if (!media) return reply.code(404).send({ error: 'party_ended', message: 'Ce salon est terminé.' })
      }
      const target = req.body.replyTo ? message(req.body.replyTo) : undefined
      return postMessage(c.id, me, body, media, { files, replyTo: target?.conversation_id === c.id ? target.id : undefined })
    },
  )

  api.post<{ Params: { id: string }; Body: { lastId: number } }>(
    '/:id/read',
    { schema: { body: { type: 'object', required: ['lastId'], properties: { lastId: { type: 'integer', minimum: 0 } } } } },
    (req, reply) => {
      const c = memberConv(req.params.id, pid(req))
      if (!c) return reply.code(404).send({ error: 'not_found' })
      markRead(c.id, pid(req), req.body.lastId)
      return { ok: true, unreadChats: unreadChats(pid(req)) }
    },
  )

  // Modifier / supprimer son message
  api.patch<{ Params: { id: string; mid: string }; Body: { body: string } }>(
    '/:id/messages/:mid',
    { schema: { body: { type: 'object', required: ['body'], properties: { body: { type: 'string', minLength: 1, maxLength: MAX_BODY } } } } },
    (req, reply) => {
      const c = memberConv(req.params.id, pid(req))
      const m = message(Number(req.params.mid))
      if (!c || !m || m.conversation_id !== c.id || m.author_id !== pid(req) || m.deleted_at) return reply.code(404).send({ error: 'not_found' })
      if (!req.body.body.trim() && !m.media && !filesOf([m.id]).size) return reply.code(400).send({ error: 'empty' })
      db.prepare('UPDATE messages SET body = ?, edited_at = ? WHERE id = ?').run(req.body.body.trim(), Date.now(), m.id)
      const view = messageView(message(m.id)!, reactionsOf([m.id]).get(m.id))
      for (const id of audience(c.id)) send(id, { type: 'chat.edited', chatId: String(c.id), message: view })
      return view
    },
  )
  api.delete<{ Params: { id: string; mid: string } }>('/:id/messages/:mid', (req, reply) => {
    const c = memberConv(req.params.id, pid(req))
    const m = message(Number(req.params.mid))
    if (!c || !m || m.conversation_id !== c.id || m.author_id !== pid(req)) return reply.code(404).send({ error: 'not_found' })
    db.prepare("UPDATE messages SET deleted_at = ?, body = '', media = NULL WHERE id = ?").run(Date.now(), m.id)
    db.prepare('DELETE FROM message_reactions WHERE message_id = ?').run(m.id)
    removeOf(m.id)
    const view = messageView(message(m.id)!)
    for (const id of audience(c.id)) send(id, { type: 'chat.edited', chatId: String(c.id), message: view })
    return { ok: true }
  })

  // Réaction (ajoutée, ou retirée si elle y était)
  api.post<{ Params: { id: string; mid: string }; Body: { emoji: string } }>(
    '/:id/messages/:mid/reactions',
    { schema: { body: { type: 'object', required: ['emoji'], properties: { emoji: { type: 'string', maxLength: 8 } } } } },
    (req, reply) => {
      const me = pid(req)
      const c = memberConv(req.params.id, me)
      const m = message(Number(req.params.mid))
      if (!c || !m || m.conversation_id !== c.id || m.deleted_at) return reply.code(404).send({ error: 'not_found' })
      if (!REACTIONS.includes(req.body.emoji)) return reply.code(400).send({ error: 'bad_emoji' })
      const del = db.prepare('DELETE FROM message_reactions WHERE message_id = ? AND profile_id = ? AND emoji = ?').run(m.id, me, req.body.emoji)
      if (!del.changes) db.prepare('INSERT INTO message_reactions (message_id, profile_id, emoji) VALUES (?, ?, ?)').run(m.id, me, req.body.emoji)
      const reactions = reactionsOf([m.id]).get(m.id) ?? {}
      for (const id of audience(c.id)) send(id, { type: 'chat.reaction', chatId: String(c.id), messageId: m.id, reactions })
      return { reactions }
    },
  )

  // ---- Groupes : nom, ajout (ses amis), retrait (créateur), départ
  api.patch<{ Params: { id: string }; Body: { title: string } }>(
    '/:id',
    { schema: { body: { type: 'object', required: ['title'], properties: { title: { type: 'string', maxLength: 60 } } } } },
    (req, reply) => {
      const c = memberConv(req.params.id, pid(req))
      if (!c || c.kind !== 'group') return reply.code(404).send({ error: 'not_found' })
      db.prepare('UPDATE conversations SET title = ? WHERE id = ?').run(req.body.title.trim(), c.id)
      postMessage(c.id, null, `${profileBase(pid(req))!.name} a renommé le groupe « ${req.body.title.trim() || 'sans nom'} »`)
      chatUpdated(c.id)
      return summary(conversation(c.id)!, pid(req))
    },
  )
  api.post<{ Params: { id: string }; Body: { members: string[] } }>(
    '/:id/members',
    { schema: { body: { type: 'object', required: ['members'], properties: { members: { type: 'array', items: { type: 'string', maxLength: 12 }, minItems: 1, maxItems: MAX_GROUP } } } } },
    (req, reply) => {
      const me = pid(req)
      const c = memberConv(req.params.id, me)
      if (!c || c.kind !== 'group') return reply.code(404).send({ error: 'not_found' })
      const ids = req.body.members.map(Number).filter((id) => profileBase(id) && areFriends(me, id))
      if (memberIds(c.id).length + ids.length > MAX_GROUP) return reply.code(400).send({ error: 'too_many', message: `${MAX_GROUP} personnes au plus par groupe.` })
      const added = addMembers(c.id, ids)
      if (added.length) postMessage(c.id, null, `${profileBase(me)!.name} a ajouté ${added.map((id) => profileBase(id)!.name).join(', ')}`)
      chatUpdated(c.id)
      return summary(conversation(c.id)!, me)
    },
  )
  api.delete<{ Params: { id: string; member: string } }>('/:id/members/:member', (req, reply) => {
    const me = pid(req)
    const c = memberConv(req.params.id, me)
    if (!c || c.kind !== 'group') return reply.code(404).send({ error: 'not_found' })
    const target = req.params.member === 'me' ? me : Number(req.params.member)
    if (target !== me && c.owner_id !== me) return reply.code(403).send({ error: 'not_owner' })
    if (!isMember(c.id, target)) return reply.code(404).send({ error: 'not_member' })
    const before = memberIds(c.id)
    removeMember(c.id, target)
    if (conversation(c.id)) postMessage(c.id, null, target === me ? `${profileBase(me)!.name} a quitté le groupe` : `${profileBase(me)!.name} a retiré ${profileBase(target)?.name ?? 'quelqu’un'}`)
    chatUpdated(c.id, before)
    return { ok: true }
  })
}
