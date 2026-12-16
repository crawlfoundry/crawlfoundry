import { useSyncExternalStore } from 'react'
import { z } from 'zod'
import type { Dashboard } from '@crawlfoundry/contracts/audit'
import { PackageId, WorkspaceId, Version, Identity } from '@crawlfoundry/contracts/access'

// Only text the user typed in the sample editor. No server data, cookies,
// credentials, permissions or commands are recovered from browser storage.
const Draft = z.strictObject({
  workspaceId: WorkspaceId,
  task: PackageId,
  session: Identity.shape.session,
  access: Version.shape.accessRevision,
  value: z.string().min(1).max(150),
})
type Draft = z.infer<typeof Draft>
const key = 'cf.sample-edit'
const edits = new Map<string, Draft>()
const idFor = (workspaceId: string, task: string) => workspaceId + ':' + task
const listeners = new Set<() => void>()
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
function warn(event: BeforeUnloadEvent) {
  event.preventDefault()
  event.returnValue = true
}
function protect() {
  for (const listener of listeners) listener()
  if (edits.size) window.addEventListener('beforeunload', warn)
  else window.removeEventListener('beforeunload', warn)
}
try {
  const raw = sessionStorage.getItem(key)
  sessionStorage.removeItem(key)
  if (raw) {
    const { until, values } = z
      .strictObject({ until: z.number(), values: z.array(Draft).max(100) })
      .parse(JSON.parse(raw))
    if (until > Date.now()) for (const d of values) edits.set(idFor(d.workspaceId, d.task), d)
  }
} catch {
  edits.clear()
}

export function keepAuthorizedDrafts(data?: Dashboard) {
  for (const [id, edit] of edits) {
    if (
      data?.identity.session !== edit.session ||
      !data.sites.some(
        (s) => s.workspaceId === edit.workspaceId && s.canStart && s.accessRevision === edit.access,
      )
    )
      edits.delete(id)
  }
  protect()
}
export function useDraftValue(workspaceId: string, task?: string) {
  return useSyncExternalStore(subscribe, () => (task ? edits.get(idFor(workspaceId, task)) : undefined))
}
// A late acknowledgement must never clear a newer edit, even with identical text.
export function discard(edit: Draft) {
  const id = idFor(edit.workspaceId, edit.task)
  if (edits.get(id) !== edit) return
  edits.delete(id)
  protect()
}
export function remember(edit: Draft) {
  const id = idFor(edit.workspaceId, edit.task)
  if (edit.value) edits.set(id, edit)
  else edits.delete(id)
  protect()
}
export function reloadPage() {
  if (edits.size) {
    // The new shell takes this once, then waits for a new authorized dashboard.
    try {
      sessionStorage.setItem(
        key,
        JSON.stringify({ until: Date.now() + 60_000, values: Array.from(edits.values()) }),
      )
      window.removeEventListener('beforeunload', warn)
    } catch {
      /* The browser still warns before discarding an edit. */
    }
  }
  window.location.reload()
}
