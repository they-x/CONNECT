// Message bref en bas de l'écran (copie, échec d'une action d'un menu)
import { useSyncExternalStore } from 'react'

let text = ''
let timer = 0
const listeners = new Set<() => void>()
const set = (v: string) => {
  text = v
  listeners.forEach((l) => l())
}
export function toast(v: string) {
  clearTimeout(timer)
  set(v)
  timer = window.setTimeout(() => set(''), 4000)
}
export const useToast = () =>
  useSyncExternalStore(
    (l) => (listeners.add(l), () => void listeners.delete(l)),
    () => text,
  )
