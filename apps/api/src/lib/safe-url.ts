/**
 * Validation des URL fournies par les utilisateurs (ex. preuve de livraison).
 *
 * Règle : uniquement **HTTPS** vers un **nom de domaine public**. Les schémas
 * exécutables (`javascript:`, `data:`, `file:`), les hôtes littéraux (IP) et les
 * noms réservés (« localhost », « *.local », « *.internal »…) sont refusés.
 * Cela empêche :
 *   - une URL dangereuse d'être stockée puis rendue dans l'interface
 *     (`javascript:` → XSS au clic) ;
 *   - une future récupération serveur de l'image (aperçu, miniature) de viser
 *     le réseau interne ou le service de métadonnées cloud (SSRF :
 *     169.254.169.254, 127.0.0.1, 10.0.0.0/8, 192.168.0.0/16…).
 *
 * Aucune requête réseau n'est faite ici : la fonction ne juge que la forme.
 */

export const PROOF_URL_MAX_LENGTH = 500;

/** Suffixes de domaines réservés à un usage local/interne (RFC 6761 / 6762). */
const BLOCKED_SUFFIXES = ['.local', '.localhost', '.internal', '.intranet', '.lan', '.home', '.corp', '.localdomain'];

/** Hôtes exacts interdits (loopback, métadonnées, alias classiques). */
const BLOCKED_HOSTS = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata',
  'metadata.google.internal',
]);

/** Un hôte littéral IPv4/IPv6 (y compris formes abrégées) est refusé. */
function isIpLiteral(host: string): boolean {
  if (host.startsWith('[') && host.endsWith(']')) return true; // IPv6 entre crochets
  if (host.includes(':')) return true; // IPv6 sans crochets
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return true; // IPv4
  return false;
}

/**
 * Renvoie `true` si l'URL est une preuve acceptable (HTTPS, domaine public).
 * Ne lève jamais : les appelants décident du message d'erreur.
 */
export function isSafeProofUrl(value: string): boolean {
  if (typeof value !== 'string') return false;
  // Caractères de contrôle refusés dans la valeur d'origine (avant trim) :
  // évite les injections d'en-tête (\r\n) et les URL coupées silencieusement.
  if (/[\u0000-\u001f\u007f]/.test(value)) return false;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > PROOF_URL_MAX_LENGTH) return false;

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return false;
  }

  if (url.protocol !== 'https:') return false;
  // Pas d'identifiants dans l'URL (https://user:pass@hôte/…).
  if (url.username || url.password) return false;

  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!host) return false;
  if (BLOCKED_HOSTS.has(host)) return false;
  if (isIpLiteral(host)) return false;
  if (BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix))) return false;
  // Un nom public contient au moins un point (ex. cdn.gawjaay.sn).
  if (!host.includes('.')) return false;
  return true;
}

/** Message d'erreur unique, réutilisé par l'API et les tests. */
export const PROOF_URL_ERROR_MESSAGE = 'Lien de preuve invalide : adresse HTTPS publique requise.';
