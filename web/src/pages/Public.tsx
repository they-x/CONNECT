// Pages publiques ou de passage : inscription sur invitation, mot de passe oublié, consentement OIDC, appairage d'un
// appareil par code, validation d'une connexion par QR, accès refusé, aide.
import { useMutation, useQuery } from '@tanstack/react-query'
import { Check, MonitorSmartphone, ShieldAlert, TriangleAlert } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { HCaptcha, type HCaptchaHandle } from '@/components/HCaptcha'
import { AuthCard, Button, Choice, ErrorLine, Field, Spinner } from '@/components/ui'
import { api, ApiError, getFeatures } from '@/lib/api'
import { authClient, authErrorMessage, safeNext } from '@/lib/auth'
import { device as deviceName, durationLabel } from '@/lib/format'
import { keyFrom, REASON_LABEL, type Access } from './Access'

// ---------------------------------------------------------------- inscription

export function RegisterPage() {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const cfg = useQuery({ queryKey: ['features'], queryFn: getFeatures, staleTime: Infinity })
  const [invite, setInvite] = useState(params.get('invite') ?? new URLSearchParams(location.hash.slice(1)).get('invite') ?? '')
  const open = cfg.data?.signup !== 'invite'
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [captcha, setCaptcha] = useState<string | null>(null)
  const captchaRef = useRef<HCaptchaHandle>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const oidc = params.has('sig') && params.has('client_id')

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (password !== confirm) return setError('Les deux mots de passe ne correspondent pas.')
    if (cfg.data?.hcaptchaSiteKey && !captcha) return setError('Valide le captcha.')
    setBusy(true)
    setError(null)
    const { data, error } = await authClient.$fetch<{ ok?: boolean; url?: string; resume?: string }>('/connect/register', {
      method: 'POST',
      body: { invite: keyFrom(invite) || undefined, name: name.trim(), email: email.trim().toLowerCase(), password },
      headers: captcha ? { 'x-captcha-response': captcha } : undefined,
    })
    captchaRef.current?.reset()
    setBusy(false)
    if (error) return setError(authErrorMessage(error))
    // Inscription au milieu d'une autorisation OIDC : Better Auth renvoie l'adresse où reprendre (consentement ou app)
    if (oidc && data?.url) return location.assign(data.url)
    if (!oidc && data?.resume) return location.replace(data.resume)
    navigate('/', { replace: true })
  }

  return (
    <AuthCard sub={<Link to={`/login${oidc ? location.search : ''}`} className="hover:text-text hover:underline">J’ai déjà un compte</Link>}>
      <h1 className="mt-8 font-display text-[34px] leading-tight">Créer un compte</h1>
      <p className="mt-2 text-[15px] text-muted">
        {open
          ? 'Un compte pour toutes les apps inferi.fr. Certaines s’ouvrent à tous, d’autres sur invitation : une clé reçue s’ajoute ici ou plus tard.'
          : 'L’inscription se fait sur invitation. Ton compte servira pour toutes les apps inferi.fr.'}
      </p>
      <form onSubmit={submit} className="mt-8 grid gap-4">
        {!params.get('invite') && (
          <Field
            label={open ? 'Clé d’invitation (facultatif)' : 'Clé d’invitation'}
            value={invite}
            onChange={(e) => setInvite(e.target.value)}
            required={!open}
            spellCheck={false}
            autoCapitalize="none"
            placeholder="cx_…"
          />
        )}
        <Field label="Nom affiché" value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} autoComplete="nickname" />
        <Field label="Adresse e-mail" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" autoCapitalize="none" spellCheck={false} />
        <Field label="Mot de passe" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={10} maxLength={128} autoComplete="new-password" hint="10 caractères minimum, absent des fuites connues." />
        <Field label="Confirmation" type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required autoComplete="new-password" />
        {cfg.data?.hcaptchaSiteKey && <HCaptcha ref={captchaRef} siteKey={cfg.data.hcaptchaSiteKey} onToken={setCaptcha} />}
        <ErrorLine>{error}</ErrorLine>
        <Button primary type="submit" busy={busy} className="w-full justify-center">
          Créer mon compte
        </Button>
      </form>
    </AuthCard>
  )
}

// ---------------------------------------------------------------- mot de passe oublié

