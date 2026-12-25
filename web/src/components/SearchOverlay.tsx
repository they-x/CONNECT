// Recherche de CONNECT. : ses pages, les apps de la suite et, pour un admin, les comptes
import { useQuery } from '@tanstack/react-query'
import { Shield, UserRound } from 'lucide-react'
import { useDeferredValue, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router'
import { api } from '@/lib/api'
import { ACCOUNT, ADMIN } from '@/lib/nav'
import { cx, SearchFrame, activeSuite, type ActiveApp } from '../../../socle/web'

interface Row {
  key: string
  group: string
  icon: ReactNode
  label: string
  sub?: string
  run: () => void
}
const norm = (s: string) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase()

export function SearchOverlay({ initial, admin, apps, onClose }: { initial: string; admin: boolean; apps: ActiveApp[] | undefined; onClose: () => void }) {
  const navigate = useNavigate()
  const [q, setQ] = useState(initial)
  const [sel, setSel] = useState(0)
  const text = useDeferredValue(q.trim())
  const people = useQuery({
    queryKey: ['admin-users', text],
    queryFn: () => api<{ id: number; name: string; email: string }[]>(`/admin/users?q=${encodeURIComponent(text)}`),
    enabled: admin && text.length >= 2,
  })
  const go = (to: string) => () => navigate(to)
  const has = (...s: string[]) => !text || norm(s.join(' ')).includes(norm(text))
  const rows: Row[] = [
    ...ACCOUNT.filter((p) => has(p.label, 'Compte')).map((p) => ({ key: p.to, group: 'Compte', icon: <p.icon size={16} />, label: p.label, run: go(p.to) })),
    ...(admin ? ADMIN.filter((p) => has(p.label, 'Administration')) : []).map((p) => ({ key: p.to, group: 'Administration', icon: <Shield size={16} />, label: p.label, run: go(p.to) })),
    ...activeSuite(apps)
      .filter((a) => a.id !== 'connect' && has(a.name, a.tagline))
      .map((a) => ({ key: a.id, group: 'Suite They X.', icon: a.symbol ? <img src={a.symbol} alt="" className="size-5" /> : null, label: a.name, sub: a.tagline, run: () => location.assign(a.url) })),
    ...(text.length >= 2 ? (people.data ?? []) : []).slice(0, 12).map((u) => ({ key: `u${u.id}`, group: 'Comptes', icon: <UserRound size={16} />, label: u.name, sub: u.email, run: go(`/admin/comptes/${u.id}`) })),
  ]
  const at = Math.min(sel, rows.length - 1)
  const run = (r: Row | undefined) => {
    if (!r) return
    onClose()
    r.run()
  }
  return (
    <SearchFrame
      value={q}
      onChange={(v) => (setQ(v), setSel(0))}
      onClose={onClose}
      placeholder={admin ? 'Chercher une page, une app ou un compte' : 'Chercher une page ou une app'}
      onKeyDown={(e) => {
        if (e.key === 'ArrowDown') setSel(at + 1 >= rows.length ? 0 : at + 1)
        else if (e.key === 'ArrowUp') setSel(at <= 0 ? rows.length - 1 : at - 1)
        else if (e.key === 'Enter' && !e.nativeEvent.isComposing) run(rows[at])
        else return
        e.preventDefault()
      }}
    >
      <ul role="listbox" aria-label="Résultats" className="p-1.5">
        {rows.map((r, i) => (
          <li key={r.key} role="option" aria-selected={i === at}>
            {r.group !== rows[i - 1]?.group && <p className="mono-label px-3 pt-2 pb-1.5 text-[10px] text-faint">{r.group}</p>}
            <button type="button" tabIndex={-1} onMouseMove={() => at !== i && setSel(i)} onClick={() => run(r)} className={cx('flex h-11 w-full items-center gap-3 rounded-[8px] px-3 text-left text-[14px]', i === at && 'bg-glass-strong')}>
              <span className="grid size-5 shrink-0 place-items-center text-muted">{r.icon}</span>
              <span className="truncate font-semibold">{r.label}</span>
              {r.sub && <span className="min-w-0 truncate text-[13px] text-faint">{r.sub}</span>}
            </button>
          </li>
        ))}
        {!rows.length && <li className="px-3 py-8 text-center text-[14px] text-muted">{people.isFetching ? 'Recherche…' : 'Aucun résultat.'}</li>}
      </ul>
    </SearchFrame>
  )
}
