import { fileURLToPath } from 'node:url'
import { type FileRead, importBytes } from './document-text.ts'
import { Fault } from './fault.ts'
import { fileProcess, type FileScope } from './file-process.ts'

export async function readDocument(
  name: string,
  bytes: Uint8Array,
  signal?: AbortSignal,
  scope?: FileScope,
): Promise<FileRead> {
  if (bytes.byteLength > importBytes) throw new Fault('too_large')
  const url = new URL(
    import.meta.url.endsWith('.ts') ? './read-document.ts' : './read-document.mjs',
    import.meta.url,
  )
  const kind = /\.(?:txt|md|markdown)$/i.test(name) ? 'plain' : 'binary'
  const output = await fileProcess([fileURLToPath(url), kind], bytes, 2_500_000, {
    signal,
    ...(scope && { scope }),
  })
  try {
    const value = JSON.parse(output) as FileRead
    if (value.ok === true && typeof value.text === 'string') return value
    if (
      value.ok === false &&
      ['unsupported', 'unreadable', 'encrypted', 'no_text'].includes(value.reason)
    )
      return value
  } catch {
    // An incomplete response is a service failure.
  }
  throw new Fault('unavailable')
}
