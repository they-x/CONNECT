// Appels à l'API de CONNECT. (/api/…) : JSON, erreurs en français
export class ApiError extends Error {
  status: number
  code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

export async function api<T = unknown>(path: string, opts: { method?: string; json?: unknown } = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: opts.method ?? (opts.json === undefined ? 'GET' : 'POST'),
    headers: opts.json === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: opts.json === undefined ? undefined : JSON.stringify(opts.json),
    credentials: 'same-origin',
  })
  const data = (await res.json().catch(() => null)) as { error?: string; message?: string } | null
  if (!res.ok)
    throw new ApiError(res.status, data?.error ?? 'error', data?.message ?? (res.status === 429 ? 'Trop de tentatives : réessaie plus tard.' : 'Une erreur est survenue.'))
  return data as T
}

export interface Features {
  discord: boolean
  google: boolean
  hcaptchaSiteKey: string | null
  mail: boolean
  invitesPerWeek: number
  version: string
  issuer: string
  qrDurations: number[]
  deviceDurations: number[]
  qrClients: string[]
  signup: 'open' | 'invite'
}
export const getFeatures = () => api<Features>('/features')
