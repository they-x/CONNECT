// Briques de l'interface (style Nothing de DISTRACT) : pilules, champs, cartes à trait fin, étiquettes monospace.
import { Loader2 } from 'lucide-react'
import { useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react'
import { Link } from 'react-router'

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ')

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & { primary?: boolean; danger?: boolean; small?: boolean; busy?: boolean }

/** Pilule : blanche à texte noir (action principale), rouge (action destructrice) ou à trait fin */
export function Button({ primary, danger, small, busy, className, children, type = 'button', disabled, ...rest }: BtnProps) {
  return (
    <button
      type={type}
      disabled={disabled || busy}
      className={cx(
        'inline-flex items-center gap-2 rounded-full font-semibold whitespace-nowrap transition-[background,color,border-color,opacity] duration-150 disabled:opacity-45',
        small ? 'h-9 px-4 text-[13px]' : 'h-12 px-6 text-[15px]',
        primary
          ? 'bg-white text-black hover:bg-white/85'
          : danger
            ? 'bg-accent text-white hover:bg-accent/85'
            : 'border border-line bg-glass text-text hover:border-line-strong hover:bg-glass-strong',
        className,
      )}
      {...rest}
    >
      {busy && <Loader2 size={small ? 14 : 16} className="animate-spin" aria-hidden />}
      {children}
    </button>
  )
}

export function Field({ label, hint, className, ...rest }: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: ReactNode }) {
  return (
    <label className={cx('block', className)}>
      <span className="label-section mb-2 block">{label}</span>
      <input className="field" {...rest} />
      {hint && <span className="mt-1.5 block text-[13px] text-faint">{hint}</span>}
    </label>
  )
}

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return <section className={cx('glass-float rounded-[10px] p-6 max-md:p-5', className)}>{children}</section>
}

export function CardHead({ title, label, right, children }: { title: ReactNode; label?: string; right?: ReactNode; children?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        {label && <p className="label-section mb-1">{label}</p>}
        <h2 className="text-[19px] font-semibold tracking-[-0.01em]">{title}</h2>
        {children && <p className="mt-1 text-[14px] text-muted">{children}</p>}
      </div>
      {right}
    </div>
  )
}

/** Titre de page en matrice de points */
export function PageTitle({ label, title, children }: { label?: string; title: string; children?: ReactNode }) {
  return (
    <header className="mb-8">
      {label && <p className="label-section mb-2">{label}</p>}
      <h1 className="font-display text-[44px] leading-[1.05] max-md:text-[34px]">{title}</h1>
      {children && <p className="mt-3 max-w-[640px] text-[15px] text-muted">{children}</p>}
    </header>
  )
}

export function Pill({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'neutral' | 'red' | 'ok' | 'white' }) {
  return (
    <span
      className={cx(
        'mono-label inline-flex h-6 items-center gap-1.5 rounded-full px-2.5 text-[10px]',
        tone === 'red' && 'bg-accent-soft text-accent',
        tone === 'ok' && 'bg-[rgba(60,207,122,0.12)] text-ok',
        tone === 'white' && 'bg-white text-black',
        tone === 'neutral' && 'border border-line text-muted',
      )}
    >
      {children}
    </span>
  )
}

/** Point rouge de l'élément courant (repère Nothing) */
export const Dot = ({ className }: { className?: string }) => <span aria-hidden className={cx('inline-block h-1.5 w-1.5 rounded-full bg-accent', className)} />

export function ErrorLine({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="min-h-[22px] text-[14px] font-semibold text-accent">
      {children}
    </p>
  )
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="rounded-[10px] border border-dashed border-line px-5 py-8 text-center text-[14px] text-muted">{children}</p>
}

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={cx('animate-spin text-muted', className)} size={22} aria-label="Chargement" />
}

export function Symbol({ className }: { className?: string }) {
  return <img src="/symbol.svg" alt="" className={className} draggable={false} />
}

export function Wordmark({ className }: { className?: string }) {
  return <img src="/wordmark.svg" alt="CONNECT." className={className} draggable={false} />
}

/** Carte centrée des pages publiques (connexion, inscription, consentement…) */
export function AuthCard({ children, wide, sub }: { children: ReactNode; wide?: boolean; sub?: ReactNode }) {
  return (
    <div className="relative grid min-h-dvh place-items-center px-[var(--page-x)] py-10">
      <div className={cx('rise w-full', wide ? 'max-w-[480px]' : 'max-w-[420px]')}>
        <div className="glass-float rounded-[10px] p-10 max-md:p-7">
          <Link to="/" className="flex items-center gap-4" aria-label="CONNECT.">
            <Symbol className="h-[46px] w-[46px]" />
            <Wordmark className="h-[22px] w-auto" />
          </Link>
          {children}
        </div>
        {sub && <div className="mt-5 text-center text-[13px] text-faint">{sub}</div>}
      </div>
    </div>
  )
}

/** Choix d'une durée (connexion par QR, appairage d'un appareil) */
export function Choice<T extends string | number | null>({ options, value, onChange, label }: { options: { value: T; label: string }[]; value: T; onChange: (v: T) => void; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-2">
      {options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cx(
            'h-10 rounded-full border px-4 text-[14px] font-semibold transition-colors',
            value === o.value ? 'border-white bg-white text-black' : 'border-line hover:border-line-strong hover:bg-glass-strong',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** Valeur à copier (secret, lien d'invitation) */
export function Copy({ value, mono = true }: { value: string; mono?: boolean }) {
  const [done, setDone] = useState(false)
  return (
    <div className="flex items-stretch gap-2">
      <code className={cx('min-w-0 flex-1 overflow-x-auto rounded-[8px] border border-line bg-sunk px-3 py-2.5 text-[13px] whitespace-nowrap', mono && 'font-mono')}>{value}</code>
      <Button
        small
        className="h-auto"
        onClick={() => {
          void navigator.clipboard?.writeText(value).then(() => {
            setDone(true)
            setTimeout(() => setDone(false), 1500)
          })
        }}
      >
        {done ? 'Copié' : 'Copier'}
      </Button>
    </div>
  )
}

/** Fenêtre modale simple */
export function Modal({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-[var(--overlay)] p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()} role="dialog" aria-modal aria-label={title}>
      <div className="rise glass-float max-h-[90dvh] w-full max-w-[520px] overflow-y-auto rounded-[10px] p-7 max-md:p-5">
        <div className="mb-5 flex items-center justify-between gap-3">
          <h2 className="text-[19px] font-semibold">{title}</h2>
          <button type="button" onClick={onClose} className="mono-label text-muted hover:text-text">
            Fermer
          </button>
        </div>
        {children}
      </div>
    </div>
  )
}

export function Row({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx('flex flex-wrap items-center gap-4 border-t border-line py-4 first:border-t-0 first:pt-0 last:pb-0', className)}>{children}</div>
}

export function Stat({ label, value, tone }: { label: string; value: ReactNode; tone?: 'red' }) {
  return (
    <div className="glass-float rounded-[10px] p-5">
      <p className="label-section">{label}</p>
      <p className={cx('font-display mt-2 text-[40px] leading-none', tone === 'red' && 'text-accent')}>{value}</p>
    </div>
  )
}

export function Toggle({ on, onChange, label, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={cx('relative h-7 w-12 shrink-0 rounded-full border transition-colors disabled:opacity-45', on ? 'border-white bg-white' : 'border-line-strong bg-sunk')}
    >
      <span className={cx('absolute top-[3px] h-5 w-5 rounded-full transition-[left,background]', on ? 'left-[23px] bg-black' : 'left-[3px] bg-white/70')} />
    </button>
  )
}
