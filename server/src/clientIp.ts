// Adresse réelle d'un client derrière Cloudflare et le reverse proxy. Sans elle, les limites de débit (connexion,
// renouvellement des jetons des apps) s'appliquent à l'adresse d'un serveur de Cloudflare, partagée par tout le monde :
// quelques appareils suffisent à bloquer les autres.
import { BlockList, isIP } from 'node:net'

/** Plages publiées par Cloudflare (https://www.cloudflare.com/ips/) */
export const CLOUDFLARE_RANGES = [
  '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18', '108.162.192.0/18',
  '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13',
  '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
  '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32', '2a06:98c0::/29', '2c0f:f248::/32',
]

const list = new BlockList()
for (const range of CLOUDFLARE_RANGES) {
  const [net, bits] = range.split('/')
  list.addSubnet(net, Number(bits), net.includes(':') ? 'ipv6' : 'ipv4')
}

export function isCloudflare(ip: string) {
  const v = isIP(ip)
  return v !== 0 && list.check(ip, v === 6 ? 'ipv6' : 'ipv4')
}

/**
 * [ip] : adresse vue par Fastify (proxys déclarés déjà retirés). Si c'est encore un serveur de Cloudflare (le proxy
 * n'a pas relayé toute la chaîne), l'en-tête CF-Connecting-IP, que Cloudflare réécrit toujours, donne le client.
 */
export function clientIp(ip: string, cfConnectingIp: unknown) {
  return typeof cfConnectingIp === 'string' && isIP(cfConnectingIp) !== 0 && isCloudflare(ip) ? cfConnectingIp : ip
}
