import type { z } from 'zod'
import { instant, type Missing } from '@crawlfoundry/contracts/agent/common'
import type { Deleted, FileReady, Restored } from '@crawlfoundry/contracts/agent/items'
import type { ExportFile } from '@crawlfoundry/contracts/exports'
import type { TrashEntry } from '@crawlfoundry/contracts/trash'
import { addresses, exportService, exportSources, Fault, trashService } from '../index.ts'
import type { Call } from './registry.ts'

// The same three steps for the REST paths of every area. The tools items_delete,
// items_restore and exports_create use the same services.
export async function toTrash(
  { db, actor, site }: Call,
  kind: string,
  id: string,
): Promise<z.infer<typeof Deleted>> {
  const [entry] = await trashService(db).put(actor, site.id, { kind, items: [id] })
  if (!entry) throw new Fault('not_found')
  const { item, label, expiresAt } = entry
  return { id: item, trashId: entry.id, kind, label, restorableUntil: instant(expiresAt) }
}
// By the ID of the thing itself, so nobody has to look up the entry of the trash.
export async function fromTrash(
  { db, actor, site }: Call,
  kind: string,
  id: string,
  // For things the trash knows under another name.
  is = (entry: TrashEntry) => entry.item === id.toLowerCase(),
): Promise<z.infer<typeof Restored>> {
  const trash = trashService(db)
  let cursor: string | undefined
  do {
    const page = await trash.list(actor, site.id, {
      kinds: [kind],
      limit: 200,
      ...(cursor && { cursor }),
    })
    const entry = page.items.find(is)
    if (entry) {
      await trash.restore(actor, site.id, { ids: [entry.id] })
      return { id: entry.item, kind, label: entry.label }
    }
    cursor = page.nextCursor ?? undefined
  } while (cursor)
  throw new Fault('not_found')
}
export function fileReady(file: ExportFile, url: string): z.infer<typeof FileReady> {
  const { id, name, format, rows, bytes, expiresAt, missingLists } = file
  return {
    ...{ id, name, format, rows, bytes, url },
    expiresAt: instant(expiresAt),
    ...(missingLists && { missingLists }),
  }
}
export async function asFile(
  { db, actor, site, origin }: Call,
  kind: string,
  format: ExportFile['format'] = 'csv',
  filter: Record<string, unknown> = {},
  missing?: (reason: Missing['reason']) => void,
): Promise<z.infer<typeof FileReady>> {
  const file = await exportService(db, exportSources(db), missing).create(actor, site.id, {
    kind,
    format,
    filter,
  })
  return fileReady(file, addresses.appUrl(origin, `/api/v1/sites/${site.id}/exports/${file.id}`))
}

export async function measurementFile(
  call: Call,
  kind: string,
  format?: ExportFile['format'],
  filter?: Record<string, unknown>,
) {
  const missing: Missing[] = []
  const data = await asFile(call, kind, format, filter, (reason) => {
    missing.push({ fields: ['rows'], reason })
  })
  return { data, missing }
}