export function ForgotPasswordPage() {
  const [email, setEmail] = useState('')
  const [sent, setSent] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    const { error } = await authClient.requestPasswordReset({ email: email.trim().toLowerCase(), redirectTo: '/reset-password' })
    setBusy(false)
    if (error) return setError(authErrorMessage(error))
    setSent(true)
  }
  return (
    <AuthCard sub={<Link to="/login" className="hover:text-text hover:underline">Retour à la connexion</Link>}>
      <h1 className="mt-8 font-display text-[34px] leading-tight">Mot de passe oublié</h1>
      {sent ? (
        <p className="mt-4 text-[15px] text-muted">Si un compte existe avec cette adresse, un lien valable 30 minutes vient d’y être envoyé.</p>
      ) : (
        <form onSubmit={submit} className="mt-8 grid gap-4">
          <Field label="Adresse e-mail" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" autoFocus />
          <ErrorLine>{error}</ErrorLine>
          <Button primary type="submit" busy={busy} className="w-full justify-center">
            Recevoir un lien
          </Button>
        </form>
      )}
    </AuthCard>
  )
}

export function ResetPasswordPage() {
  const [params] = useSearchParams()
  const token = params.get('token')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState<string | null>(params.get('error') ? 'Ce lien est invalide ou a expiré.' : null)
  const [done, setDone] = useState(false)
  const [busy, setBusy] = useState(false)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (password !== confirm) return setError('Les deux mots de passe ne correspondent pas.')
    setBusy(true)
    setError(null)
    const { error } = await authClient.resetPassword({ newPassword: password, token: token ?? '' })
    setBusy(false)
    if (error) return setError(authErrorMessage(error))
    setDone(true)
  }
  return (
    <AuthCard sub={<Link to="/login" className="hover:text-text hover:underline">Retour à la connexion</Link>}>
      <h1 className="mt-8 font-display text-[34px] leading-tight">Nouveau mot de passe</h1>
      {done ? (
        <>
          <p className="mt-4 text-[15px] text-muted">Mot de passe changé. Tes sessions et tes apps ont été déconnectées.</p>
          <Link to="/login">
            <Button primary className="mt-6 w-full justify-center">
              Se connecter
            </Button>
          </Link>
        </>
      ) : (
        <form onSubmit={submit} className="mt-8 grid gap-4">
          <Field label="Nouveau mot de passe" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={10} maxLength={128} autoComplete="new-password" />
          <Field label="Confirmation" type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required autoComplete="new-password" />
          <ErrorLine>{error}</ErrorLine>
          <Button primary type="submit" busy={busy} disabled={!token} className="w-full justify-center">
            Changer le mot de passe
          </Button>
        </form>
      )}
    </AuthCard>
  )
}

// ---------------------------------------------------------------- consentement OIDC

const SCOPES: Record<string, string> = {
  openid: 'Confirmer que c’est bien toi (identifiant CONNECT.)',
  profile: 'Ton nom et ta photo de profil',
  email: 'Ton adresse e-mail',
  offline_access: 'Garder l’accès quand tu n’es pas là (jusqu’à ce que tu le retires)',
}

interface PublicClient {
  client_id: string
  client_name?: string
  logo_uri?: string
  client_uri?: string
}

