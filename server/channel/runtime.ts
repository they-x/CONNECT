// Exécuté une fois par canal dans la fabrique construite par build-channel.mjs.
declare const runtime: { db: import('better-sqlite3').Database; dir: string }
export const db = runtime.db
export const config = { dataDir: runtime.dir, ffprobe: 'ffprobe', ffmpeg: 'ffmpeg' }
export const pid = (req: import('fastify').FastifyRequest) => Number(req.headers['x-profile'])
export function avatarOf(id: number) {
  const row = db.prepare('SELECT avatar_at FROM profiles WHERE id=?').get(id) as { avatar_at: number | null } | undefined
  return row?.avatar_at ? '/avatars/' + id + '.' + row.avatar_at : undefined
}
