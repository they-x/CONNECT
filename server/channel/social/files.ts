// Pièces jointes du chat : images, GIF, vidéos, sons et documents. Règles de sécurité :
// - la nature du fichier vient de son contenu (octets de tête), jamais du nom ni du type annoncés ;
// - images et vidéos réécrites par ffmpeg (métadonnées, position GPS et contenu caché retirés), GIF relus bloc à bloc ;
// - documents : liste fermée d'extensions, contenu vérifié, toujours servis en téléchargement ;
// - lecture réservée aux membres de la conversation, réponse en bac à sable (CSP), noms et tailles bornés, quotas.
import { execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { copyFile, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { Transform, type Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { FastifyReply, FastifyRequest } from 'fastify'
import type { ChatFile } from '../types'
import { config } from '../runtime'
import { db } from '../runtime'
import { contentDisposition } from '../core/fileName'

db.exec(`
CREATE TABLE IF NOT EXISTS chat_files (
  id              TEXT PRIMARY KEY,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  message_id      INTEGER REFERENCES messages(id) ON DELETE CASCADE,
  uploader_id     INTEGER REFERENCES profiles(id) ON DELETE SET NULL,
  kind            TEXT NOT NULL,
  mime            TEXT NOT NULL,
  name            TEXT NOT NULL,
  size            INTEGER NOT NULL,
  width           INTEGER,
  height          INTEGER,
  sha256          TEXT NOT NULL,
  created_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_files_message ON chat_files (message_id);
CREATE INDEX IF NOT EXISTS chat_files_uploader ON chat_files (uploader_id, created_at);
`)

export interface FileRow {
  id: string
  conversation_id: number
  message_id: number | null
  uploader_id: number | null
  kind: ChatFile['kind']
  mime: string
  name: string
  size: number
  width: number | null
  height: number | null
  sha256: string
  created_at: number
}

const DIR = path.join(config.dataDir, 'chat-files')
const TMP = path.join(DIR, 'tmp')
rmSync(TMP, { recursive: true, force: true })
mkdirSync(TMP, { recursive: true })

const MB = 1024 * 1024
/** Taille la plus grande acceptée à l'envoi (Cloudflare coupe à 100 Mo) */
export const MAX_UPLOAD = 80 * MB
const MAX_BY_KIND: Record<ChatFile['kind'], number> = { image: 25 * MB, gif: 15 * MB, video: 80 * MB, audio: 40 * MB, file: 50 * MB }
/** Fichiers par message */
export const MAX_FILES = 6
/** Par profil sur 30 jours glissants, et en tout sur le disque */
const PROFILE_QUOTA = Number(process.env.CHAT_FILES_PROFILE_MB ?? 1024) * MB
const TOTAL_QUOTA = Number(process.env.CHAT_FILES_MAX_GB ?? 15) * 1024 * MB
/** Fichier envoyé mais jamais rattaché à un message */
const ORPHAN_MS = 3600_000
const MAX_PIXELS = 60_000_000

export class FileError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

export const filePath = (id: string) => path.join(DIR, id)

export const fileView = (r: FileRow): ChatFile => ({
  id: r.id,
  kind: r.kind,
  name: r.name,
  mime: r.mime,
  size: r.size,
  width: r.width ?? undefined,
  height: r.height ?? undefined,
  path: `/social/chats/${r.conversation_id}/files/${r.id}`,
})

export function filesOf(messageIds: number[]) {
  const out = new Map<number, ChatFile[]>()
  if (!messageIds.length) return out
  const rows = db.prepare(`SELECT * FROM chat_files WHERE message_id IN (${messageIds.map(() => '?').join(',')}) ORDER BY rowid`).all(...messageIds) as FileRow[]
  for (const r of rows) out.set(r.message_id!, [...(out.get(r.message_id!) ?? []), fileView(r)])
  return out
}

export const fileRow = (conv: number, id: string) => db.prepare('SELECT * FROM chat_files WHERE id = ? AND conversation_id = ?').get(id, conv) as FileRow | undefined

// ---------------------------------------------------------------- nature du fichier

type Sniffed = { kind: ChatFile['kind']; mime: string; ext: string; demuxer?: string }

const ascii = (b: Buffer, at: number, len: number) => b.subarray(at, at + len).toString('latin1')

/** Documents admis : extension → type servi et marque de début attendue (texte : UTF-8 sans octet nul) */
const DOCS: Record<string, { mime: string; magic: (b: Buffer) => boolean }> = {
  pdf: { mime: 'application/pdf', magic: (b) => ascii(b, 0, 5) === '%PDF-' },
  txt: { mime: 'text/plain; charset=utf-8', magic: () => true },
  md: { mime: 'text/plain; charset=utf-8', magic: () => true },
  csv: { mime: 'text/plain; charset=utf-8', magic: () => true },
  json: { mime: 'text/plain; charset=utf-8', magic: () => true },
  srt: { mime: 'text/plain; charset=utf-8', magic: () => true },
  vtt: { mime: 'text/plain; charset=utf-8', magic: () => true },
  ...Object.fromEntries(
    ['docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'epub', 'cbz', 'zip'].map((e) => [e, { mime: e === 'epub' ? 'application/epub+zip' : 'application/zip', magic: (b: Buffer) => ascii(b, 0, 4) === 'PK\x03\x04' }]),
  ),
  '7z': { mime: 'application/x-7z-compressed', magic: (b) => b.subarray(0, 6).equals(Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) },
  rar: { mime: 'application/vnd.rar', magic: (b) => ascii(b, 0, 6) === 'Rar!\x1a\x07' },
}
const TEXT = new Set(['txt', 'md', 'csv', 'json', 'srt', 'vtt'])

function sniff(b: Buffer, ext: string): Sniffed | null {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { kind: 'image', mime: 'image/jpeg', ext: 'jpg', demuxer: 'jpeg_pipe' }
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { kind: 'image', mime: 'image/png', ext: 'png', demuxer: 'png_pipe' }
  if (ascii(b, 0, 6) === 'GIF87a' || ascii(b, 0, 6) === 'GIF89a') return { kind: 'gif', mime: 'image/gif', ext: 'gif', demuxer: 'gif' }
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') return { kind: 'image', mime: 'image/webp', ext: 'webp', demuxer: 'webp_pipe' }
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WAVE') return { kind: 'audio', mime: 'audio/wav', ext: 'wav', demuxer: 'wav' }
  if (ascii(b, 4, 4) === 'ftyp') {
    const brand = ascii(b, 8, 4)
    if (/^(M4A |M4B )$/.test(brand)) return { kind: 'audio', mime: 'audio/mp4', ext: 'm4a', demuxer: 'mov' }
    if (/^(isom|iso[2-9]|mp4[12]|avc1|M4V |qt {2}|dash|MSNV|3gp[4-9]|mmp4)$/.test(brand)) return { kind: 'video', mime: 'video/mp4', ext: 'mp4', demuxer: 'mov' }
    return null
  }
  if (b.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) return { kind: 'video', mime: 'video/webm', ext: 'webm', demuxer: 'matroska' }
  if (ascii(b, 0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe6) === 0xe2)) return { kind: 'audio', mime: 'audio/mpeg', ext: 'mp3', demuxer: 'mp3' }
  if (ascii(b, 0, 4) === 'OggS') return { kind: 'audio', mime: 'audio/ogg', ext: 'ogg', demuxer: 'ogg' }
  if (ascii(b, 0, 4) === 'fLaC') return { kind: 'audio', mime: 'audio/flac', ext: 'flac', demuxer: 'flac' }
  const doc = DOCS[ext]
  return doc?.magic(b) ? { kind: 'file', mime: doc.mime, ext } : null
}

/** Nom affiché : sans chemin, caractère de contrôle, sens d'écriture inversé ni extension trompeuse */
function cleanName(raw: string, ext: string) {
  const base = raw
    .normalize('NFC')
    .split(/[\\/]/)
    .pop()!
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff<>:"|?*]+/g, '')
    .replace(/\.[^.]*$/, '')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 80)
  return `${base || 'fichier'}.${ext}`
}

// ---------------------------------------------------------------- traitement

/** Deux conversions à la fois : un envoi en rafale ne prend pas tout le processeur (la lecture vidéo d'abord) */
let running = 0
const waiting: (() => void)[] = []
async function turn<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= 2) {
    if (waiting.length >= 20) throw new FileError(503, 'Trop d’envois en cours, réessaie dans un instant.')
    await new Promise<void>((r) => waiting.push(r))
  }
  running++
  try {
    return await fn()
  } finally {
    running--
    waiting.shift()?.()
  }
}

