import { constants, inflateSync } from 'node:zlib'
import { foldWhitespace } from '@crawlfoundry/contracts/whitespace'
import { Fault } from './fault.ts'

// The text of a PDF, page by page in reading order of the file. No scripts, no images, no
// attachments and no decryption. Every step is bounded, because the file is foreign.
// A PDF without a text layer (a scan) has nothing to read here.

// work: characters looked at, however often a file points at the same place.
const budget = {
  ...{ inflated: 20_000_000, work: 60_000_000, steps: 3_000_000, letters: 200_000 },
  ...{ objects: 200_000, pages: 1000, depth: 40, chars: 400_000, string: 20_000 },
}

type Item = { dict: string; from?: number; to?: number; bytes?: Buffer | null }
type Font = { wide: boolean; map: Map<number, string> | null; names: Map<number, string> }

const ref = /^\s*(\d{1,10})\s+\d{1,10}\s+R\b/
// Letters of simple fonts with their own encoding. A single letter names itself.
const glyphs: Record<string, string> = {
  ...{ space: ' ', hyphen: '-', period: '.', comma: ',', colon: ':', semicolon: ';', slash: '/' },
  ...{ zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7' },
  ...{ eight: '8', nine: '9', parenleft: '(', parenright: ')', quotesingle: "'", quotedbl: '"' },
  ...{ quoteright: '’', quoteleft: '‘', quotedblleft: '“', quotedblright: '”', quotedblbase: '„' },
  ...{ endash: '–', emdash: '—', bullet: '•', ellipsis: '…', percent: '%', ampersand: '&', at: '@' },
  ...{ plus: '+', equal: '=', question: '?', exclam: '!', underscore: '_', Euro: '€', section: '§' },
  ...{ adieresis: 'ä', odieresis: 'ö', udieresis: 'ü', Adieresis: 'Ä', Odieresis: 'Ö' },
  ...{ Udieresis: 'Ü', germandbls: 'ß', eacute: 'é', egrave: 'è', agrave: 'à', ccedilla: 'ç' },
  ...{ fi: 'fi', fl: 'fl', ff: 'ff', ffi: 'ffi', ffl: 'ffl', degree: '°', copyright: '©' },
}
const cp1252 = new TextDecoder('windows-1252')
const latin = Array.from({ length: 256 }, (_, code) => cp1252.decode(Uint8Array.of(code)))

class Reader {
  readonly source: string
  readonly items = new Map<number, Item>()
  readonly fonts = new Map<string, Font>()
  private readonly tables = new Map<Item, Font['map']>()
  readonly data: Buffer
  left = budget.inflated
  steps = budget.steps
  letters = budget.letters
  private work = budget.work
  private objects = budget.objects
  private count(amount: number) {
    if ((this.objects -= amount) < 0) throw new Fault('too_large')
  }
  constructor(data: Buffer) {
    this.data = data
    this.source = data.toString('latin1')
    this.collect()
  }
  // Later definitions of an object replace earlier ones, as in an updated file.
  private collect() {
    const start = /(\d{1,8})\s+\d{1,5}\s+obj\b/g
    const packed: Item[] = []
    for (let match = start.exec(this.source); match; match = start.exec(this.source)) {
      this.count(1)
      const begin = start.lastIndex
      let end = this.source.indexOf('endobj', begin)
      if (end < 0) end = this.source.length
      const stream = /\bstream\r?\n/g
      stream.lastIndex = begin
      const head = stream.exec(this.source.slice(0, Math.min(end, begin + 20_000)))
      const item: Item = { dict: this.source.slice(begin, head ? head.index : end) }
      if (head) {
        item.from = stream.lastIndex
        const length = Number(/\/Length\s+(\d{1,10})\b(?!\s+\d{1,10}\s+R)/.exec(item.dict)?.[1] ?? NaN)
        const known = item.from + length
        item.to = /^\s*endstream/.test(this.source.slice(known, known + 20))
          ? known
          : this.source.indexOf('endstream', item.from)
        if (item.to < 0) item.to = this.source.length
        // Bytes of a stream can look like the end of its object.
        end = Math.max(end, item.to)
        if (/\/Type\s*\/ObjStm\b/.test(item.dict)) packed.push(item)
      }
      this.items.set(Number(match[1]), item)
      start.lastIndex = end
    }
    for (const item of packed) {
      const added: number[] = []
      if (!this.unpack(item, added)) for (const id of added) this.items.delete(id)
    }
  }
  private unpack(item: Item, added: number[]) {
    const text = this.decoded(item)
    const first = Number(this.value(item.dict, 'First'))
    const count = Number(this.value(item.dict, 'N'))
    if (!Number.isSafeInteger(first) || !Number.isSafeInteger(count)) return false
    if (!text || !(first > 0 && first < text.length) || !(count > 0)) return false
    this.count(count)
    // Read the index incrementally. Every object ends where the next one starts.
    const header = text.slice(0, first)
    const pair = /\s*(\d{1,10})\s+(\d{1,10})(?=\s|$)/y
    let id = 0
    let start = first
    for (let i = 0; i <= count; i++) {
      const entry = i < count ? pair.exec(header) : null
      if (i < count && !entry) return false
      const end = entry ? first + Number(entry[2]) : text.length
      if (entry && end >= text.length) return false
      if (i > 0) {
        if (end <= start) return false
        if (--this.steps < 0) throw new Fault('too_large')
        this.spend(end - start)
        if (!this.items.has(id)) {
          this.items.set(id, { dict: text.slice(start, end) })
          added.push(id)
        }
      }
      if (entry) {
        id = Number(entry[1])
        start = end
      }
    }
    return !header.slice(pair.lastIndex).trim()
  }
  catalog() {
    let found: Item | undefined
    for (const item of this.items.values()) {
      this.spend(item.dict.length)
      if (/\/Type\s*\/Catalog\b/.test(item.dict)) found = item
    }
    return found
  }
  spend(size: number) {
    if ((this.work -= size) < 0) throw new Fault('too_large')
  }
  decoded(item: Item | undefined) {
    const bytes = item && this.stream(item)
    if (!bytes) return undefined
    this.spend(bytes.length)
    return bytes.toString('latin1')
  }
  private stream(item: Item) {
    if (item.bytes !== undefined || item.from === undefined) return item.bytes
    item.bytes = null
    this.spend(item.dict.length)
    const raw = this.data.subarray(item.from, item.to)
    const filter = /\/Filter\b\s*/.exec(item.dict)
    if (!filter) return (item.bytes = raw)
    const value = item.dict.slice(filter.index + filter[0].length)
    if (!/^(?:\/Fl(?:ateDecode)?\b|\[\s*\/Fl(?:ateDecode)?\s*\])/.test(value)) return undefined
    if (this.left <= 0) throw new Fault('too_large')
    try {
      const bytes = inflateSync(raw, {
        maxOutputLength: this.left,
        finishFlush: constants.Z_SYNC_FLUSH,
      })
      this.left -= bytes.length
      return (item.bytes = bytes)
    } catch (error) {
      // An unsuccessful inflate can consume the whole remaining allowance.
      this.spend(this.left)
      if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') throw new Fault('too_large')
      return undefined
    }
  }
  // The text of a key: a dictionary, an array, a reference or a simple value.
  value(dict: string, key: string): string | undefined {
    this.spend(dict.length)
    const at = new RegExp(`/${key}(?![\\w.-])`).exec(dict)
    if (!at) return undefined
    const rest = dict.slice(at.index + at[0].length).trimStart()
    const [open, close] = rest.startsWith('<<') ? ['<<', '>>'] : rest.startsWith('[') ? ['[', ']'] : []
    if (!open || !close) return ref.exec(rest)?.[0] ?? /^\/?[^\s/<>[\]()]+/.exec(rest)?.[0]
    let depth = 0
    for (let i = 0; i < rest.length; i++) {
      if (rest.startsWith(open, i)) {
        depth++
        i += open.length - 1
      } else if (rest.startsWith(close, i)) {
        depth--
        i += close.length - 1
        if (!depth) return rest.slice(0, i + 1)
      }
    }
    return undefined
  }
  resolve(value: string | undefined): Item | undefined {
    if (value === undefined) return undefined
    const id = ref.exec(value)?.[1]
    return id === undefined ? { dict: value } : this.items.get(Number(id))
  }
  dict(from: string | undefined, key: string) {
    return from === undefined ? undefined : this.resolve(this.value(from, key))?.dict
  }
  font(value: string): Font {
    const known = this.fonts.get(value)
    if (known) return known
    const dict = this.resolve(value)?.dict ?? ''
    const cmap = this.resolve(this.value(dict, 'ToUnicode'))
    const wide = /\/Subtype\s*\/Type0\b/.test(dict)
    const names = new Map<number, string>()
    let code = 0
    for (const [part] of (this.value(this.dict(dict, 'Encoding') ?? '', 'Differences') ?? '').matchAll(
      /\d{1,10}|\/[\w.]+/g,
    ))
      if (part.startsWith('/')) {
        if (code >= 256) continue
        const name = part.slice(1)
        const letter =
          (Object.hasOwn(glyphs, name) ? glyphs[name] : undefined) ??
          (name.length === 1
            ? name
            : /^uni[0-9A-F]{4}$/.test(name)
              ? String.fromCharCode(parseInt(name.slice(3), 16))
              : undefined)
        if (letter) names.set(code, letter)
        code++
      } else code = Number(part)
    const font = { wide, map: cmap ? this.table(cmap) : null, names }
    this.fonts.set(value, font)
    return font
  }
  private table(cmap: Item) {
    const known = this.tables.get(cmap)
    if (known !== undefined) return known
    const text = this.decoded(cmap)
    const map = text ? unicodeMap(text, this) : null
    this.tables.set(cmap, map)
    return map
  }
}

const utf16 = (hex: string) => {
  let out = ''
  for (let i = 0; i + 4 <= hex.length && i < 64; i += 4)
    out += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16))
  return out
}
function* sections(text: string, name: string) {
  for (let from = text.indexOf('begin' + name); from >= 0; from = text.indexOf('begin' + name, from)) {
    const end = text.indexOf('end' + name, from)
    if (end < 0) return
    yield text.slice(from + name.length + 5, end)
    from = end
  }
}
function unicodeMap(text: string, left: { letters: number }) {
  const map = new Map<number, string>()
  const clean = (hex: string) => foldWhitespace(hex, 'hex')
  for (const body of sections(text, 'bfchar'))
    for (const [, code, target] of body.matchAll(/<([\da-fA-F\s]+)>\s*<([\da-fA-F\s]+)>/g))
      if (--left.letters > 0) map.set(parseInt(clean(code!), 16), utf16(clean(target!)))
  for (const body of sections(text, 'bfrange'))
    for (const [, from, to, target, list] of body.matchAll(
      /<([\da-fA-F]+)>\s*<([\da-fA-F]+)>\s*(?:<([\da-fA-F\s]+)>|\[([^\][]*)\])/g,
    )) {
      const [first, last] = [parseInt(from!, 16), parseInt(to!, 16)]
      const named = [...(list ?? '').matchAll(/<([\da-fA-F\s]+)>/g)].map(([, hex]) => utf16(clean(hex!)))
      const start = target && utf16(clean(target))
      for (let code = first; code <= last && --left.letters > 0; code++) {
        const step = code - first
        const letter = start
          ? start.slice(0, -1) + String.fromCharCode(start.charCodeAt(start.length - 1) + step)
          : named[step]
        if (letter) map.set(code, letter)
      }
    }
  return map
}
function decode(raw: string, font: Font | undefined) {
  if (!font) return ''
  let out = ''
  // A wide font without its table cannot be read. Guessing would invent words.
  if (font.wide && !font.map) return ''
  const step = font.wide ? 2 : 1
  for (let i = 0; i + step <= Math.min(raw.length, budget.string); i += step) {
    const code = step === 2 ? raw.charCodeAt(i) * 256 + raw.charCodeAt(i + 1) : raw.charCodeAt(i)
    out += font.map?.get(code) ?? font.names.get(code) ?? (font.wide ? '' : (latin[code] ?? ''))
  }
  return out
}

