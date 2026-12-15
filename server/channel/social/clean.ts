// Nettoyage des données qu'un client fait voir aux autres (statut, titre partagé, média d'une watch party) : liens
// internes seulement, images des hébergeurs connus seulement, identifiants sans caractère spécial.


/**
 * Lien interne au site : un seul « / » au début. « //hote/… » serait une adresse externe (lien de hameçonnage dans
 * un statut ou un message), « /\hote » aussi pour certains navigateurs.
 */
export function safeHref(v: string | undefined) {
  return v && /^\/(?![/\\])[\w\-/?=&%.]*$/.test(v) ? v : undefined
}

/** Identifiant d'un titre, d'une chaîne, d'un morceau… (repris dans des chemins par les clients) */
export function safeId(v: string | undefined) {
  return v && /^[\w.:@~-]{1,80}$/.test(v) ? v : undefined
}

// Hébergeurs d'images des catalogues (TMDB, YouTube Music) uniquement
const IMAGE_HOSTS = [/^image\.tmdb\.org$/, /(^|\.)googleusercontent\.com$/, /(^|\.)ggpht\.com$/, /^i\d?\.ytimg\.com$/, /^images\.igdb\.com$/]
/**
 * Image montrée aux autres : https et hébergeur connu. Une adresse quelconque servirait de « pixel espion » (l'IP et
 * l'heure de lecture de chaque ami envoyées au serveur choisi par l'auteur).
 */
export function safeImage(v: string | undefined) {
  if (!v) return undefined
  // Couverture de la bibliothèque de livres : servie par DISTRACT lui-même
  if (/^\/api\/books\/[\w-]{1,40}\/cover$/.test(v)) return v
  let u: URL
  try {
    u = new URL(v)
  } catch {
    return undefined
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return undefined
  return IMAGE_HOSTS.some((re) => re.test(u.hostname)) ? v : undefined
}