export function ConsentPage() {
  const [params] = useSearchParams()
  const clientId = params.get('client_id') ?? ''
  const scopes = (params.get('scope') ?? 'openid').split(' ').filter(Boolean)
  const session = authClient.useSession()
  const client = useQuery({
    queryKey: ['oidc-client', clientId],
    enabled: !!clientId,
    queryFn: async () => {
      const { data, error } = await authClient.$fetch<PublicClient>('/oauth2/public-client', { method: 'GET', query: { client_id: clientId } })
      if (error) throw new Error(authErrorMessage(error))
      return data
    },
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const answer = async (accept: boolean) => {
    setBusy(true)
    setError(null)
    const { data, error } = await authClient.$fetch<{ url?: string; redirect_uri?: string }>('/oauth2/consent', { method: 'POST', body: { accept } })
    if (error) {
      setBusy(false)
      return setError(authErrorMessage(error))
    }
    const to = data?.url ?? data?.redirect_uri
    if (to) location.assign(to)
  }

  const name = client.data?.client_name ?? 'Une application'
  const logo = client.data?.logo_uri?.startsWith('https://') ? client.data.logo_uri : null
  return (
    <AuthCard wide>
      <div className="mt-8 flex items-center gap-4">
        {logo ? (
          <img src={logo} alt="" className="h-14 w-14 rounded-[10px] object-cover" />
        ) : (
          <span className="grid h-14 w-14 place-items-center rounded-[10px] border border-line bg-raised font-display text-[26px] text-accent">{name.charAt(0).toUpperCase()}</span>
        )}
        <div className="min-w-0">
          <p className="label-section">Autoriser l’accès</p>
          <h1 className="truncate font-display text-[30px] leading-tight">{client.isLoading ? '…' : name}</h1>
        </div>
      </div>
      {client.isError ? (
        <p role="alert" className="mt-6 text-[15px]">
          Cette application est inconnue ou désactivée.
        </p>
      ) : (
        <>
          <p className="mt-6 text-[15px] text-text/85">
            <strong>{name}</strong> demande l’accès à ton compte{session.data?.user.email ? <strong> {session.data.user.email}</strong> : null} :
          </p>
          <ul className="mt-4 grid gap-2.5">
            {scopes.map((s) => (
              <li key={s} className="flex items-start gap-3 text-[15px]">
                <Check size={18} className="mt-0.5 shrink-0 text-accent" aria-hidden />
                {SCOPES[s] ?? s}
              </li>
            ))}
          </ul>
          {client.data?.client_uri && (
            <p className="mt-5 text-[13px] text-muted">
              Adresse de l’application : <span className="text-text/80">{client.data.client_uri}</span>
            </p>
          )}
          <p className="mt-3 text-[13px] text-faint">Tu pourras retirer cet accès à tout moment dans « Apps ».</p>
          <div className="mt-4">
            <ErrorLine>{error}</ErrorLine>
          </div>
          <div className="mt-2 grid grid-cols-2 gap-2.5">
            <Button disabled={busy} onClick={() => answer(false)} className="justify-center">
              Refuser
            </Button>
            <Button primary busy={busy} disabled={client.isLoading} onClick={() => answer(true)} className="justify-center">
              Autoriser
            </Button>
          </div>
        </>
      )}
    </AuthCard>
  )
}

// ---------------------------------------------------------------- confirmation d'identité (actions sensibles)

/** Mot de passe ou passkey, pour une action qui exige une identité confirmée il y a moins de 5 minutes */
export function Reauth({ onOk, onCancel }: { onOk: () => void; onCancel: () => void }) {
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    const { error } = await authClient.$fetch('/connect/confirm-identity', { method: 'POST', body: { password } })
    setBusy(false)
    if (error) return setError(authErrorMessage(error))
    onOk()
  }
  const passkey = async () => {
    setError(null)
    const { error } = await authClient.signIn.passkey()
    if (error) return setError('code' in error && error.code === 'AUTH_CANCELLED' ? null : authErrorMessage(error))
    onOk()
  }
  return (
    <form onSubmit={submit} className="mt-6 rounded-[10px] border border-line p-5">
      <p className="flex items-center gap-2 text-[15px] font-semibold">
        <ShieldAlert size={18} className="text-accent" /> Confirme ton identité
      </p>
      <p className="mt-1 text-[14px] text-muted">Par sécurité, autoriser un appareil demande une confirmation récente.</p>
      <div className="mt-4 grid gap-3">
        <Field label="Mot de passe" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" autoFocus />
        <ErrorLine>{error}</ErrorLine>
        <div className="flex flex-wrap gap-2">
          <Button primary small type="submit" busy={busy} disabled={!password}>
            Confirmer
          </Button>
          <Button small onClick={passkey}>
            Avec une passkey
          </Button>
          <Button small onClick={onCancel}>
            Annuler
          </Button>
        </div>
      </div>
    </form>
  )
}

// ---------------------------------------------------------------- appairage d'un appareil (RFC 8628)

const clean = (c: string) => c.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8)
const pretty = (c: string) => (c.length > 4 ? `${c.slice(0, 4)}-${c.slice(4)}` : c)

interface DeviceInfo {
  status: string
  clientId: string | null
  app: string | null
  icon: string | null
  durations: number[]
}