const run = (bin: string, args: string[], timeout: number) =>
  new Promise<string>((resolve, reject) => execFile(bin, args, { timeout, maxBuffer: 4 * MB, killSignal: 'SIGKILL' }, (err, out) => (err ? reject(err) : resolve(out))))

// Format imposé (jamais deviné) et fichiers locaux seulement : pas de liste de lecture ni d'adresse cachée dans un fichier
const input = (demuxer: string, file: string) => ['-protocol_whitelist', 'file', '-f', demuxer, '-i', `file:${file}`]

interface Probe {
  codec: string
  width: number
  height: number
  pixFmt: string
  hasAudio: boolean
  audioCodec: string
}

async function probe(demuxer: string, file: string): Promise<Probe> {
  const out = await run(config.ffprobe, ['-v', 'error', ...input(demuxer, file), '-show_entries', 'stream=codec_type,codec_name,width,height,pix_fmt', '-of', 'json'], 15_000)
  const streams = (JSON.parse(out) as { streams?: { codec_type?: string; codec_name?: string; width?: number; height?: number; pix_fmt?: string }[] }).streams ?? []
  const v = streams.find((s) => s.codec_type === 'video')
  const a = streams.find((s) => s.codec_type === 'audio')
  return { codec: v?.codec_name ?? '', width: v?.width ?? 0, height: v?.height ?? 0, pixFmt: v?.pix_fmt ?? '', hasAudio: !!a, audioCodec: a?.codec_name ?? '' }
}

