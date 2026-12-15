// Une fabrique par canal. Les caches, événements, fichiers et compteurs restent cloisonnés.
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
await build({
  entryPoints: [fileURLToPath(new URL('channel/social/routes.ts', import.meta.url))],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  packages: 'external',
  banner: { js: 'module.exports = function createChannel(runtime) { const module = {exports:{}};' },
  footer: { js: 'return module.exports; }' },
  outfile: fileURLToPath(new URL('dist/channel.cjs', import.meta.url)),
})
