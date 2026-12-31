import { clearSession, getAccessToken, getOrganizationId, setAccessToken } from './session';

/**
 * URL de base de l'API — résolue à l'EXÉCUTION, dans cet ordre :
 *
 *  1. `window.__GAWJAAY_CONFIG__.apiUrl` (fichier `config.js` servi par GitHub Pages) :
 *     permet de pointer le site vers un backend SANS reconstruire ni toucher aux workflows.
 *  2. `VITE_API_URL` : injecté au build par GitHub Actions (CI) ou docker-compose.
 *  3. Développement local : même hôte que le frontend, port API 4000.
 *
 * En production, si aucune des deux premières sources n'est définie, l'application
 * refuse de démarrer silencieusement : elle affiche un message explicite au lieu
 * d'envoyer l'utilisateur vers un serveur qui n'existe pas. Aucune URL de
 * production n'est codée en dur.
 */
const DEV_FALLBACK = `${window.location.protocol}//${window.location.hostname}:4000/api/v1`;

export const API_BASE: string = (() => {
  const runtime = window.__GAWJAAY_CONFIG__?.apiUrl?.trim();
  if (runtime) return runtime;

  const buildTime = (import.meta.env.VITE_API_URL as string | undefined)?.trim();
  if (buildTime) return buildTime;

  if (import.meta.env.DEV) return DEV_FALLBACK;
  return '';
})();

export const API_CONFIG_ERROR =
  'Le service GawJaay n’est pas encore connecté à cette adresse. ' +
  'Renseignez l’URL de l’API dans le fichier config.js (ou la variable VITE_API_URL).';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

interface RequestOptions {
  method?: string;
  body?: unknown;
  /** Route publique : ne pas envoyer d'en-tête d'authentification. */
  publicRoute?: boolean;
  /** Réponse binaire (ex. export CSV) : ne pas tenter de la décoder en JSON. */
  blob?: boolean;
  signal?: AbortSignal;
}

interface RefreshResponse {
  accessToken?: string;
}

let refreshInFlight: Promise<string | null> | null = null;

/**
 * Renouvelle une session à partir du cookie HttpOnly gj_refresh.
 * Les appels simultanés partagent la même rotation pour éviter de consommer
 * plusieurs fois le même refresh token.
 */
async function refreshAccessToken(): Promise<string | null> {
  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      try {
        const response = await fetch(`${API_BASE}/auth/refresh`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: '{}',
        });
        if (!response.ok) {
          clearSession();
          window.dispatchEvent(new Event('gawjaay:session-expired'));
          return null;
        }
        const data = (await response.json()) as RefreshResponse;
        if (!data.accessToken) {
          clearSession();
          window.dispatchEvent(new Event('gawjaay:session-expired'));
          return null;
        }
        setAccessToken(data.accessToken);
        return data.accessToken;
      } catch {
        // Une panne réseau ne doit pas créer une boucle de renouvellement.
        return null;
      }
    })().finally(() => {
      refreshInFlight = null;
    });
  }
  return refreshInFlight;
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  if (!API_BASE) {
    throw new ApiError(0, 'CONFIG_ERROR', API_CONFIG_ERROR);
  }

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (!options.publicRoute) {
    const token = getAccessToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    const orgId = getOrganizationId();
    if (orgId) headers['x-organization-id'] = orgId;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 15000);
  const externalSignal = options.signal;
  const abortFromExternal = () => controller.abort();
  if (externalSignal?.aborted) controller.abort();
  else externalSignal?.addEventListener('abort', abortFromExternal, { once: true });

  try {
    const init: RequestInit = {
      method: options.method ?? 'GET',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: controller.signal,
      // Nécessaire pour recevoir et renvoyer le cookie HttpOnly de renouvellement
      // entre le frontend Render et l'API Render (origines distinctes, même site).
      credentials: 'include',
    };

    let res: Response;
    try {
      res = await fetch(`${API_BASE}${path}`, init);
      const isPublicAuthRoute = ['/auth/login', '/auth/register', '/auth/refresh', '/auth/logout', '/auth/forgot-password', '/auth/reset-password'].includes(path);
      if (res.status === 401 && !options.publicRoute && !isPublicAuthRoute) {
        const nextAccessToken = await refreshAccessToken();
        if (nextAccessToken) {
          headers.Authorization = `Bearer ${nextAccessToken}`;
          res = await fetch(`${API_BASE}${path}`, { ...init, headers });
        }
      }
    } catch {
      if (controller.signal.aborted && !externalSignal?.aborted) {
        throw new ApiError(0, 'REQUEST_TIMEOUT', 'Le serveur met trop de temps à répondre. Réessayez dans quelques instants.');
      }
      throw new ApiError(0, 'NETWORK_ERROR', "Impossible de joindre le serveur GawJaay. Vérifiez votre connexion.");
    }

    let data: unknown;
    try {
      if (options.blob && res.ok) return (await res.blob()) as T;
      const responseText = await res.text();
      data = responseText ? JSON.parse(responseText) : null;
    } catch (error) {
      if (controller.signal.aborted && !externalSignal?.aborted) {
        throw new ApiError(0, 'REQUEST_TIMEOUT', 'Le serveur met trop de temps à répondre. Réessayez dans quelques instants.');
      }
      if (error instanceof ApiError) throw error;
      throw new ApiError(0, 'NETWORK_ERROR', "La réponse du serveur GawJaay est interrompue. Réessayez.");
    }

    if (!res.ok) {
      const payload = data as { error?: { code?: string; message?: string; details?: unknown } } | null;
      const error = payload?.error ?? {};
      throw new ApiError(res.status, error.code ?? 'ERROR', error.message ?? 'Une erreur est survenue', error.details);
    }
    return data as T;
  } finally {
    clearTimeout(timeoutId);
    externalSignal?.removeEventListener('abort', abortFromExternal);
  }
}

export const api = {
  get: <T>(path: string, opts?: RequestOptions) => apiRequest<T>(path, { ...opts, method: 'GET' }),
  post: <T>(path: string, body?: unknown, opts?: RequestOptions) => apiRequest<T>(path, { ...opts, method: 'POST', body }),
  patch: <T>(path: string, body?: unknown, opts?: RequestOptions) => apiRequest<T>(path, { ...opts, method: 'PATCH', body }),
  delete: <T>(path: string, opts?: RequestOptions) => apiRequest<T>(path, { ...opts, method: 'DELETE' }),
};