/**
 * GIF relu bloc à bloc : seuls l'en-tête, les palettes, les images, leurs réglages et la boucle sont gardés. Commentaires,
 * extensions d'applications et tout ce qui suit la fin (archive collée derrière, script) disparaissent.
 */
export function cleanGif(b: Buffer): { data: Buffer; width: number; height: number } {
  const fail = () => new FileError(400, 'Ce GIF est abîmé.')
  const need = (at: number, n: number) => {
    if (at + n > b.length) throw fail()
  }
  need(0, 13)
  const width = b.readUInt16LE(6)
  const height = b.readUInt16LE(8)
  if (!width || !height || width > 4096 || height > 4096) throw new FileError(400, 'Ce GIF est trop grand.')
  const parts: Buffer[] = []
  let at = 13 + (b[10] & 0x80 ? 3 * 2 ** ((b[10] & 7) + 1) : 0)
  need(0, at)
  parts.push(b.subarray(0, at))
  let frames = 0
  const skipBlocks = (from: number) => {
    let p = from
    for (;;) {
      need(p, 1)
      const n = b[p]
      need(p, n + 1)
      p += n + 1
      if (n === 0) return p
    }
  }
  for (;;) {
    need(at, 1)
    const tag = b[at]
    if (tag === 0x3b) break
    if (tag === 0x21) {
      need(at, 3)
      const end = skipBlocks(at + 2)
      const label = b[at + 1]
      const loop = label === 0xff && b[at + 2] === 11 && /^(NETSCAPE2\.0|ANIMEXTS1\.0)$/.test(ascii(b, at + 3, 11))
      if (label === 0xf9 || loop) parts.push(b.subarray(at, end))
      at = end
    } else if (tag === 0x2c) {
      need(at, 11)
      const data = at + 10 + (b[at + 9] & 0x80 ? 3 * 2 ** ((b[at + 9] & 7) + 1) : 0)
      const end = skipBlocks(data + 1)
      parts.push(b.subarray(at, end))
      at = end
      if (++frames > 1500) throw new FileError(400, 'Ce GIF a trop d’images.')
    } else throw fail()
  }
  if (!frames || width * height * frames > 2_000_000_000) throw new FileError(400, 'Ce GIF est trop lourd.')
  parts.push(Buffer.from([0x3b]))
  return { data: Buffer.concat(parts), width, height }
}

interface Stored {
  kind: ChatFile['kind']
  mime: string
  ext: string
  width?: number
  height?: number
  /** Fichier à garder (chemin temporaire) */
  file: string
}

