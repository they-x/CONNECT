// Requêtes vers des adresses venues de l'extérieur (flux IPTV tiers) : jamais vers le réseau local.
// Le contrôle porte sur l'IP réellement contactée (après résolution DNS, à chaque connexion et à chaque
// redirection) : un nom qui pointe vers 192.168.x.x ou un DNS qui change entre deux requêtes est refusé.
import { lookup, type LookupAddress } from 'node:dns'
import { BlockList, isIP } from 'node:net'
import { Agent, fetch as undiciFetch, type RequestInit, type Response } from 'undici'

const blocked = new BlockList()
for (const [net, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // CGNAT, dont le maillage NetBird
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 3], // multicast et réservé
] as const)
  blocked.addSubnet(net, bits, 'ipv4')
for (const [net, bits] of [
  ['::', 127], // :: et ::1
  ['64:ff9b::', 96], // NAT64
  ['fc00::', 7], // adresses locales uniques
  ['fe80::', 10],
  ['ff00::', 8],
] as const)
  blocked.addSubnet(net, bits, 'ipv6')

export const isPrivateIp = (ip: string): boolean => {
  const family = isIP(ip)
  if (family === 0) return true
  if (family === 4) return blocked.check(ip, 'ipv4')
  // IPv4 mappée (::ffff:a.b.c.d ou ::ffff:7f00:1) : on vérifie l'IPv4 qu'elle porte. Pas de règle ::ffff:0:0/96 :
  // dans BlockList elle couvrirait toutes les adresses IPv4.
  const mapped = /^::ffff:(?:0:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(ip)
  if (mapped) {
    const [hi, lo] = [parseInt(mapped[1], 16), parseInt(mapped[2], 16)]
    return isPrivateIp(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`)
  }
  const dotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)
  if (dotted) return isPrivateIp(dotted[1])
  return blocked.check(ip, 'ipv6')
}

/** Adresse http(s) dont l'hôte écrit n'est ni local ni une IP privée (la résolution est vérifiée à la connexion) */
export function isPublicUrl(raw: string) {
  try {
    const { protocol, hostname, username, password } = new URL(raw)
    if (protocol !== 'http:' && protocol !== 'https:') return false
    if (username || password) return false
    const host = hostname.replace(/^\[|\]$/g, '').toLowerCase()
    if (isIP(host)) return !isPrivateIp(host)
    if (host === 'localhost' || !host.includes('.')) return false
    return !/\.(local|localhost|internal|lan|home\.arpa|test)$/.test(host)
  } catch {
    return false
  }
}

/**
 * Résolution de secours par DNS-over-HTTPS (Cloudflare, puis Quad9 ; appelés par leur IP, sans DNS) quand le DNS du
 * système refuse un nom : le FAI bloque certains domaines de sources (NTV, FSTV du Direct : REFUSED par le DNS de la
 * box, relayé par le Pi-hole). Réponses gardées selon leur TTL (5 min au moins, 1 h au plus).
 */
const DOH = ['https://1.1.1.1/dns-query', 'https://9.9.9.9:5053/dns-query']
const dohCache = new Map<string, { list: LookupAddress[]; until: number }>()
const DNS_REFUSALS = new Set(['ENOTFOUND', 'EREFUSED', 'ESERVFAIL', 'ENODATA', 'EAI_AGAIN'])

async function dohQuery(name: string, type: 'A' | 'AAAA'): Promise<{ list: LookupAddress[]; ttl: number }> {
  let last: unknown
  for (const base of DOH) {
    try {
      const res = await undiciFetch(`${base}?name=${encodeURIComponent(name)}&type=${type}`, {
        headers: { Accept: 'application/dns-json' },
        signal: AbortSignal.timeout(4000),
      })
      if (!res.ok) throw new Error(`DoH ${res.status}`)
      const j = (await res.json()) as { Status: number; Answer?: { type: number; data: string; TTL: number }[] }
      const want = type === 'A' ? 1 : 28
      const answers = (j.Answer ?? []).filter((a) => a.type === want && isIP(a.data))
      return { list: answers.map((a) => ({ address: a.data, family: type === 'A' ? 4 : 6 })), ttl: Math.min(...answers.map((a) => a.TTL), 3600) }
    } catch (e) {
      last = e
    }
  }
  throw last
}

export async function dohLookup(hostname: string): Promise<LookupAddress[]> {
  const host = hostname.toLowerCase()
  const hit = dohCache.get(host)
  if (hit && hit.until > Date.now()) return hit.list
  let r = await dohQuery(host, 'A')
  if (!r.list.length) r = await dohQuery(host, 'AAAA')
  if (!r.list.length) throw Object.assign(new Error(`Nom introuvable : ${host}`), { code: 'ENOTFOUND' })
  dohCache.set(host, { list: r.list, until: Date.now() + Math.max(300, r.ttl) * 1000 })
  if (dohCache.size > 500) dohCache.delete(dohCache.keys().next().value!)
  return r.list
}

/** Résolution du système, puis DNS-over-HTTPS si le nom est refusé ou introuvable */
function resolveHost(hostname: string, options: object, done: (err: NodeJS.ErrnoException | null, list: LookupAddress[]) => void) {
  lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (!err) return done(null, addresses as LookupAddress[])
    if (!DNS_REFUSALS.has(err.code ?? '') || isIP(hostname)) return done(err, [])
    dohLookup(hostname).then((list) => done(null, list), () => done(err, []))
  })
}

const publicOnly = new Agent({
  connect: {
    lookup(hostname, options, callback) {
      resolveHost(hostname, options, (err, list) => {
        if (err) return callback(err, '', 0)
        const bad = list.find((a) => isPrivateIp(a.address))
        if (bad || !list.length) return callback(Object.assign(new Error(`Adresse privée refusée : ${hostname}`), { code: 'EPRIVATE' }), '', 0)
        if ((options as { all?: boolean }).all) return (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, list)
        callback(null, list[0].address, list[0].family)
      })
    },
  },
})

export class BlockedUrlError extends Error {}

/**
 * fetch limité à Internet : chaque redirection est revérifiée, et la connexion refuse les IP privées.
 * Renvoie aussi l'adresse finale (base des chemins relatifs d'une playlist redirigée).
 */
export async function publicFetch(
  url: string,
  init: Omit<RequestInit, 'redirect' | 'dispatcher'> = {},
  maxRedirects = 5,
  /** Rendre la première redirection telle quelle (en-tête Location) au lieu de la suivre */
  stopAtRedirect = false,
): Promise<{ res: Response; url: string }> {
  let current = url
  for (let hop = 0; ; hop++) {
    if (!isPublicUrl(current)) throw new BlockedUrlError(`Adresse refusée : ${current}`)
    const res = await undiciFetch(current, { ...init, redirect: 'manual', dispatcher: publicOnly })
    const location = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null
    if (!location || stopAtRedirect) return { res, url: current }
    await res.body?.cancel().catch(() => undefined)
    if (hop >= maxRedirects) throw new BlockedUrlError('Trop de redirections')
    current = new URL(location, current).toString()
  }
}
