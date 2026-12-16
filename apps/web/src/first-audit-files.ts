import { ExportPath, SiteImport, exportBytes } from '@crawlfoundry/contracts/audit'
import type { ProofValue } from '@crawlfoundry/contracts/evidence'
import type { firstAuditMessages } from './first-audit-messages.ts'

type Preview = {
  status: 'ready'
  pages: { path: string; bytes: number }[]
  ignored: number
  bytes: number
}
type SelectionError = {
  status: 'invalid'
  code: keyof typeof firstAuditMessages | 'badExport'
  args?: Record<string, string | number>
}
export type Selection = Preview | SelectionError | { status: 'empty' | 'reading' }

function issue(code: SelectionError['code'], args?: SelectionError['args']): SelectionError {
  return { status: 'invalid', code, ...(args && { args }) }
}

export type ExportIndex = { status: 'indexed'; pages: [string, File][]; ignored: number }
export type ExportSelection = Pick<SiteImport, 'files' | 'subset'>

export function recheckProblem(files: ExportSelection, before: Pick<ProofValue, 'path' | 'coverage'>) {
  if (!files.files.some((file) => file.path === before.path)) return 'faWrongPath'
  if (files.subset && before.coverage === 'complete') return 'faCompleteRequired'
  return undefined
}

// No file content is read here. Only approved public paths and sizes can
// appear in the selection screen, never a rejected path or source markup.
export function indexExport(files: File[], folder: boolean): ExportIndex | SelectionError {
  const pages = files.filter(({ name }) => name.endsWith('.html'))
  if (!folder && (pages.length !== 1 || files.length !== 1)) return issue('faSingle')
  if (!pages.length) return issue('faNoHtml')

  const selected = new Map<string, File>()
  for (const file of pages) {
    let path = '/'
    if (folder) {
      if (!file.webkitRelativePath) return issue('faNoFolder')
      const parts = file.webkitRelativePath.split('/').slice(1)
      if (!parts.length || parts.some((p) => !p || p.includes('\\') || !p.isWellFormed()))
        return issue('faPath')
      if (parts.some((p) => p.startsWith('.'))) return issue('faHidden')
      if (parts.some((p) => p.includes(' '))) return issue('faSpaces')
      path =
        '/' +
        parts
          .map(encodeURIComponent)
          .join('/')
          .replace(/(^|\/)index\.html$/, '$1')
      if (!ExportPath.safeParse(path).success) return issue('faPath')
    }
    if (selected.has(path)) return issue('faDuplicate')
    selected.set(path, file)
  }
  if (!selected.has('/')) return issue('faNoHome')
  const sorted = Array.from(selected).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return { status: 'indexed', pages: sorted, ignored: files.length - pages.length }
}

// Comma-separated public paths. A single trailing star stands for the
// remainder of the path. Do not construct regular expressions from input.
function patterns(input: string) {
  const values = input
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean)
  if (values.some((value) => !/^\/(?!\/)[\p{L}\p{M}\p{N}._~/-]*\*?$/u.test(value))) return
  return values.map((value) =>
    value.endsWith('*')
      ? (path: string) => path.startsWith(value.slice(0, -1))
      : (path: string) => path === value,
  )
}

export function matchPages(index: ExportIndex, include: string, exclude: string) {
  const allow = patterns(include),
    deny = patterns(exclude)
  if (!allow || !deny) return
  return index.pages.filter(([path]) => {
    if (path === '/') return true
    const name = decodeURIComponent(path)
    return (
      (!allow.length || allow.some((matches) => matches(name))) && !deny.some((matches) => matches(name))
    )
  })
}

export async function prepareExport(
  input: File[] | ExportIndex,
  folder: boolean,
  options: Pick<SiteImport, 'pageLimit' | 'packageId'>,
  signal?: AbortSignal,
  paths?: ReadonlySet<string>,
): Promise<SelectionError | ({ status: 'ready'; preview: Preview } & ExportSelection)> {
  signal?.throwIfAborted()
  const index = Array.isArray(input) ? indexExport(input, folder) : input
  if (index.status === 'invalid') return index
  const selected = paths ? index.pages.filter(([path]) => paths.has(path)) : index.pages
  if (paths && !paths.has('/')) return issue('faNoHome')
  if (paths && paths.size !== selected.length) return issue('faPath')
  if (selected.length > options.pageLimit)
    return issue('faTooMany', { count: selected.length, limit: options.pageLimit })
  let bytes = 0
  for (const [path, file] of selected) {
    if (!file.size) return issue('faEmpty', { path: decodeURIComponent(path) })
    if (file.size > 524288) return issue('faLarge', { path: decodeURIComponent(path) })
    bytes += file.size
    if (bytes > exportBytes) return issue('faTotal')
  }
  const preview: Preview = { status: 'ready', pages: [], ignored: index.ignored, bytes }
  const contents: SiteImport['files'] = []
  const decoder = new TextDecoder('utf-8', { fatal: true })
  for (const [path, file] of selected) {
    signal?.throwIfAborted()
    const display = decodeURIComponent(path)
    let data: ArrayBuffer
    try {
      data = await file.arrayBuffer()
    } catch {
      return issue('faRead', { path: display })
    }
    signal?.throwIfAborted()
    let html: string
    try {
      html = decoder.decode(data)
    } catch {
      return issue('faEncoding', { path: display })
    }
    if (!html) return issue('faEmpty', { path: display })
    if (html.includes('\0')) return issue('faEncoding', { path: display })
    contents.push({ path, html })
    preview.pages.push({ path: display, bytes: file.size })
  }

  const subset = selected.length !== index.pages.length
  const body = { ...options, mode: 'export', files: contents, ...(subset && { subset: true }) }
  const request = SiteImport.safeParse(body)
  if (!request.success) {
    // JSON escaping can exceed the wire limit even for smaller source files.
    return issue(
      new TextEncoder().encode(JSON.stringify(body)).length > exportBytes ? 'faTotal' : 'badExport',
    )
  }
  return { status: 'ready', preview, files: request.data.files, ...(subset && { subset: true }) }
}