async function convert(tmp: string, s: Sniffed): Promise<Stored> {
  const out = `${tmp}.out`
  const base = ['-v', 'error', '-nostdin', '-y', '-threads', '2']
  if (s.kind === 'gif') {
    const g = cleanGif(await readFile(tmp))
    await writeFile(out, g.data)
    return { kind: 'gif', mime: s.mime, ext: 'gif', width: g.width, height: g.height, file: out }
  }
  if (s.kind === 'image') {
    const p = await probe(s.demuxer!, tmp).catch(() => null)
    if (!p?.width || !p.height) throw new FileError(400, 'Image illisible.')
    if (p.width * p.height > MAX_PIXELS) throw new FileError(400, 'Image trop grande (60 millions de points au plus).')
    const alpha = /(^|_)(rgba|bgra|argb|abgr|yuva|gbrap|ya8|ya16|pal8)/.test(p.pixFmt) || p.pixFmt.startsWith('rgba')
    // Transparence : PNG, sinon JPEG ; orientation appliquée, 2560 px au plus, aucune métadonnée
    const scale = "scale='min(2560,iw)':'min(2560,ih)':force_original_aspect_ratio=decrease"
    await run(config.ffmpeg, [...base, ...input(s.demuxer!, tmp), '-frames:v', '1', '-map_metadata', '-1', '-vf', scale, ...(alpha ? ['-c:v', 'png', '-f', 'image2pipe'] : ['-c:v', 'mjpeg', '-q:v', '3', '-pix_fmt', 'yuvj420p', '-f', 'image2pipe']), `file:${out}`], 30_000).catch(() => {
      throw new FileError(400, 'Image illisible.')
    })
    const size = await probe(alpha ? 'png_pipe' : 'jpeg_pipe', out)
    return { kind: 'image', mime: alpha ? 'image/png' : 'image/jpeg', ext: alpha ? 'png' : 'jpg', width: size.width, height: size.height, file: out }
  }
  if (s.kind === 'video') {
    const p = await probe(s.demuxer!, tmp).catch(() => null)
    if (!p?.width || !p.height) throw new FileError(400, 'Vidéo illisible.')
    const webm = s.ext === 'webm' && /^(vp8|vp9|av1)$/.test(p.codec)
    if (!webm && !/^(h264|hevc|av1|mpeg4)$/.test(p.codec)) throw new FileError(400, 'Format de vidéo non pris en charge.')
    const audio = p.hasAudio ? ['-map', '0:a:0', ...(webm ? (/^(opus|vorbis)$/.test(p.audioCodec) ? ['-c:a', 'copy'] : ['-c:a', 'libopus']) : p.audioCodec === 'aac' || p.audioCodec === 'mp3' ? ['-c:a', 'copy'] : ['-c:a', 'aac'])] : []
    await run(config.ffmpeg, [...base, ...input(s.demuxer!, tmp), '-map', '0:v:0', '-c:v', 'copy', ...audio, '-map_metadata', '-1', '-map_chapters', '-1', '-dn', '-sn', ...(webm ? ['-f', 'webm'] : ['-movflags', '+faststart', ...(p.codec === 'hevc' ? ['-tag:v', 'hvc1'] : []), '-f', 'mp4']), `file:${out}`], 90_000).catch(() => {
      throw new FileError(400, 'Vidéo illisible.')
    })
    return { kind: 'video', mime: webm ? 'video/webm' : 'video/mp4', ext: webm ? 'webm' : 'mp4', width: p.width, height: p.height, file: out }
  }
  if (s.kind === 'audio') {
    const p = await probe(s.demuxer!, tmp).catch(() => null)
    if (!p?.hasAudio) throw new FileError(400, 'Son illisible.')
    return { kind: 'audio', mime: s.mime, ext: s.ext, file: tmp }
  }
  if (TEXT.has(s.ext)) {
    const body = await readFile(tmp)
    if (body.includes(0)) throw new FileError(400, 'Ce fichier n’est pas du texte.')
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(body)
    } catch {
      throw new FileError(400, 'Ce fichier texte n’est pas en UTF-8.')
    }
  }
  return { kind: 'file', mime: s.mime, ext: s.ext, file: tmp }
}

