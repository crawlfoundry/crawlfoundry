import { DocumentTitle, Note, type Profile, type Stored } from '@crawlfoundry/contracts/documents'

export type Entry = Stored & { body: Profile | Note }
export type NoteEntry = Stored & { body: Note }

export function noteTags(value: string) {
  const tags = value
    .split(/\r?\n/)
    .map((tag) => tag.trim())
    .filter(Boolean)
  const parsed = Note.shape.tags.safeParse(tags)
  if (!parsed.success || new Set(tags.map((tag) => tag.normalize().toLowerCase())).size !== tags.length)
    return undefined
  return parsed.data
}

export function knowledgeFileKind(file: File) {
  if (file.size > 5_000_000) return 'kxFileBig'
  if (!file.size) return 'knSourceNoText'
  if (/\.(pdf|docx)$/i.test(file.name)) return 'document'
  if (/\.(txt|md)$/i.test(file.name)) return 'text'
  return 'knSourceUnsupported'
}

// Read only plain text in UTF-8, or in UTF-16 as Windows marks it. The user can inspect and edit it before anything is sent.
export async function readKnowledgeFile(file: File) {
  if (file.size > 600000 || knowledgeFileKind(file) !== 'text') return undefined
  const data = await file.arrayBuffer()
  const mark = [...new Uint8Array(data.slice(0, 2))].join()
  const encoding = { '255,254': 'utf-16le', '254,255': 'utf-16be' }[mark] ?? 'utf-8'
  const text = new TextDecoder(encoding, { fatal: true }).decode(data)
  const content = Note.shape.content.safeParse(text)
  if (!content.success) return undefined
  const name = file.name.split(/[/\\]/).at(-1) ?? ''
  return {
    content: content.data,
    title: DocumentTitle.safeParse(name.replace(/\.[^.]+$/, '')).data ?? '',
    origin: Note.shape.origin.safeParse(name).data ?? null,
  }
}

export function profileTitle(brand: string, previous?: Stored) {
  // Preserve a separately supplied title when changing the brand name.
  return previous?.body.kind === 'profile' && previous.title !== previous.body.brand
    ? previous.title
    : brand
}
