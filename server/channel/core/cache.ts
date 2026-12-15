/** Cache mémoire à durée de vie, avec dédoublonnage des requêtes en cours. */
export class TtlCache<V> {
  private store = new Map<string, { value: V; until: number }>()
  private inflight = new Map<string, Promise<V>>()

  constructor(
    private ttlMs: number,
    private max = 2000,
  ) {}

  async get(key: string, load: () => Promise<V>): Promise<V> {
    const hit = this.store.get(key)
    if (hit && hit.until > Date.now()) return hit.value
    const pending = this.inflight.get(key)
    if (pending) return pending
    const p = load()
      .then((value) => {
        if (this.store.size >= this.max) this.store.delete(this.store.keys().next().value!)
        this.store.set(key, { value, until: Date.now() + this.ttlMs })
        return value
      })
      .finally(() => this.inflight.delete(key))
    this.inflight.set(key, p)
    return p
  }

  /** Dernière valeur, même expirée depuis peu, sans prolonger sa durée de vie. */
  stale(key: string, graceMs: number): V | undefined {
    const hit = this.store.get(key)
    return hit && hit.until + graceMs > Date.now() ? hit.value : undefined
  }

  /** Valeur encore valable ou en cours de chargement */
  has(key: string) {
    const hit = this.store.get(key)
    return (!!hit && hit.until > Date.now()) || this.inflight.has(key)
  }

  delete(key: string) {
    this.store.delete(key)
  }
}
