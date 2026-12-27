import type { Statement, StatementKey } from '@crawlfoundry/contracts/website-knowledge'

// Confirming hundreds of statements goes in parts, because the server takes a hundred at a time
// and takes each part as a whole. One statement that somebody changed in the meantime must not
// keep the others waiting, so a refused part is halved until only that one is left.
export type Confirmation = StatementKey & { action: 'confirm'; replace?: StatementKey }
export const partSize = 100

export const plainKey = ({ id, field, version }: StatementKey): StatementKey => ({ id, field, version })

// Fields of the company profile share one version, so whoever replaces one goes into the first part.
// Two new statements for the same old one are a choice, and that is left to a person.
export function confirmations(rows: Statement[], canManage: boolean) {
  const items: Confirmation[] = []
  const replaced = new Map<string, number>()
  for (const { previous } of rows) {
    if (!previous) continue
    const key = previous.id + (previous.field ?? '')
    replaced.set(key, (replaced.get(key) ?? 0) + 1)
  }
  let choice = 0
  let managers = 0
  const profile = (row: Statement) => Number(!!row.previous?.field)
  for (const row of rows.toSorted((a, b) => profile(b) - profile(a))) {
    const { previous } = row
    const old = previous && previous.id + (previous.field ?? '')
    if (previous?.field && !canManage) managers++
    else if (old && (replaced.get(old) ?? 0) > 1) choice++
    else {
      items.push({
        ...plainKey(row),
        action: 'confirm',
        ...(previous && { replace: plainKey(previous) }),
      })
    }
  }
  return { items, choice, managers }
}

// Calls back with the number of confirmed ones. Returns how many the server refused.
// Any other failure ends it. What was confirmed until then stays confirmed.
export async function inParts(
  items: Confirmation[],
  send: (part: Confirmation[]) => Promise<unknown>,
  refused: (error: unknown) => boolean,
  confirmed: (count: number) => void,
) {
  const parts: Confirmation[][] = []
  for (let at = 0; at < items.length; at += partSize) parts.push(items.slice(at, at + partSize))
  let left = 0
  for (let part = parts.shift(); part; part = parts.shift()) {
    try {
      await send(part)
      confirmed(part.length)
    } catch (error) {
      if (!refused(error)) throw error
      if (part.length === 1) left++
      else {
        const half = Math.ceil(part.length / 2)
        parts.unshift(part.slice(0, half), part.slice(half))
      }
    }
  }
  return left
}

// What runs in the background, per website. It goes on while the person looks at another page.
export type Bulk = {
  state: 'running' | 'done' | 'stopped'
  total: number
  done: number
  // Still open: changed in the meantime, a second one for the same old statement, and those
  // that only a manager may confirm.
  changed: number
  choice: number
  managers: number
}
const running = new Map<string, Bulk>()
const listeners = new Set<() => void>()
export const bulks = {
  get: (site: string) => running.get(site),
  set: (site: string, bulk: Bulk | undefined) => {
    if (bulk) running.set(site, bulk)
    else running.delete(site)
    for (const tell of listeners) tell()
  },
  subscribe: (listener: () => void) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
}
