import { useMutation, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useOutletContext } from 'react-router'
import type { Me } from '@/components/Shell'
import { Button, Card, ErrorLine, Field, PageTitle } from '@/components/ui'
import { api } from '@/lib/api'


type Setup = {
  channels: { key: string; owner: string }[]
  links: { client: string; channel: string }[]
  clients: string[]
  owners: string[]
}
export function ChannelsPage() {
  const { user } = useOutletContext<Me>()
  const list = useQuery({
    queryKey: ['admin-channels', user.id],
    queryFn: () => api<Setup>('/admin/channels'),
    enabled: user.role === 'admin',
  })
  const [key, setKey] = useState('')
  const [owner, setOwner] = useState('')
  const [apps, setApps] = useState<string[]>([])
  const save = useMutation({
    mutationFn: () =>
      api('/admin/channels', {
        method: 'PUT',
        json: { key, owner, apps: [...new Set([owner, ...apps])] },
      }),
    onSuccess: () => list.refetch(),
  })
  if (user.role !== 'admin') return <ErrorLine>Accès réservé à l’administration.</ErrorLine>
  return (
    <>
      <PageTitle title="Canaux sociaux" label="Administration">
        Un canal partage les profils, les amis, les messages et les pièces jointes entre les applications sélectionnées. Les discussions s’ouvrent directement dans chaque application. Le service principal fournit les profils.
      </PageTitle>
      <Card>
        {list.data?.channels.map((c) => (
          <Button
            key={c.key}
            small
            onClick={() => {
              setKey(c.key)
              setOwner(c.owner)
              setApps(list.data.links.filter((l) => l.channel === c.key).map((l) => l.client))
            }}
          >
            {c.key}
          </Button>
        ))}
        <Button
          small
          onClick={() => {
            setKey('')
            setOwner('')
            setApps([])
          }}
        >
          Nouveau canal
        </Button>
        <form
          className="mt-5 grid gap-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (confirm('Partager le contenu complet de ce canal avec les applications cochées ?')) save.mutate()
          }}
        >
          <Field
            label="Clé du canal"
            placeholder="cle1"
            required
            pattern="[a-zA-Z0-9_\-]{1,48}"
            value={key}
            onChange={(e) => setKey(e.target.value)}
          />
          <label>
            Application qui fournit les profils
            <select className="ml-3 rounded bg-black p-2" required value={owner} onChange={(e) => setOwner(e.target.value)}>
              <option value="">Choisir</option>
              {list.data?.owners.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
          {list.data?.clients.map((c) => (
            <label key={c}>
              <input
                type="checkbox"
                disabled={c === owner}
                checked={c === owner || apps.includes(c)}
                onChange={(e) => setApps(e.target.checked ? [...apps, c] : apps.filter((a) => a !== c))}
              />{' '}
              {c}
            </label>
          ))}
          <Button type="submit" primary busy={save.isPending}>
            Enregistrer les applications
          </Button>
          {(list.error || save.error) && <ErrorLine>{(list.error ?? save.error)?.message}</ErrorLine>}
          {save.isSuccess && <p>Canal enregistré.</p>}
        </form>
      </Card>
    </>
  )
}