// Tokens of a content stream: strings are marked with a leading "(".
function* tokens(text: string): Generator<string> {
  const plain = /[^\s()<>[\]{}/%]+/y
  for (let i = 0; i < text.length;) {
    const char = text[i]!
    if (char === '%') {
      const end = text.slice(i, i + 2000).search(/[\r\n]/)
      i = end < 0 ? i + 2000 : i + end
    } else if (char === '(') {
      let [out, depth] = ['(', 1]
      for (i++; i < text.length && depth; i++) {
        const next = text[i]!
        if (next === '\\') {
          if (out.length > budget.string) {
            i++
            continue
          }
          const octal = /^[0-7]{1,3}/.exec(text.slice(i + 1, i + 4))?.[0]
          if (octal) {
            out += String.fromCharCode(parseInt(octal, 8) & 255)
            i += octal.length
          } else {
            const escaped = text[++i] ?? ''
            out +=
              { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '\n': '', '\r': '' }[escaped] ?? escaped
          }
        } else {
          if (next === '(') depth++
          if (next === ')') depth--
          if (depth && out.length <= budget.string) out += next
        }
      }
      yield out
    } else if (char === '<' && text[i + 1] !== '<') {
      const end = text.indexOf('>', i)
      const limit = Math.min(end < 0 ? text.length : end, i + 1 + budget.string * 3)
      const hex = text
        .slice(i + 1, limit)
        .replace(/[^\da-fA-F]/g, '')
        .slice(0, budget.string * 2)
      yield '(' + Buffer.from(hex.length % 2 ? hex + '0' : hex, 'hex').toString('latin1')
      i = end < 0 ? text.length : end + 1
    } else if (char === '/') {
      plain.lastIndex = i + 1
      const name = plain.exec(text)?.[0] ?? ''
      yield '/' + name
      i += name.length + 1
    } else if (char === '[' || char === ']') {
      yield char
      i++
    } else {
      plain.lastIndex = i
      const word = plain.exec(text)?.[0]
      i += word?.length ?? 1
      if (word === 'ID') {
        const end = /[\0\t\n\f\r ]EI(?=[\0\t\n\f\r ]|$)/g
        end.lastIndex = i
        if (!end.exec(text)) return
        i = end.lastIndex
      } else if (word) yield word
    }
  }
}

