import { readFileSync } from 'node:fs'
import { z } from 'zod'
import { ProgramId } from './protocol.ts'

// Exact versions with the digests the provider publishes, fixed when this
// package is released. A file without a digest is never downloaded.
const Entry = z.object({
  label: z.string(),
  maker: z.string(),
  version: z.string().regex(/^[\w.-]{1,40}$/),
  // Hosts the running program needs. Everything else stays unreachable.
  hosts: z.array(z.string().regex(/^[a-z0-9.-]+$/)).min(1),
  models: z.array(z.object({ id: z.string(), label: z.string() })),
  files: z.record(
    z.string(),
    z.object({
      url: z.url(),
      digest: z
        .string()
        .regex(/^(sha256:[0-9a-f]{64}|sha512:[0-9a-f]{128})$/)
        .nullable(),
      // file: the program itself. tgz: one program in an archive. npm: a
      // package whose bundle folder runs with the Node.js of this image.
      kind: z.enum(['file', 'tgz', 'npm']),
      entry: z.string().regex(/^[\w.-]+$/),
    }),
  ),
})
export type Entry = z.infer<typeof Entry>
const Catalog = z.record(ProgramId, Entry)

export const entryOf = (program: ProgramId) =>
  Catalog.parse(JSON.parse(readFileSync(process.env.CF_CATALOG ?? '/srv/catalog.json', 'utf8')))[program]
export const fileOf = (entry: Entry) => entry.files[`linux-${process.arch}`]
export const folderOf = (program: ProgramId, entry: Entry) => `/programs/${program}/${entry.version}`
export function pathOf(program: ProgramId, entry: Entry) {
  const file = fileOf(entry)
  return folderOf(program, entry) + (file?.kind === 'npm' ? '/bundle/' + file.entry : '/program')
}