export function DevicePage() {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const session = authClient.useSession()
  const [code, setCode] = useState(clean(params.get('user_code') ?? ''))
  const [checked, setChecked] = useState<string | null>(null)
  const [duration, setDuration] = useState<number | null>(null)
  const [reauth, setReauth] = useState(false)
  const [result, setResult] = useState<'approved' | 'denied' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!session.isPending && !session.data) navigate(`/login?next=${encodeURIComponent(location.pathname + location.search)}`, { replace: true })
  }, [session.isPending, session.data, navigate])

  const info = useQuery({
    queryKey: ['device', checked],
    enabled: !!checked,
    retry: false,
    queryFn: async () => {
      const info = await api<DeviceInfo>(`/device/${checked}`)
      // La demande est rattachée à cette session (Better Auth l'exige avant de l'autoriser ou de la refuser)
      const { error } = await authClient.$fetch('/device', { method: 'GET', query: { user_code: checked } })
      if (error) throw new Error(authErrorMessage(error, 'Code inconnu ou expiré.'))
      return info
    },
  })
  useEffect(() => {
    if (clean(params.get('user_code') ?? '').length === 8 && session.data) setChecked(clean(params.get('user_code') ?? ''))
  }, [params, session.data])

  const approve = async () => {
    if (!checked) return
    setBusy(true)
    setError(null)
    try {
      await api(`/device/${checked}/duration`, { json: { durationSec: duration } })
    } catch (e) {
      setBusy(false)
      return setError((e as Error).message)
    }
    const { error } = await authClient.$fetch('/device/approve', { method: 'POST', body: { userCode: checked } })
    setBusy(false)
    if (error) {
      if ((error as { code?: string }).code === 'REAUTH_REQUIRED') return setReauth(true)
      return setError(authErrorMessage(error))
    }
    void api(`/device/${checked}/approved`, { json: {} }).catch(() => undefined)
    setResult('approved')
  }
  const deny = async () => {
    if (!checked) return
    setBusy(true)
    await authClient.$fetch('/device/deny', { method: 'POST', body: { userCode: checked } })
    setBusy(false)
    setResult('denied')
  }

  if (session.isPending || !session.data) return <Centered />
  return (
    <AuthCard wide>
      <h1 className="mt-8 font-display text-[34px] leading-tight">Connecter un appareil</h1>
      {result ? (
        <p className="mt-4 text-[15px] text-muted">{result === 'approved' ? 'C’est fait : l’appareil se connecte dans quelques secondes.' : 'Demande refusée. L’appareil n’a pas accès à ton compte.'}</p>
      ) : !checked || info.isError ? (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            setChecked(clean(code))
          }}
          className="mt-6 grid gap-4"
        >
          <p className="text-[15px] text-muted">Entre le code affiché sur la TV, l’ordinateur ou l’app à connecter.</p>
          <input
            value={pretty(code)}
            onChange={(e) => setCode(clean(e.target.value))}
            className="field h-16! text-center font-mono text-[28px] tracking-[0.25em] uppercase"
            placeholder="XXXX-XXXX"
            autoFocus
            autoComplete="off"
            spellCheck={false}
          />
          <ErrorLine>{info.isError ? (info.error as Error).message : null}</ErrorLine>
          <Button primary type="submit" disabled={code.length !== 8} className="w-full justify-center">
            Continuer
          </Button>
        </form>
      ) : info.isLoading ? (
        <Centered inline />
      ) : (
        <div className="mt-6">
          <div className="flex items-center gap-4 rounded-[10px] border border-line p-4">
            <MonitorSmartphone size={28} className="text-muted" />
            <div className="min-w-0">
              <p className="label-section">Application</p>
              <p className="truncate text-[18px] font-semibold">{info.data?.app ?? 'Application'}</p>
            </div>
            <p className="ml-auto font-mono text-[18px] tracking-[0.12em] text-accent">{pretty(checked)}</p>
          </div>
          <p className="mt-5 flex items-start gap-2 text-[14px] text-muted">
            <TriangleAlert size={17} className="mt-0.5 shrink-0 text-accent" />
            N’autorise que si tu as toi-même demandé ce code, sur un appareil devant toi. Personne ne te le demandera par message.
          </p>
          <p className="label-section mt-6 mb-3">Durée de l’accès</p>
          <Choice
            label="Durée de l’accès"
            value={duration}
            onChange={setDuration}
            options={[null, ...(info.data?.durations ?? [])].map((d) => ({ value: d, label: durationLabel(d) }))}
          />
          {reauth ? (
            <Reauth
              onOk={() => {
                setReauth(false)
                void approve()
              }}
              onCancel={() => setReauth(false)}
            />
          ) : (
            <>
              <div className="mt-5">
                <ErrorLine>{error}</ErrorLine>
              </div>
              <div className="mt-2 grid grid-cols-2 gap-2.5">
                <Button disabled={busy} onClick={deny} className="justify-center">
                  Refuser
                </Button>
                <Button primary busy={busy} onClick={approve} className="justify-center">
                  Autoriser
                </Button>
              </div>
            </>
          )}
        </div>
      )}
    </AuthCard>
  )
}

