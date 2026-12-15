// Noms de fichiers des téléchargements (musique, films, épisodes, livres, pièces jointes, relais AllDebrid).
// Bug « les titres avec des caractères spéciaux ne se téléchargent pas » (2026-12-09), causes réunies ici :
// - le titre passait en clair dans l'adresse (`?name=`) : le pare-feu applicatif du CT 109 prend une apostrophe, un
//   `;`, `&&`, `$(`, `<…>` pour une injection et répond 403 avant DISTRACT → le nom voyage maintenant en base64url
//   (`?n=`, lettres, chiffres, `-` et `_` seulement), lu par `nameParam` ;
// - le nom coupé à 180 unités UTF-16 pouvait tomber au milieu d'un emoji : `encodeURIComponent` lève alors
//   « URI malformed » (500 / 502) → coupe par caractères entiers, et surrogats isolés retirés ;
// - 180 caractères accentués, japonais… dépassent les 255 octets permis par ext4 / APFS (ENAMETOOLONG) → limite en
//   octets UTF-8, extension gardée ;
// - `filename*` seul, avec `'()*!` laissés en clair (RFC 5987 les interdit) → `filename="<repli ASCII>"` en plus et
//   encodage strict ;
// - noms réservés de Windows (CON, NUL, COM1…), points et espaces en fin de nom, caractères de contrôle et de sens
//   d'écriture (U+202E retourne l'extension affichée).
import path from 'node:path'

/** Octets UTF-8 au plus pour un nom de fichier (255 permis par ext4 / APFS / NTFS, marge pour « .part », « (2) ») */
export const MAX_NAME_BYTES = 200