const sha256 = async (file: string) => {
  const h = createHash('sha256')
  for await (const c of createReadStream(file)) h.update(c as Buffer)
  return h.digest('hex')
}

// ---------------------------------------------------------------- quotas

const recent = new Map<number, number[]>()
function checkQuota(profileId: number) {
  const now = Date.now()
  const list = (recent.get(profileId) ?? []).filter((t) => now - t < 10 * 60_000)
  if (list.length >= 40) throw new FileError(429, 'Doucement : trop d’envois d’un coup.')
  list.push(now)
  recent.set(profileId, list)
  const used = (db.prepare('SELECT COALESCE(SUM(size), 0) AS n FROM chat_files WHERE uploader_id = ? AND created_at > ?').get(profileId, now - 30 * 86_400_000) as { n: number }).n
  if (used > PROFILE_QUOTA) throw new FileError(413, 'Quota d’envoi atteint pour ce mois : supprime d’anciens messages avec fichiers.')
  const total = (db.prepare('SELECT COALESCE(SUM(size), 0) AS n FROM chat_files').get() as { n: number }).n
  if (total > TOTAL_QUOTA) throw new FileError(507, 'L’espace des pièces jointes est plein, préviens un admin.')
}

function insert(conv: number, profileId: number, name: string, s: Omit<Stored, 'file'>, size: number, hash: string, id: string): FileRow {
  db.prepare('INSERT INTO chat_files (id, conversation_id, message_id, uploader_id, kind, mime, name, size, width, height, sha256, created_at) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    id, conv, profileId, s.kind, s.mime, name, size, s.width ?? null, s.height ?? null, hash, Date.now(),
  )
  return fileRow(conv, id)!
}

const newId = () => randomBytes(18).toString('base64url')

/** Reçoit un fichier pour une conversation (rattaché ensuite à un message par son auteur) */
export async function receive(conv: number, profileId: number, rawName: string, body: Readable): Promise<FileRow> {
  checkQuota(profileId)
  const id = newId()
  const tmp = path.join(TMP, id)
  try {
    let size = 0
    const cap = new Transform({
      transform(chunk: Buffer, _enc, done) {
        size += chunk.length
        done(size > MAX_UPLOAD ? new FileError(413, 'Fichier trop lourd (80 Mo au plus).') : null, chunk)
      },
    })
    await pipeline(body, cap, createWriteStream(tmp, { mode: 0o600 }))
    if (!size) throw new FileError(400, 'Fichier vide.')
    const fd = await open(tmp, 'r')
    const head = Buffer.alloc(64)
    await fd.read(head, 0, 64, 0).finally(() => fd.close())
    const ext = /\.([a-z0-9]{1,5})$/i.exec(rawName)?.[1]?.toLowerCase() ?? ''
    const s = sniff(head, ext)
    if (!s) throw new FileError(415, 'Ce type de fichier n’est pas accepté (images, GIF, vidéos, sons, PDF, documents, archives et textes).')
    if (size > MAX_BY_KIND[s.kind]) throw new FileError(413, `Fichier trop lourd (${Math.round(MAX_BY_KIND[s.kind] / MB)} Mo au plus).`)
    const stored = await turn(() => convert(tmp, s))
    const final = await stat(stored.file)
    const hash = await sha256(stored.file)
    await rename(stored.file, filePath(id))
    return insert(conv, profileId, cleanName(rawName, stored.ext), stored, final.size, hash, id)
  } finally {
    await rm(tmp, { force: true })
    await rm(`${tmp}.out`, { force: true })
  }
}

/** Image déjà en mémoire (GIF choisi dans la recherche) */
export async function receiveGif(conv: number, profileId: number, name: string, data: Buffer): Promise<FileRow> {
  checkQuota(profileId)
  if (data.length > MAX_BY_KIND.gif) throw new FileError(413, 'Ce GIF est trop lourd.')
  if (sniff(data, 'gif')?.kind !== 'gif') throw new FileError(415, 'Ce n’est pas un GIF.')
  const g = cleanGif(data)
  const id = newId()
  await writeFile(filePath(id), g.data, { mode: 0o600 })
  return insert(conv, profileId, cleanName(name, 'gif'), { kind: 'gif', mime: 'image/gif', ext: 'gif', width: g.width, height: g.height }, g.data.length, createHash('sha256').update(g.data).digest('hex'), id)
}

