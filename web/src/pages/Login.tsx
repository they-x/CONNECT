import { useQuery } from '@tanstack/react-query'
import { KeyRound, QrCode, RefreshCw } from 'lucide-react'
import QRCode from 'qrcode'
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { HCaptcha, type HCaptchaHandle } from '@/components/HCaptcha'
import { AuthCard, Button, cx, ErrorLine, Field } from '@/components/ui'
import { api, getFeatures } from '@/lib/api'
import { authClient, authErrorMessage, safeNext } from '@/lib/auth'

const SOCIAL_ERRORS: Record<string, string> = {
  signup_disabled: 'Aucun compte CONNECT. n’est relié à ce compte. Connecte-toi autrement, puis relie-le dans Sécurité.',
  account_not_linked: 'Aucun compte CONNECT. n’est relié à ce compte. Connecte-toi autrement, puis relie-le dans Sécurité.',
  unable_to_link_account: 'Aucun compte CONNECT. n’est relié à ce compte. Connecte-toi autrement, puis relie-le dans Sécurité.',
  banned: 'Ce compte est suspendu.',
}

/**
 * Connexion : mot de passe (+ hCaptcha), passkey, Discord / Google pour un compte déjà relié, QR code depuis un appareil
 * connecté, puis code de double authentification. Sert aussi d'écran de connexion OIDC : les paramètres signés de
 * l'autorisation restent dans l'adresse et Better Auth reprend le flux tout seul après la connexion.
 */