// eslint-disable-next-line no-control-regex -- caractères de contrôle interdits dans un nom de fichier
const FORBIDDEN = /[\\/:*?"<>|\x00-\x1f\x7f]+/g
/** Contrôles de sens d'écriture et caractères invisibles (un U+202E affiche « fdp.exe » comme « exe.pdf ») */
const INVISIBLE = /[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g
const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/i
/** Extension reconnue comme telle (« Mr. Robot » n'en a pas, « film.mkv » oui) */
const EXT = /\.[a-z0-9]{1,5}$/i

const bytes = (s: string) => Buffer.byteLength(s, 'utf8')

/** Coupe à `max` octets UTF-8 sans casser un caractère */
function cutBytes(s: string, max: number) {
  if (bytes(s) <= max) return s
  let out = ''
  for (const ch of s) {
    if (bytes(out + ch) > max) break
    out += ch
  }
  return out
}

/**
 * Nom de fichier sûr sur Windows, Linux, macOS et Android : caractères interdits remplacés par une espace, espaces
 * resserrées, points et espaces retirés aux extrémités, noms réservés de Windows évités, longueur limitée en octets
 * (extension gardée). `ext` : extension à poser (« .mp4 »), sinon celle du nom s'il en a une.
 */
export function safeFileName(name: unknown, opts: { ext?: string; fallback?: string; maxBytes?: number } = {}): string {
  const fallback = opts.fallback ?? 'fichier'
  const clean = (s: string) =>
    s
      .normalize('NFC')
      .replace(LONE_SURROGATE, '')
      .replace(INVISIBLE, '')
      .replace(FORBIDDEN, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  let base = clean(typeof name === 'string' ? name : '')
  let ext = opts.ext != null ? clean(opts.ext).toLowerCase().replace(/^\.*/, '.') : ''
  if (ext === '.') ext = ''
  if (opts.ext == null) {
    const m = EXT.exec(base)
    if (m && m.index > 0) {
      ext = m[0]
      base = base.slice(0, m.index)
    }
  } else if (ext && base.toLowerCase().endsWith(ext.toLowerCase())) base = base.slice(0, -ext.length)
  const trim = (s: string) => s.replace(/^[\s.]+|[\s.]+$/g, '')
  base = trim(cutBytes(trim(base), (opts.maxBytes ?? MAX_NAME_BYTES) - bytes(ext)))
  if (!base) base = fallback
  if (RESERVED.test(base.split('.')[0])) base = `${base}_`
  return base + ext
}

/** Pourcentage-encodage RFC 5987 (attr-char seulement : `'`, `(`, `)`, `*`, `!` encodés aussi) */
export function encodeRfc5987(s: string) {
  return encodeURIComponent(s.replace(LONE_SURROGATE, '')).replace(/['()*!]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
}

/** Repli ASCII d'un nom (accents retirés, le reste remplacé par « _ ») pour les clients qui ignorent `filename*` */
export function asciiFileName(s: string) {
  const out = s
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7e]|["\\%]/g, '_')
    .replace(/_+/g, '_')
    .trim()
  // Nom sans aucune lettre latine (japonais, cyrillique…) : « fichier.ext », le vrai nom part dans `filename*`
  const ext = EXT.exec(out)?.[0] ?? ''
  const base = out.slice(0, out.length - ext.length)
  return (/[a-z0-9]/i.test(base) ? base : 'fichier') + ext
}

/**
 * En-tête Content-Disposition valable quel que soit le nom : ASCII seulement (Node refuse un en-tête non ASCII avec
 * ERR_INVALID_CHAR), `filename` de repli puis `filename*` UTF-8 (RFC 6266).
 */
export function contentDisposition(name: string, type: 'attachment' | 'inline' = 'attachment') {
  const full = safeFileName(name)
  return `${type}; filename="${asciiFileName(full)}"; filename*=UTF-8''${encodeRfc5987(full)}`
}

/** Nom de fichier d'un en-tête Content-Disposition reçu d'un tiers (`filename*` d'abord), sans dossier ; '' sinon */
export function parseContentDisposition(header: string | null | undefined): string {
  const h = header ?? ''
  let name = ''
  const ext = /(?:^|;)\s*filename\*\s*=\s*"?([^;"]*)"?/i.exec(h)?.[1]?.trim()
  if (ext) {
    const m = /^([\w!#$%&+^`{}~-]*)'[^']*'(.*)$/.exec(ext)
    const charset = (m?.[1] ?? 'utf-8').toLowerCase()
    const value = m ? m[2] : ext
    try {
      name = charset === 'utf-8' || charset === 'utf8' ? decodeURIComponent(value) : unescapeBytes(value)
    } catch {
      name = value
    }
  }
  if (!name) {
    const plain = /(?:^|;)\s*filename\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;]*))/i.exec(h)
    name = (plain?.[1]?.replace(/\\(.)/g, '$1') ?? plain?.[2] ?? '').trim()
    // Nom encodé en %XX dans `filename` (certains serveurs) : décodé s'il est valable
    if (/%[0-9a-f]{2}/i.test(name)) {
      try {
        name = decodeURIComponent(name)
      } catch {
        /* gardé tel quel */
      }
    }
    // En-tête en UTF-8 lu octet par octet (latin1) par fetch : « MisÃ©rables » → « Misérables »
    if ([...name].every((c) => c.charCodeAt(0) <= 0xff)) {
      const utf8 = Buffer.from(name, 'latin1').toString('utf8')
      if (!utf8.includes('\ufffd')) name = utf8
    }
  }
  return path.basename(name.replace(/\\/g, '/')).trim()
}

/** « %E9 » → octet 0xE9, lu en latin1 (charset ISO-8859-1 de `filename*`) */
function unescapeBytes(s: string) {
  return s.replace(/%([0-9a-f]{2})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
}

/** Nom en base64url (`?n=`) pour l'adresse d'un téléchargement : invisible pour le pare-feu applicatif */
export function encodeNameParam(name: string) {
  return Buffer.from(name.replace(LONE_SURROGATE, ''), 'utf8').toString('base64url')
}

/**
 * Nom demandé par un client : `n` (base64url, 0.40.2 et après) sinon `name` (apps installées avant), sinon undefined.
 */
export function nameParam(q: { n?: unknown; name?: unknown } | undefined): string | undefined {
  if (typeof q?.n === 'string' && q.n && q.n.length <= 2000 && /^[\w-]+=*$/.test(q.n)) {
    const s = Buffer.from(q.n, 'base64url').toString('utf8')
    if (s && !s.includes('\ufffd')) return s
  }
  return typeof q?.name === 'string' && q.name ? q.name.slice(0, 1000) : undefined
}

/** Nom d'un en-tête `X-File-Name` (encodé par le client) ; un nom non encodé ou mal encodé est gardé tel quel */
export function headerFileName(v: unknown): string {
  const s = String(Array.isArray(v) ? v[0] : (v ?? ''))
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}