// A name such as /F1 as the key of a dictionary, safe inside a pattern.
function key(name: string) {
  if (name.length > 128) throw new Fault('too_large')
  return name.replace(/[^\w+-]/g, '').replace(/\+/g, '\\+') || ' '
}

function pageText(
  reader: Reader,
  content: string,
  resources: string | undefined,
  out: { text: string },
  depth = 0,
) {
  const fonts = reader.dict(resources, 'Font')
  const forms = reader.dict(resources, 'XObject')
  const used = new Map<string, Font>()
  let font: Font | undefined
  let stack: string[] = []
  // base: the line the text operators count from. y: the last line written.
  let [base, y, gap] = [0, 0, 0]
  const show = (raw: string) => {
    const text = decode(raw.slice(1), font)
    reader.spend(raw.length + text.length)
    if (out.text.length + text.length > budget.chars) throw new Fault('too_large')
    out.text += text
  }
  // Lines of one paragraph keep the same distance. A larger one starts a new paragraph.
  const move = (to: number, same: boolean) => {
    const step = Math.abs(to - y)
    base = to
    y = to
    if (step < 1 || !out.text) {
      if (same && !/\s$/.test(out.text)) out.text += ' '
      return
    }
    out.text += gap && step > gap * 1.4 ? '\n\n' : '\n'
    if (!gap || step < gap * 1.4) gap = step
  }
  // Numbers between the parts move the pen. A wide step stands for a space.
  const spaced = (parts: string[]) => {
    for (const part of parts)
      if (part.startsWith('(')) show(part)
      else if (Number(part) < -180 && !/\s$/.test(out.text)) out.text += ' '
  }
  const draw = (name: string) => {
    const form = forms && reader.resolve(reader.value(forms, key(name)))
    if (!form) return
    reader.spend(form.dict.length)
    const body = /\/Subtype\s*\/Form\b/.test(form.dict) && reader.decoded(form)
    if (body) pageText(reader, body, reader.dict(form.dict, 'Resources') ?? resources, out, depth + 1)
  }
  let leading = 12
  for (const token of tokens(content)) {
    if (out.text.length > budget.chars || --reader.steps < 0) return
    if (/^[([\]/]/.test(token) || /^[-+.\d]/.test(token)) {
      stack.push(token)
      if (stack.length > 20_000) return
      continue
    }
    const number = (from: number) => Number(stack.at(from)) || 0
    const last = stack.at(-1)
    if (token === 'BT') base = 0
    else if (token === 'Tf') {
      const name = key(stack.at(-2) ?? '')
      if (!used.has(name)) {
        const value = fonts && reader.value(fonts, name)
        if (value) used.set(name, reader.font(value))
      }
      font = used.get(name)
    } else if (token === 'TL') leading = Math.abs(number(-1)) || leading
    else if (token === 'Td' || token === 'TD') {
      if (token === 'TD') leading = Math.abs(number(-1)) || leading
      move(base + number(-1), true)
    } else if (token === 'Tm') move(number(-1), true)
    else if (token === 'T*') move(base - leading, false)
    else if (token === "'" || token === '"') {
      move(base - leading, false)
      if (last?.startsWith('(')) show(last)
    } else if (token === 'Tj') {
      if (last?.startsWith('(')) show(last)
    } else if (token === 'TJ') spaced(stack.slice(stack.lastIndexOf('[') + 1))
    else if (token === 'Do' && depth < 5 && last) draw(last)
    stack = []
  }
}

export type DocumentRead =
  { ok: true; text: string } | { ok: false; reason: 'encrypted' | 'no_text' | 'unreadable' }
export function pdfText(data: Uint8Array): DocumentRead {
  const reader = new Reader(Buffer.from(data.buffer, data.byteOffset, data.byteLength))
  if (/\/Encrypt\s*(?:\d{1,10}\s+\d{1,10}\s+R|<<)/.test(reader.source))
    return { ok: false, reason: 'encrypted' }
  const catalog = reader.catalog()
  const pages: { dict: string; resources: string | undefined }[] = []
  const seen = new Set<string>()
  const walk = (value: string | undefined, inherited: string | undefined, depth: number) => {
    if (!value || seen.has(value) || depth > budget.depth || pages.length >= budget.pages) return
    seen.add(value)
    const dict = reader.resolve(value)?.dict
    if (!dict) return
    const resources = reader.dict(dict, 'Resources') ?? inherited
    const kids = reader.dict(dict, 'Kids')
    if (!kids) pages.push({ dict, resources })
    else {
      reader.spend(kids.length)
      for (const [kid] of kids.matchAll(/\b\d{1,10}\s+\d{1,10}\s+R\b/g)) walk(kid, resources, depth + 1)
    }
  }
  if (catalog) walk(reader.value(catalog.dict, 'Pages'), undefined, 0)
  if (!pages.length) return { ok: false, reason: 'unreadable' }
  const texts: string[] = []
  let size = 0
  for (const { dict, resources } of pages) {
    const value = reader.value(dict, 'Contents')
    const inner = value?.startsWith('[') ? value : (reader.resolve(value)?.dict ?? '')
    reader.spend(inner.length)
    const parts: string[] = []
    if (inner.trimStart().startsWith('[')) {
      for (const [part] of inner.matchAll(/\b\d{1,10}\s+\d{1,10}\s+R\b/g)) {
        if (parts.length >= budget.objects) throw new Fault('too_large')
        parts.push(reader.decoded(reader.resolve(part)) ?? '')
      }
    } else if (value) parts.push(reader.decoded(reader.resolve(value)) ?? '')
    const content = parts.join('\n')
    const out = { text: '' }
    pageText(reader, content, resources, out)
    texts.push(out.text)
    if ((size += out.text.length) > budget.chars) throw new Fault('too_large')
  }
  if (size && reader.steps < 0) throw new Fault('too_large')
  const text = texts
    .join('\n\n')
    // Words divided at the end of a line belong together, and lines of a paragraph as well.
    .replace(/(\p{Ll})[-\u00AD]\n(?=\p{Ll})/gu, '$1')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n(?!\n)(?<!\n\n) ?/g, ' ')
    .replace(/ *\n[\s]*\n */g, '\n\n')
    .trim()
  return (text.match(/\p{L}/gu)?.length ?? 0) < 20
    ? { ok: false, reason: 'no_text' }
    : { ok: true, text }
}
