import websocket from '@fastify/websocket'
// CONNECT. : identité, connexion unique (SSO) et fournisseur OpenID Connect des apps inferi.fr.
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { setDefaultResultOrder } from 'node:dns'
import fastifyStatic from '@fastify/static'
import Fastify from 'fastify'
import { runCli } from './cli'

setDefaultResultOrder('ipv4first')
if (await runCli()) process.exit(0)

const { config } = await import('./config')
const { auth, appOrigins, initAuth } = await import('./auth')
const { apiRoutes, headersOf } = await import('./api')
const { serviceRoutes } = await import('./service')
const { startEvents } = await import('./events')
const { startAccessSweeps } = await import('./effects')
const { CLOUDFLARE_RANGES } = await import('./clientIp')

await initAuth()
startEvents()
startAccessSweeps()

/** Jetons et liens à usage unique masqués dans les journaux */
const maskUrl = (url: string) => url.replace(/(\/reset-password\/)[^/?]+|([?&](?:token|code|invite|user_code|state)=)[^&]+/g, (_m, p, q) => `${p ?? q}…`)

const app = Fastify({
  logger: {
    level: process.env.LOG_LEVEL ?? 'info',
    serializers: { req: (req) => ({ method: req.method, url: maskUrl(req.url), remoteAddress: req.ip }) },
  },
  // X-Forwarded-For cru seulement venant des proxys déclarés (Cloudflare seulement derrière l'un d'eux)
  trustProxy: ['127.0.0.1', '::1', ...config.trustProxy, ...(config.trustProxy.length ? CLOUDFLARE_RANGES : [])],
})

app.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: 1024 }, (_req, body, done) => {
  if (body.length === 0) return done(null, undefined)
  done(Object.assign(new Error('Unsupported Media Type'), { statusCode: 415 }))
})

// En-têtes de sécurité : pas de cadre (vol de clics sur la connexion), CSP stricte pour l'interface
app.addHook('onSend', async (req, reply) => {
  reply.header('X-Content-Type-Options', 'nosniff')
  reply.header('Referrer-Policy', 'strict-origin-when-cross-origin')
  reply.header('X-Frame-Options', 'DENY')
  reply.header('Cross-Origin-Opener-Policy', 'same-origin')
  reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), publickey-credentials-get=(self), publickey-credentials-create=(self)')
  if (!req.url.startsWith('/api/'))
    reply.header(
      'Content-Security-Policy',
      [
        "default-src 'self'",
        "script-src 'self' https://hcaptcha.com https://*.hcaptcha.com",
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://hcaptcha.com https://*.hcaptcha.com",
        "font-src 'self' https://fonts.gstatic.com",
        "img-src 'self' data: https:",
        "connect-src 'self' https://hcaptcha.com https://*.hcaptcha.com",
        'frame-src https://hcaptcha.com https://*.hcaptcha.com',
        "frame-ancestors 'none'",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self' https:",
      ].join('; '),
    )
  else reply.header('Content-Security-Policy', "frame-ancestors 'none'; object-src 'none'; base-uri 'self'")
  if (config.secureCookies) reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
  if (req.url.startsWith('/api/') && !reply.hasHeader('cache-control')) reply.header('Cache-Control', 'no-store')
})

// CSRF : une écriture sur l'API de CONNECT. doit venir de CONNECT. même (Better Auth vérifie /api/auth lui-même)
app.addHook('onRequest', async (req, reply) => {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return
  if (!req.url.startsWith('/api/') || req.url.startsWith('/api/auth/')) return
  const site = req.headers['sec-fetch-site']
  const origin = req.headers.origin
  if ((site && site !== 'same-origin' && site !== 'none') || (origin && !appOrigins.has(origin))) return reply.code(403).send({ error: 'bad_origin' })
})

