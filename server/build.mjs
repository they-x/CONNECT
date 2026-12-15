import './build-channel.mjs'
// Serveur de CONNECT. en un seul fichier (dépendances gardées dans node_modules) + informations de version
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const here = new URL('.', import.meta.url)
const { version } = JSON.parse(await readFile(new URL('../package.json', here), 'utf8'))
// Révision : BUILD_REVISION (build Docker, sans .git), sinon git
let revision = process.env.BUILD_REVISION || 'local'
if (!process.env.BUILD_REVISION) {
  try {
    revision = execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], { encoding: 'utf8' }).trim()
  } catch {}
}
await build({
  entryPoints: [fileURLToPath(new URL('src/index.ts', here))],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  packages: 'external',
  outfile: fileURLToPath(new URL('dist/index.js', here)),
  logLevel: 'warning',
})
await mkdir(new URL('dist', here), { recursive: true })
await writeFile(new URL('dist/build.json', here), JSON.stringify({ version, revision, builtAt: new Date().toISOString() }) + '\n')