// ---------------------------------------------------------------- valider une connexion par QR code

interface QrInfo {
  code: string
  status: string
  ip: string
  userAgent: string
  createdAt: number
  expiresAt: number
  durations: number[]
}

export function LinkPage() {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const session = authClient.useSession()
  const [code, setCode] = useState(clean(params.get('code') ?? ''))
  const [checked, setChecked] = useState<string | null>(clean(params.get('code') ?? '').length === 8 ? clean(params.get('code') ?? '') : null)
  const [duration, setDuration] = useState(3600)
  const [result, setResult] = useState<'approved' | 'denied' | null>(null)

  useEffect(() => {
    if (!session.isPending && !session.data) navigate(`/login?next=${encodeURIComponent(location.pathname + location.search)}`, { replace: true })
  }, [session.isPending, session.data, navigate])

  const info = useQuery({ queryKey: ['qr-info', checked], enabled: !!checked && !!session.data, retry: false, queryFn: () => api<QrInfo>(`/qr/${checked}`) })
  const answer = useMutation({
    mutationFn: (approve: boolean) => api(`/qr/${checked}/answer`, { json: { approve, durationSec: approve ? duration : undefined } }),
    onSuccess: (_d, approve) => setResult(approve ? 'approved' : 'denied'),
  })
  const restricted = !!(session.data?.session as { fixedUntil?: number } | undefined)?.fixedUntil

  if (session.isPending || !session.data) return <Centered />
  return (
    <AuthCard wide>
      <h1 className="mt-8 font-display text-[34px] leading-tight">Connexion par QR code</h1>
      {result ? (
        <p className="mt-4 text-[15px] text-muted">{result === 'approved' ? `C’est fait : l’autre navigateur est connecté pour ${durationLabel(duration)}.` : 'Demande refusée.'}</p>
      ) : restricted ? (
        <p className="mt-4 text-[15px] text-muted">Cette session a elle-même été ouverte par QR code : elle ne peut pas en valider une autre.</p>
      ) : !checked || info.isError ? (
        <form onSubmit={(e) => (e.preventDefault(), setChecked(clean(code)))} className="mt-6 grid gap-4">
          <p className="text-[15px] text-muted">Entre le code affiché sous le QR code.</p>
          <input value={pretty(code)} onChange={(e) => setCode(clean(e.target.value))} className="field h-16! text-center font-mono text-[28px] tracking-[0.25em] uppercase" placeholder="XXXX-XXXX" autoFocus />
          <ErrorLine>{info.isError ? (info.error as Error).message : null}</ErrorLine>
          <Button primary type="submit" disabled={code.length !== 8} className="w-full justify-center">
            Continuer
          </Button>
        </form>
      ) : !info.data ? (
        <Centered inline />
      ) : info.data.status !== 'pending' ? (
        <p className="mt-4 text-[15px] text-muted">Cette demande a déjà reçu une réponse.</p>
      ) : (
        <div className="mt-6">
          <div className="rounded-[10px] border border-line p-4">
            <p className="label-section">Navigateur qui demande l’accès</p>
            <p className="mt-1 text-[17px] font-semibold">{deviceName(info.data.userAgent)}</p>
            <p className="text-[14px] text-muted">Adresse {info.data.ip}</p>
          </div>
          <p className="mt-5 flex items-start gap-2 text-[14px] text-muted">
            <TriangleAlert size={17} className="mt-0.5 shrink-0 text-accent" />
            Ce navigateur pourra utiliser ton compte pendant la durée choisie. N’accepte que si c’est toi qui as affiché ce code.
          </p>
          <p className="label-section mt-6 mb-3">Durée</p>
          <Choice label="Durée" value={duration} onChange={setDuration} options={info.data.durations.map((d) => ({ value: d, label: durationLabel(d) }))} />
          <div className="mt-5">
            <ErrorLine>{answer.error ? (answer.error as ApiError).message : null}</ErrorLine>
          </div>
          <div className="mt-2 grid grid-cols-2 gap-2.5">
            <Button disabled={answer.isPending} onClick={() => answer.mutate(false)} className="justify-center">
              Refuser
            </Button>
            <Button primary busy={answer.isPending} onClick={() => answer.mutate(true)} className="justify-center">
              Autoriser
            </Button>
          </div>
        </div>
      )}
    </AuthCard>
  )
}

// ---------------------------------------------------------------- accès refusé, aide