// ---- Better Auth : /api/auth/* (corps transmis tel quel : JSON, formulaires OAuth…)
async function toAuth(req: import('fastify').FastifyRequest, reply: import('fastify').FastifyReply, url: string) {
  const body = req.method === 'GET' || req.method === 'HEAD' || req.method === 'DELETE' ? undefined : (req.body as Buffer | undefined)
  const res = await auth.handler(new Request(new URL(url, config.publicUrl), { method: req.method, headers: headersOf(req), body }))
  reply.code(res.status)
  res.headers.forEach((v, k) => k !== 'set-cookie' && reply.header(k, v))
  const cookies = res.headers.getSetCookie()
  if (cookies.length) reply.header('set-cookie', cookies)
  return reply.send(res.body ? Buffer.from(await res.arrayBuffer()) : null)
}

await app.register(
  async (a) => {
    a.removeAllContentTypeParsers()
    a.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: 64 * 1024 }, (_req, body, done) => done(null, body))
    a.route({ method: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], url: '/*', handler: (req, reply) => toAuth(req, reply, req.url) })
  },
  { prefix: '/api/auth' },
)

// Découverte à la racine : l'émetteur est <CONNECT_URL>/api/auth, mais certains clients cherchent aussi ici (RFC 8414)
for (const doc of ['openid-configuration', 'oauth-authorization-server']) {
  app.get(`/.well-known/${doc}`, (req, reply) => toAuth(req, reply, `/api/auth/.well-known/${doc}`))
  app.get(`/.well-known/${doc}/api/auth`, (req, reply) => toAuth(req, reply, `/api/auth/.well-known/${doc}`))
}

// Appels serveur à serveur des apps maison (jeton SERVICE_TOKEN), avant l'API du site (pas de session ni de cookie)
await app.register(websocket, {options:{maxPayload:65536}})
await app.register(serviceRoutes, { prefix: '/api/service' })
await app.register(apiRoutes, { prefix: '/api' })

// App Links Android : un QR code de connexion (/link) scanné avec l'appareil photo s'ouvre dans l'app qui sait le valider
app.get('/.well-known/assetlinks.json', async (_req, reply) =>
  reply.header('Cache-Control', 'public, max-age=3600').send(
    config.androidPackages.length && config.androidCertSha256.length
      ? config.androidPackages.map((pkg) => ({
          relation: ['delegate_permission/common.handle_all_urls'],
          target: { namespace: 'android_app', package_name: pkg, sha256_cert_fingerprints: config.androidCertSha256 },
        }))
      : [],
  ),
)

app.setErrorHandler((err, req, reply) => {
  const { statusCode } = err as { statusCode?: number }
  if ((err as { validation?: unknown }).validation) return reply.code(400).send({ error: 'bad_request', message: (err as Error).message })
  if (statusCode && statusCode < 500) return reply.code(statusCode).send({ error: 'bad_request', message: (err as Error).message })
  req.log.error(err)
  return reply.code(500).send({ error: 'internal', message: 'Erreur interne.' })
})

// ---------------------------------------------------------------- interface (SPA)

const here = path.dirname(fileURLToPath(import.meta.url))
const staticDir = process.env.STATIC_DIR ?? [path.resolve(here, '../../web/dist'), path.resolve(here, '../web')].find((d) => existsSync(path.join(d, 'index.html')))
if (staticDir && existsSync(path.join(staticDir, 'index.html'))) {
  await app.register(fastifyStatic, {
    root: staticDir,
    wildcard: false,
    setHeaders: (reply, filePath) => {
      reply.header('Cache-Control', filePath.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache')
    },
  })
  app.get('/*', async (req, reply) => {
    let p: string
    try {
      p = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '')
    } catch {
      return reply.code(400).send('Adresse invalide')
    }
    if (p === 'api' || p.startsWith('api/')) return reply.code(404).send({ error: 'not_found' })
    if (p && !p.includes('..') && !p.endsWith('/') && existsSync(path.join(staticDir, p))) return reply.sendFile(p)
    reply.header('Cache-Control', 'no-cache')
    return reply.sendFile('index.html')
  })
} else app.log.warn('interface absente (web/dist) : seule l’API est servie')

await app.listen({ host: config.host, port: config.port })
app.log.info(`CONNECT. prêt sur ${config.publicUrl} (émetteur ${config.publicUrl}/api/auth)`)