/** Reprend un fichier déjà reçu (GIF récent, transfert) dans une autre conversation */
export async function duplicate(src: FileRow, conv: number, profileId: number): Promise<FileRow> {
  checkQuota(profileId)
  const id = newId()
  await copyFile(filePath(src.id), filePath(id))
  return insert(conv, profileId, src.name, { kind: src.kind, mime: src.mime, ext: '', width: src.width ?? undefined, height: src.height ?? undefined }, src.size, src.sha256, id)
}

/** Fichiers envoyés par ce profil dans cette conversation et encore libres */
export function claimable(conv: number, profileId: number, ids: string[]) {
  const rows = ids.map((id) => fileRow(conv, id)).filter((r): r is FileRow => !!r && r.uploader_id === profileId && r.message_id === null)
  return rows.length === ids.length ? rows : null
}

export const attach = (rows: FileRow[], messageId: number) => {
  const set = db.prepare('UPDATE chat_files SET message_id = ? WHERE id = ?')
  for (const r of rows) set.run(messageId, r.id)
}

export function removeOf(messageId: number) {
  const rows = db.prepare('SELECT id FROM chat_files WHERE message_id = ?').all(messageId) as { id: string }[]
  db.prepare('DELETE FROM chat_files WHERE message_id = ?').run(messageId)
  for (const r of rows) void rm(filePath(r.id), { force: true })
}

export async function discard(row: FileRow) {
  db.prepare('DELETE FROM chat_files WHERE id = ?').run(row.id)
  await rm(filePath(row.id), { force: true })
}

/** GIF récents d'un profil (les siens, sans doublon) */
export const recentGifs = (profileId: number) =>
  (db.prepare("SELECT * FROM chat_files WHERE uploader_id = ? AND kind = 'gif' AND message_id IS NOT NULL GROUP BY sha256 ORDER BY MAX(created_at) DESC LIMIT 30").all(profileId) as FileRow[])

// ---------------------------------------------------------------- service

export function serve(req: FastifyRequest, reply: FastifyReply, r: FileRow) {
  const file = filePath(r.id)
  if (!existsSync(file)) return reply.code(404).send({ error: 'not_found' })
  const { size } = statSync(file)
  // Seuls images, GIF, vidéos et sons s'affichent ; un document se télécharge toujours
  const inline = r.kind !== 'file' && (req.query as { dl?: string }).dl === undefined
  reply
    .header('Content-Type', r.mime)
    .header('Content-Disposition', contentDisposition(r.name, inline ? 'inline' : 'attachment'))
    .header('Content-Security-Policy', "default-src 'none'; sandbox; frame-ancestors 'none'")
    .header('Cross-Origin-Resource-Policy', 'same-origin')
    .header('Cache-Control', 'private, max-age=31536000, immutable')
    .header('Accept-Ranges', 'bytes')
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''))
  if (!m || (!m[1] && !m[2])) return reply.header('Content-Length', String(size)).send(createReadStream(file))
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]))
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1
  if (start >= size || start > end) return reply.code(416).header('Content-Range', `bytes */${size}`).send()
  return reply.code(206).header('Content-Range', `bytes ${start}-${end}/${size}`).header('Content-Length', String(end - start + 1)).send(createReadStream(file, { start, end }))
}

// ---------------------------------------------------------------- ménage

/** Envois jamais rattachés, fichiers sans ligne (conversation supprimée) */
export function sweep() {
  for (const r of db.prepare('SELECT * FROM chat_files WHERE message_id IS NULL AND created_at < ?').all(Date.now() - ORPHAN_MS) as FileRow[]) void discard(r)
  const known = new Set((db.prepare('SELECT id FROM chat_files').all() as { id: string }[]).map((r) => r.id))
  for (const f of readdirSync(DIR)) {
    if (f === 'tmp' || known.has(f)) continue
    const p = path.join(DIR, f)
    if (Date.now() - statSync(p).mtimeMs > ORPHAN_MS) rmSync(p, { force: true })
  }
}
setInterval(() => {
  try {
    sweep()
  } catch (e) {
    console.warn('[chat] ménage des pièces jointes :', (e as Error).message)
  }
}, 30 * 60_000).unref()
