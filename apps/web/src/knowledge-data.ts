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

// Read only plain UTF-8 text. The user can inspect and edit it before anything is sent.
export async function readKnowledgeFile(file: File) {
  if (file.size > 600000 || !/\.(txt|md)$/i.test(file.name)) return undefined
  const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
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