export function AccessDeniedPage() {
  const [params] = useSearchParams()
  const app = params.get('app') ?? ''
  const info = useQuery({ queryKey: ['client', app], enabled: !!app, retry: false, queryFn: () => api<{ name: string | null; uri: string | null }>(`/clients/${encodeURIComponent(app)}`) })
  const session = authClient.useSession()
  const mine = useQuery({
    queryKey: ['my-access'],
    enabled: !!session.data?.user,
    queryFn: () => api<{ clientId: string; mode: string; access: Access; requested: boolean }[]>('/me/access'),
  })
  const here = mine.data?.find((a) => a.clientId === app)
  const reason = (here?.access.reason ?? params.get('reason') ?? 'invite') as NonNullable<Access['reason']>
  const [message, setMessage] = useState('')
  const request = useMutation({ mutationFn: () => api(`/me/access/${encodeURIComponent(app)}/request`, { json: { message: message.trim() || undefined } }) })
  const name = info.data?.name ?? 'cette application'
  return (
    <AuthCard>
      <h1 className="mt-8 font-display text-[34px] leading-tight">Accès refusé</h1>
      <p className="mt-3 text-[15px] text-muted">
        Ton compte n’a pas accès à <strong className="text-text">{name}</strong>. {REASON_LABEL[reason] ?? ''}
      </p>
      {reason === 'invite' && <p className="mt-3 text-[14px] text-muted">Tu as reçu une invitation ? Ouvre son lien, ou colle la clé dans « Invitations » de ton compte.</p>}
      {reason === 'request' &&
        (request.isSuccess || here?.requested ? (
          <p className="mt-5 flex items-center gap-2 text-[14px]">
            <Check size={16} className="text-accent" /> Demande envoyée : tu recevras un e-mail quand elle sera acceptée.
          </p>
        ) : (
          <form onSubmit={(e) => (e.preventDefault(), request.mutate())} className="mt-5 grid gap-3">
            <Field label="Message (facultatif)" value={message} onChange={(e) => setMessage(e.target.value)} maxLength={300} />
            <ErrorLine>{request.error ? (request.error as Error).message : null}</ErrorLine>
            <Button primary type="submit" busy={request.isPending} className="w-full justify-center">
              Demander l’accès
            </Button>
          </form>
        ))}
      <div className="mt-6 grid gap-2.5">
        {(reason === 'verify_email' || reason === 'need_2fa') && (
          <Link to="/securite">
            <Button primary className="w-full justify-center">
              Sécurité du compte
            </Button>
          </Link>
        )}
        <Link to={reason === 'invite' ? '/invitations' : '/apps'}>
          <Button className="w-full justify-center">{reason === 'invite' ? 'J’ai une invitation' : 'Mes apps'}</Button>
        </Link>
      </div>
    </AuthCard>
  )
}

export function HelpPage() {
  return (
    <AuthCard wide sub={<Link to="/login" className="hover:text-text hover:underline">Retour</Link>}>
      <h1 className="mt-8 font-display text-[34px] leading-tight">Aide</h1>
      <div className="mt-5 grid gap-5 text-[15px] text-muted">
        <p>
          <strong className="text-text">CONNECT.</strong> est ton compte unique pour les apps inferi.fr (DISTRACT et les suivantes). Une connexion ici te connecte partout : chaque app te demande seulement ton accord la première fois.
        </p>
        <p>
          <strong className="text-text">Sur une TV ou un ordinateur</strong>, l’app affiche un code : ouvre {location.host}/device depuis ton téléphone et entre-le.
        </p>
        <p>
          <strong className="text-text">Sur un ordinateur de passage</strong>, choisis « Avec un QR code » et scanne-le avec ton téléphone connecté : la session se ferme d’elle-même à la fin de la durée choisie.
        </p>
        <p>
          <strong className="text-text">Pas de compte ?</strong> L’inscription se fait sur invitation d’un membre.
        </p>
      </div>
    </AuthCard>
  )
}

export function Centered({ inline }: { inline?: boolean }) {
  return (
    <div className={inline ? 'grid place-items-center py-10' : 'grid min-h-dvh place-items-center'}>
      <Spinner />
    </div>
  )
}

export function NotFound() {
  return (
    <AuthCard>
      <h1 className="mt-8 font-display text-[34px] leading-tight">Page introuvable</h1>
      <Link to={safeNext('/')}>
        <Button className="mt-6 w-full justify-center">Mon compte</Button>
      </Link>
    </AuthCard>
  )
}
