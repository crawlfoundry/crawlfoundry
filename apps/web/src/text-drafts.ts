import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'

type Site = Pick<WorkspaceOverview, 'workspaceId' | 'organizationId' | 'accessRevision' | 'canStart'>
type Field = 'task' | 'instruction' | 'note' | 'material' | 'company' | 'goals' | 'chat'

// Never copy credentials, verification codes or opaque tokens into a recoverable draft.
export function recoverable(text: string) {
  return !/(?:passw(?:or[dt]|örter)|kennw(?:ort|örter)|schlüssel|schluessel|secret|token|bearer|api[ _-]?key|private key|\b(?:pin|otp|code)\b|[a-z]+code\b|\d{4,}|[\w+/_=-]{24,}|@\S+|https?:\/\/\S*[?#])/iu.test(
    text,
  )
}

export function textStore() {
  const values = new Map<string, string>()
  function field(kind: Field, target = '') {
    const key = kind + ':' + target
    return {
      read: () => values.get(key),
      write: (value: string) => {
        if (value && recoverable(value)) values.set(key, value)
        else values.delete(key)
      },
      clear: () => values.delete(key),
    }
  }
  return { field, clear: () => values.clear() }
}

const scopes = new Map<string, ReturnType<typeof textStore>>()
const keyOf = (person: string, site: Site) =>
  JSON.stringify([person, site.organizationId, site.workspaceId, site.accessRevision])

// Only an authenticated dashboard can reattach the tab's drafts after sign-in.
export function authorizeTexts(person: string, sites: readonly Site[]) {
  const allowed = new Set(sites.filter((site) => site.canStart).map((site) => keyOf(person, site)))
  for (const [key, store] of scopes) {
    if (allowed.has(key)) continue
    store.clear()
    scopes.delete(key)
  }
  for (const key of allowed) if (!scopes.has(key)) scopes.set(key, textStore())
}
export const textsFor = (person: string, site: Site) => scopes.get(keyOf(person, site)) ?? textStore()
