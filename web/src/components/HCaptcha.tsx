import { useEffect, useImperativeHandle, useLayoutEffect, useRef, type Ref } from 'react'

declare global {
  interface Window {
    hcaptcha?: {
      render: (el: HTMLElement, opts: Record<string, unknown>) => string
      reset: (id?: string) => void
      remove: (id?: string) => void
    }
    __connectHcaptchaReady?: () => void
  }
}

let loading: Promise<void> | null = null
function loadHcaptcha() {
  if (window.hcaptcha) return Promise.resolve()
  loading ??= new Promise<void>((resolve, reject) => {
    window.__connectHcaptchaReady = () => resolve()
    const s = document.createElement('script')
    s.src = 'https://js.hcaptcha.com/1/api.js?render=explicit&onload=__connectHcaptchaReady&hl=fr'
    s.async = true
    s.onerror = () => {
      loading = null
      reject(new Error('hcaptcha'))
    }
    document.head.appendChild(s)
  })
  return loading
}

export interface HCaptchaHandle {
  reset: () => void
}

/** Case hCaptcha ; `onToken(null)` quand la réponse expire ou est réinitialisée */
export function HCaptcha({ siteKey, onToken, ref }: { siteKey: string; onToken: (token: string | null) => void; ref?: Ref<HCaptchaHandle> }) {
  const el = useRef<HTMLDivElement>(null)
  const id = useRef<string | null>(null)
  const cb = useRef(onToken)
  useLayoutEffect(() => {
    cb.current = onToken
  })

  useImperativeHandle(ref, () => ({
    reset: () => {
      if (id.current != null) window.hcaptcha?.reset(id.current)
      cb.current(null)
    },
  }))

  useEffect(() => {
    let cancelled = false
    loadHcaptcha()
      .then(() => {
        if (cancelled || !el.current || !window.hcaptcha) return
        id.current = window.hcaptcha.render(el.current, {
          sitekey: siteKey,
          theme: 'dark',
          callback: (t: string) => cb.current(t),
          'expired-callback': () => cb.current(null),
          'error-callback': () => cb.current(null),
        })
      })
      .catch(() => cb.current(null))
    return () => {
      cancelled = true
      if (id.current != null) window.hcaptcha?.remove(id.current)
      id.current = null
    }
  }, [siteKey])

  return <div ref={el} className="min-h-[78px]" />
}
