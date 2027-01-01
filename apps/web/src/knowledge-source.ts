import { recoverable } from './text-drafts.ts'
import { useTexts } from './use-text-draft.ts'
import { useEffect, useRef, useState } from 'react'
import { hc } from 'hono/client'
import type { z } from 'zod'
import { SourceText, type SourceInput, type SourceReason } from '@crawlfoundry/contracts/agent/knowledge'
import type { DocumentApi } from '@crawlfoundry/server/documents'
import { errorLabel, read, RequestError } from './api.ts'
import { usePage } from './context.ts'
import { knowledgeFileKind, readKnowledgeFile } from './knowledge-data.ts'
import type { Label } from './messages.ts'

// One page or one file, read into text by the server. Nothing is stored before the person agrees.
export const sourceTypes = '.pdf,.docx,.txt,.md'
export type Source = z.input<typeof SourceInput>
export type Way = 'address' | 'file' | 'text' | 'website'
export type Found = { title: string; content: string; origin: string; own: boolean; from: Way }
export type Draft = { url: string; title: string; content: string; found?: Found | undefined }

// What somebody typed stays per website while they look at a statement or another page. It belongs
// to their session, so the next person to sign in never sees it.
export function useDraftKey() {
  const { data, site } = usePage()
  return data.identity.session + ' ' + site.workspaceId
}
const drafts = new Map<string, Draft>()
export function useDraft() {
  const key = useDraftKey()
  const texts = useTexts()
  const content = texts.field('material')
  const title = texts.field('material', 'title')
  const [draft, set] = useState<Draft>(
    () =>
      drafts.get(key) ?? {
        url: '',
        title: title.read() ?? '',
        content: content.read() ?? '',
      },
  )
  const change = (next: Partial<Draft>) => {
    const all = { ...(drafts.get(key) ?? draft), ...next }
    if (next.content !== undefined) content.write(next.content)
    if (next.title !== undefined) title.write(next.title)
    if (next.found) content.write(next.found.content)
    if ('found' in next && !next.found) content.write(all.content)
    if (
      [all.title, all.content, all.url, all.found?.title, all.found?.content, all.found?.origin].every(
        (value) => !value || recoverable(value),
      )
    )
      drafts.set(key, all)
    else drafts.delete(key)
    set(all)
  }
  return [draft, change] as const
}

export function useReadSource() {
  const { data, site } = usePage()
  const headers = { 'X-Crawl-Session': data.identity.session, 'X-Crawl-Access': site.accessRevision }
  const route = hc<DocumentApi>('/', { headers }).api.v1.workspaces[':workspaceId'].documents
  const param = { workspaceId: site.workspaceId }
  return (json: Source, signal: AbortSignal) =>
    read(route['read-source'].$post({ param, json }, { init: { signal } }), SourceText)
}

export const encode = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () =>
      resolve(typeof reader.result === 'string' ? (reader.result.split(',')[1] ?? '') : '')
    reader.onerror = () => reject(new RequestError('invalid_request'))
    reader.readAsDataURL(file)
  })

export function useKnowledgeFile() {
  const source = useReadSource()
  const { busy, run, stop, error } = useStoppable()
  const [invalid, warn] = useState<Label>()
  const load = (file: File, done: (value: Omit<Found, 'own' | 'from'>) => void) => {
    if (busy) return
    const kind = knowledgeFileKind(file)
    if (kind !== 'document' && kind !== 'text') return warn(kind)
    warn(undefined)
    const name = (file.name.split(/[/\\]/).at(-1) ?? '').slice(-200).toWellFormed()
    if (kind === 'document')
      return run(async (signal) => source({ name, base64: await encode(file) }, signal), done)
    run(
      () => readKnowledgeFile(file).catch(() => undefined),
      (value) => {
        if (!value) return warn('knFileError')
        done({ ...value, origin: value.origin ?? name })
      },
    )
  }
  const problem = invalid ?? (error !== undefined ? sourceProblem(error, true).text : undefined)
  return { busy, stop, load, problem }
}

const bare = (host: string) => host.replace(/^www\./, '')
const hostOf = (address: string) => bare(URL.parse(address)?.hostname ?? '')
export const isOwn = (address: string, domain: string) => hostOf(address) === bare(domain)
// A person types a whole address, one without https:// or only the path of an own page.
export function fullAddress(typed: string, domain: string) {
  const text = typed.trim()
  if (!text || /\s/.test(text)) return undefined
  const address = text.startsWith('/')
    ? 'https://' + domain + text
    : /^https?:\/\//i.test(text)
      ? text
      : 'https://' + text
  return hostOf(address).includes('.') ? address : undefined
}

// A request that takes a while. The person can stop it, and leaving the page stops it as well.
export function useStoppable() {
  const { feed } = usePage()
  const [state, set] = useState<{ busy: boolean; error?: unknown }>({ busy: false })
  const own = useRef<AbortController>(undefined)
  useEffect(() => () => own.current?.abort(), [])
  function stop() {
    own.current?.abort()
    set({ busy: false })
  }
  function run<T>(load: (signal: AbortSignal) => Promise<T>, done: (value: T) => void) {
    own.current?.abort()
    const { signal } = (own.current = new AbortController())
    set({ busy: true })
    load(signal)
      .then((value) => {
        if (signal.aborted) return
        set({ busy: false })
        done(value)
      })
      .catch((error: unknown) => {
        if (signal.aborted) return
        set({ busy: false, error })
        if (
          error instanceof RequestError &&
          ['unauthorized', 'forbidden', 'not_found'].includes(error.code)
        )
          feed.restart()
      })
  }
  return { ...state, run, stop, fail: (error: unknown) => set({ busy: false, error }) }
}

const files = {
  encrypted: 'knSourceEncrypted',
  no_text: 'knSourceNoText',
  unreadable: 'knSourceUnreadable',
  unsupported: 'knSourceUnsupported',
} as const satisfies Record<SourceReason, Label>
// Why a page or a file gave no text, and whether another try can help.
export function sourceProblem(error: unknown, file = false): { text: Label; again: boolean } {
  if (!(error instanceof RequestError)) return { text: errorLabel(error), again: true }
  const { code, crawlerMissing, fields } = error
  const [field] = fields
  if (field?.path === 'file')
    return { text: files[field.issue as SourceReason] ?? files.unreadable, again: false }
  if (field?.path === 'url' && field.issue === 'no_readable_text')
    return { text: 'cmNoPageText', again: false }
  if (field?.path === 'url' && code !== 'unavailable') return { text: 'kxAddressBad', again: false }
  if (crawlerMissing) return { text: 'kxNoReader', again: false }
  if (code === 'too_large') return { text: 'kxSourceLong', again: false }
  if (code === 'rate_limited') return { text: 'kxSourceWait', again: true }
  if (code === 'unavailable') return { text: file ? 'kxFileSilent' : 'kxPageSilent', again: !file }
  return { text: errorLabel(error), again: error.retry === 'now' }
}
