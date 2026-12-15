// Recherche de GIF (GIPHY, facultative : GIPHY_API_KEY). Le serveur interroge GIPHY et relaie les aperçus : aucune
// adresse IP ni habitude des membres ne part chez GIPHY, et rien d'extérieur n'est chargé par les clients.
import { TtlCache } from '../core/cache'
import { publicFetch } from '../core/net'

const KEY = process.env.GIPHY_API_KEY ?? ''
export const gifsEnabled = () => !!KEY

export interface Gif {
  id: string
  title: string
  width: number
  height: number
}

interface GiphyImage {
  url?: string
  width?: string
  height?: string
  size?: string
}
interface GiphyItem {
  id: string
  title?: string
  images?: Record<string, GiphyImage | undefined>
}

const lists = new TtlCache<Gif[]>(10 * 60_000, 300)
/** Adresses connues d'un GIF déjà listé (aperçu, envoi) : un client ne choisit jamais l'adresse à charger */
const known = new Map<string, { preview: string; full: string; title: string }>()

const hostOk = (u: string | undefined) => {
  try {
    return !!u && /^media\d*\.giphy\.com$/.test(new URL(u).hostname) && u.startsWith('https://')
  } catch {
    return false
  }
}

export function searchGifs(q: string): Promise<Gif[]> {
  const query = q.trim().slice(0, 50)
  return lists.get(query.toLowerCase(), async () => {
    const url = new URL(`https://api.giphy.com/v1/gifs/${query ? 'search' : 'trending'}`)
    url.searchParams.set('api_key', KEY)
    url.searchParams.set('limit', '30')
    url.searchParams.set('rating', 'pg-13')
    url.searchParams.set('lang', 'fr')
    if (query) url.searchParams.set('q', query)
    const { res } = await publicFetch(url.toString(), { signal: AbortSignal.timeout(6000) })
    if (!res.ok) throw new Error(`GIPHY : HTTP ${res.status}`)
    const j = (await res.json()) as { data?: GiphyItem[] }
    const out: Gif[] = []
    for (const it of j.data ?? []) {
      const p = it.images?.fixed_width ?? it.images?.fixed_width_downsampled
      const full = it.images?.downsized_medium ?? it.images?.downsized ?? p
      if (!/^[\w-]{1,40}$/.test(it.id) || !hostOk(p?.url) || !hostOk(full?.url)) continue
      known.set(it.id, { preview: p!.url!, full: full!.url!, title: (it.title ?? '').slice(0, 80) })
      out.push({ id: it.id, title: (it.title ?? '').slice(0, 80), width: Number(p!.width) || 200, height: Number(p!.height) || 200 })
    }
    while (known.size > 3000) known.delete(known.keys().next().value!)
    return out
  })
}

async function load(url: string, max: number) {
  const { res } = await publicFetch(url, { signal: AbortSignal.timeout(12_000) })
  if (!res.ok || !res.body) throw new Error(`GIPHY : HTTP ${res.status}`)
  const parts: Buffer[] = []
  let size = 0
  for await (const c of res.body as unknown as AsyncIterable<Uint8Array>) {
    size += c.length
    if (size > max) throw new Error('GIF trop lourd')
    parts.push(Buffer.from(c))
  }
  return Buffer.concat(parts)
}

const previews = new TtlCache<Buffer>(30 * 60_000, 120)
export function gifPreview(id: string) {
  const k = known.get(id)
  return k ? previews.get(id, () => load(k.preview, 4 << 20)) : null
}

export async function gifData(id: string) {
  const k = known.get(id)
  return k ? { data: await load(k.full, 15 << 20), title: k.title || 'gif' } : null
}