export function LoginPage() {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const cfg = useQuery({ queryKey: ['features'], queryFn: getFeatures, staleTime: Infinity })
  const [step, setStep] = useState<'password' | 'mfa' | 'qr'>(params.get('mfa') ? 'mfa' : 'password')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [mode, setMode] = useState<'totp' | 'mail' | 'backup'>('totp')
  const [mailSent, setMailSent] = useState(false)
  const [trust, setTrust] = useState(false)
  const [captcha, setCaptcha] = useState<string | null>(null)
  const captchaRef = useRef<HCaptchaHandle>(null)
  const socialError = params.get('error')
  const [error, setError] = useState<string | null>(socialError ? (SOCIAL_ERRORS[socialError.replace(/ /g, '_')] ?? 'La connexion n’a pas abouti, réessaie.') : null)
  const [busy, setBusy] = useState(false)
  const oidc = params.has('sig') && params.has('client_id')

  // Après connexion : l'autorisation OIDC redirige d'elle-même, sinon retour à la page demandée
  const done = () => {
    if (oidc) return
    // Rechargement complet : la nouvelle session repart d'un état propre
    location.replace(safeNext(params.get('next')))
  }
  const doneRef = useRef(done)
  useLayoutEffect(() => {
    doneRef.current = done
  })

  // Déjà connecté (hors autorisation OIDC) : direction l'espace du compte
  const session = authClient.useSession()
  useEffect(() => {
    if (!oidc && step === 'password' && session.data?.user) navigate(safeNext(params.get('next')), { replace: true })
  }, [session.data, oidc, step, navigate, params])

  // Passkey proposée directement par le navigateur dans le champ e-mail (remplissage automatique)
  useEffect(() => {
    if (step !== 'password' || typeof PublicKeyCredential === 'undefined') return
    let alive = true
    PublicKeyCredential.isConditionalMediationAvailable?.()
      .then((ok) => {
        if (!ok || !alive) return
        return authClient.signIn.passkey({ autoFill: true }).then((r) => {
          if (alive && !r?.error) doneRef.current()
        })
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [step])

  const submitPassword = async (e: FormEvent) => {
    e.preventDefault()
    if (cfg.data?.hcaptchaSiteKey && !captcha) return setError('Valide le captcha.')
    setBusy(true)
    setError(null)
    const { data, error } = await authClient.signIn.email({ email: email.trim().toLowerCase(), password }, { headers: captcha ? { 'x-captcha-response': captcha } : undefined })
    captchaRef.current?.reset()
    setBusy(false)
    if (error) return setError(authErrorMessage(error))
    if ((data as { twoFactorRedirect?: boolean } | null)?.twoFactorRedirect) {
      setPassword('')
      return setStep('mfa')
    }
    done()
  }

  const submitCode = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    const clean = code.replace(/\s/g, '')
    const { error } =
      mode === 'backup'
        ? await authClient.twoFactor.verifyBackupCode({ code: clean, trustDevice: trust })
        : mode === 'mail'
          ? await authClient.twoFactor.verifyOtp({ code: clean, trustDevice: trust })
          : await authClient.twoFactor.verifyTotp({ code: clean, trustDevice: trust })
    setBusy(false)
    if (error) {
      setCode('')
      return setError(authErrorMessage(error))
    }
    done()
  }

  const sendCode = async () => {
    setBusy(true)
    setError(null)
    const { error } = await authClient.twoFactor.sendOtp()
    setBusy(false)
    if (error) return setError(authErrorMessage(error))
    setMode('mail')
    setMailSent(true)
    setCode('')
  }

  const withPasskey = async () => {
    setError(null)
    const { error } = await authClient.signIn.passkey()
    if (error) return setError('code' in error && error.code === 'AUTH_CANCELLED' ? null : authErrorMessage(error, 'La passkey n’a pas été acceptée.'))
    done()
  }

  const social = (provider: 'discord' | 'google') => {
    setError(null)
    const here = `/login${location.search}`
    void authClient.signIn.social({ provider, callbackURL: oidc ? here : safeNext(params.get('next')), errorCallbackURL: here })
  }

  return (
    <AuthCard
      sub={
        <>
          Un seul compte pour les apps inferi.fr · <Link to="/aide" className="underline-offset-4 hover:text-text hover:underline">Aide</Link>
        </>
      }
    >
      <h1 className="mt-8 font-display text-[34px] leading-tight">{step === 'mfa' ? 'Vérification' : step === 'qr' ? 'QR code' : 'Connexion'}</h1>
      <p className="mt-2 text-[15px] text-muted">
        {step === 'mfa'
          ? 'Double authentification : entre le code de ton application.'
          : step === 'qr'
            ? 'Scanne ce code avec un appareil déjà connecté pour ouvrir une session à durée limitée.'
            : oidc
              ? 'Connecte-toi pour continuer vers l’application.'
              : 'Connecte-toi à ton compte CONNECT.'}
      </p>

      {step === 'qr' ? (
        <QrPanel onDone={done} onBack={() => setStep('password')} />
      ) : step === 'password' ? (
        <>
          <form onSubmit={submitPassword} className="mt-8 grid gap-4">
            <Field label="Adresse e-mail" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username webauthn" autoCapitalize="none" spellCheck={false} required autoFocus />
            <Field label="Mot de passe" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required maxLength={128} />
            {cfg.data?.hcaptchaSiteKey && <HCaptcha ref={captchaRef} siteKey={cfg.data.hcaptchaSiteKey} onToken={setCaptcha} />}
            <ErrorLine>{error}</ErrorLine>
            <Button primary type="submit" busy={busy} disabled={cfg.isLoading} className="w-full justify-center">
              Se connecter
            </Button>
          </form>
          <div className="mono-label mt-6 flex items-center gap-3 text-faint">
            <span className="h-px flex-1 bg-line" /> ou <span className="h-px flex-1 bg-line" />
          </div>
          <div className="mt-5 grid gap-2.5">
            <Button onClick={withPasskey} className="w-full justify-center">
              <KeyRound size={17} /> Avec une passkey
            </Button>
            {/* Une autorisation OIDC suppose une connexion complète, sauf vers une app maison qui accepte un accès prêté */}
            {(!oidc || (cfg.data?.qrClients ?? []).includes(params.get('client_id') ?? '')) && (
              <Button onClick={() => (setError(null), setStep('qr'))} className="w-full justify-center">
                <QrCode size={17} /> Avec un QR code
              </Button>
            )}
            {cfg.data?.discord && (
              <Button onClick={() => social('discord')} className="w-full justify-center">
                <DiscordMark /> Avec Discord
              </Button>
            )}
            {cfg.data?.google && (
              <Button onClick={() => social('google')} className="w-full justify-center">
                <GoogleMark /> Avec Google
              </Button>
            )}
          </div>
          <div className="mt-6 flex flex-wrap justify-center gap-x-5 gap-y-2 text-[14px] text-muted">
            <Link className="hover:text-text hover:underline" to={`/register${oidc ? location.search : ''}`}>
              {cfg.data?.signup === 'invite' ? 'J’ai une invitation' : 'Créer un compte'}
            </Link>
            {cfg.data?.mail && (
              <Link className="hover:text-text hover:underline" to="/forgot-password">
                Mot de passe oublié
              </Link>
            )}
          </div>
        </>
      ) : (
        <form onSubmit={submitCode} className="mt-6">
          {cfg.data?.mail && (
            <div className="flex flex-wrap items-center gap-3">
              <Button small busy={busy && mode !== 'mail'} onClick={sendCode}>
                {mailSent ? 'Renvoyer le code par e-mail' : 'Recevoir un code par e-mail'}
              </Button>
            </div>
          )}
          <label className="mt-6 block">
            <span className="label-section mb-2 block">{mode === 'backup' ? 'Code de secours' : mode === 'mail' ? 'Code reçu par e-mail' : 'Code à 6 chiffres'}</span>
            <input
              value={code}
              onChange={(e) => setCode(e.target.value)}
              inputMode={mode === 'backup' ? 'text' : 'numeric'}
              autoComplete="one-time-code"
              pattern={mode === 'backup' ? undefined : '[0-9 ]{6,7}'}
              maxLength={mode === 'backup' ? 32 : 7}
              required
              autoFocus
              className="field tabular h-14! text-center font-mono text-[22px] tracking-[0.3em]"
            />
          </label>
          <label className="mt-4 flex items-center gap-3 text-[14px] text-text/85">
            <input type="checkbox" checked={trust} onChange={(e) => setTrust(e.target.checked)} className="h-4 w-4 accent-[var(--accent)]" />
            Ne plus demander sur cet appareil pendant 30 jours
          </label>
          <div className="mt-4">
            <ErrorLine>{error}</ErrorLine>
          </div>
          <Button primary type="submit" busy={busy} className="mt-2 w-full justify-center">
            Valider
          </Button>
          <div className="mt-5 flex justify-between gap-3 text-[13px]">
            <button
              type="button"
              className="text-muted underline-offset-4 hover:text-text hover:underline"
              onClick={() => {
                setMode(mode === 'backup' ? 'totp' : 'backup')
                setCode('')
                setError(null)
              }}
            >
              {mode === 'backup' ? 'Utiliser l’application' : 'Utiliser un code de secours'}
            </button>
            <button
              type="button"
              className="text-muted underline-offset-4 hover:text-text hover:underline"
              onClick={() => {
                setStep('password')
                setCode('')
                setError(null)
              }}
            >
              Recommencer
            </button>
          </div>
        </form>
      )}
    </AuthCard>
  )
}

interface QrRequest {
  code: string
  token: string
  url: string
  expiresAt: number
}
const pretty = (code: string) => (code.length > 4 ? `${code.slice(0, 4)}-${code.slice(4)}` : code)

/** QR code à scanner avec un appareil connecté ; ce navigateur relève la demande toutes les 2 s */
function QrPanel({ onDone, onBack }: { onDone: () => void; onBack: () => void }) {
  const [round, setRound] = useState(0)
  const created = useQuery({
    queryKey: ['qr', round],
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    queryFn: async () => {
      const r = await api<QrRequest>('/qr', { method: 'POST', json: {} })
      return { ...r, qr: await QRCode.toDataURL(r.url, { margin: 1, width: 260, errorCorrectionLevel: 'M' }) }
    },
  })
  const req = created.data
  const [ended, setEnded] = useState<{ round: number; why: 'expired' | 'denied' } | null>(null)
  const state = created.isError ? 'error' : !req ? 'loading' : ended?.round === round ? ended.why : 'waiting'
  const [now, setNow] = useState(() => Date.now())
  const onDoneRef = useRef(onDone)
  useEffect(() => {
    onDoneRef.current = onDone
  })

  useEffect(() => {
    if (state !== 'waiting' || !req) return
    let alive = true
    const id = setInterval(async () => {
      setNow(Date.now())
      if (Date.now() > req.expiresAt) return setEnded({ round, why: 'expired' })
      const { data } = await authClient.$fetch<{ status: string }>('/connect/qr-claim', { method: 'POST', body: { token: req.token } })
      if (!alive) return
      if (data?.status === 'approved') onDoneRef.current()
      else if (data?.status === 'denied') setEnded({ round, why: 'denied' })
      else if (data?.status === 'expired' || data?.status === 'claimed') setEnded({ round, why: 'expired' })
    }, 2000)
    return () => {
      alive = false
      clearInterval(id)
    }
  }, [state, req, round])

  const left = req ? Math.max(0, Math.round((req.expiresAt - now) / 1000)) : 0
  return (
    <div className="mt-7">
      <div className="grid place-items-center">
        <div className="relative grid h-[244px] w-[244px] place-items-center overflow-hidden rounded-[10px] bg-white p-3">
          {req && <img src={req.qr} alt="QR code de connexion" className={cx('h-full w-full', state !== 'waiting' && 'opacity-15 blur-[2px]')} />}
          {state === 'loading' && <span className="h-8 w-8 animate-spin rounded-full border-2 border-black/15 border-t-black/60" aria-hidden />}
          {state !== 'waiting' && state !== 'loading' && (
            <button type="button" onClick={() => setRound((n) => n + 1)} className="absolute inset-0 grid place-items-center text-[15px] font-bold text-black">
              <span className="flex flex-col items-center gap-2">
                <RefreshCw size={26} aria-hidden />
                Nouveau code
              </span>
            </button>
          )}
        </div>
      </div>
      {req && <p className="mt-5 text-center font-display text-[30px] tracking-[0.12em] text-accent">{pretty(req.code)}</p>}
      <p role="status" className="mt-1 min-h-[22px] text-center text-[14px] text-muted">
        {state === 'waiting'
          ? `Expire dans ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`
          : state === 'expired'
            ? 'Code expiré.'
            : state === 'denied'
              ? 'Demande refusée.'
              : state === 'error'
                ? 'Impossible de créer un code pour l’instant.'
                : null}
      </p>
      <p className="mt-4 text-[13px] text-faint">Ou, depuis un appareil connecté, ouvre {location.host}/link et entre ce code.</p>
      <Button onClick={onBack} className="mt-6 w-full justify-center">
        Retour
      </Button>
    </div>
  )
}

function DiscordMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d="M19.6 5.3A17 17 0 0015.4 4l-.5 1a15.7 15.7 0 00-5.8 0l-.5-1a17 17 0 00-4.2 1.3C1.7 9.3 1 13.2 1.3 17a17.2 17.2 0 005.2 2.6l1.1-1.8a11 11 0 01-1.7-.8l.4-.3a12.2 12.2 0 0011.4 0l.4.3c-.5.3-1.1.6-1.7.8l1.1 1.8a17.1 17.1 0 005.2-2.6c.4-4.4-.7-8.3-3.1-11.7zM8.5 14.7c-1 0-1.9-1-1.9-2.1s.8-2.1 1.9-2.1 1.9 1 1.9 2.1-.8 2.1-1.9 2.1zm7 0c-1 0-1.9-1-1.9-2.1s.8-2.1 1.9-2.1 1.9 1 1.9 2.1-.8 2.1-1.9 2.1z" />
    </svg>
  )
}

function GoogleMark() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" aria-hidden>
      <path
        fill="currentColor"
        d="M21.6 12.2c0-.7-.1-1.4-.2-2H12v3.8h5.4a4.6 4.6 0 01-2 3v2.5h3.2c1.9-1.7 3-4.3 3-7.3zM12 22c2.7 0 5-.9 6.6-2.4l-3.2-2.5c-.9.6-2 1-3.4 1-2.6 0-4.8-1.8-5.6-4.1H3.1v2.6A10 10 0 0012 22zM6.4 14a6 6 0 010-3.9V7.5H3.1a10 10 0 000 9L6.4 14zM12 6c1.5 0 2.8.5 3.8 1.5l2.9-2.9A10 10 0 003.1 7.5L6.4 10C7.2 7.8 9.4 6 12 6z"
      />
    </svg>
  )
}
