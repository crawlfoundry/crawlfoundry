import { inflateRawSync } from 'node:zlib'
import { Fault } from './fault.ts'
import { pdfText, type DocumentRead } from './pdf-text.ts'

// Text of a file somebody hands over: PDF, DOCX, plain text and Markdown. The content
// decides the format, not the name. Macros, images and links to other files are ignored.

export const importBytes = 5_000_000
const xmlBytes = 30_000_000
// More than any note holds, so a longer file is refused as too large.
const textChars = 400_000
export type FileRead = DocumentRead | { ok: false; reason: 'unsupported' }

// One entry of a ZIP archive, found through its directory at the end of the file.
function zipEntry(data: Buffer, name: string) {
  const end = data.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  if (end < 0 || end + 22 > data.length) return undefined
  const count = Math.min(data.readUInt16LE(end + 10), 5000)
  let at = data.readUInt32LE(end + 16)
  for (let i = 0; i < count && at + 46 <= data.length; i++) {
    if (data.readUInt32LE(at) !== 0x02014b50) return undefined
    const [method, packed, size] = [
      data.readUInt16LE(at + 10),
      data.readUInt32LE(at + 20),
      data.readUInt32LE(at + 24),
    ]
    const nameLength = data.readUInt16LE(at + 28)
    const local = data.readUInt32LE(at + 42)
    if (data.toString('utf8', at + 46, at + 46 + nameLength) === name) {
      if (size > xmlBytes) throw new Fault('too_large')
      if (local + 30 > data.length) return undefined
      const from = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28)
      const bytes = data.subarray(from, from + packed)
      if (method === 0) return bytes
      return method === 8 ? inflateRawSync(bytes, { maxOutputLength: xmlBytes }) : undefined
    }
    at += 46 + nameLength + data.readUInt16LE(at + 30) + data.readUInt16LE(at + 32)
  }
  return undefined
}
const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
// Only the five fixed entities and numbers. An entity a file defines itself stays text.
const unescape = (value: string) =>
  value.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(amp|lt|gt|quot|apos));/gi, (whole, dec, hex, name) => {
    if (name) return entities[String(name).toLowerCase()] ?? whole
    const code = dec ? Number(dec) : parseInt(String(hex), 16)
    return code <= 0x10ffff ? String.fromCodePoint(code) : ''
  })

function docxText(data: Buffer): FileRead {
  let xml: string | undefined
  try {
    xml = zipEntry(data, 'word/document.xml')?.toString('utf8')
  } catch (error) {
    if (error instanceof Fault || (error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE')
      throw new Fault('too_large')
    return { ok: false, reason: 'unreadable' }
  }
  if (xml === undefined) return { ok: false, reason: 'unsupported' }
  const paragraphs: string[] = []
  let [line, prefix, inText, cells, size] = ['', '', false, 0, 0]
  let row: string[] = []
  const close = () => {
    if (line.trim()) paragraphs.push(prefix + line.trim())
    line = ''
    prefix = ''
  }
  for (const [, closing, name, attributes, text] of xml.matchAll(
    /<(\/?)([\w:]+)(?![\w:])([^<>]*)>|([^<]+)/g,
  )) {
    if (text !== undefined) {
      if (inText && (size += text.length) > textChars) throw new Fault('too_large')
      if (inText) line += unescape(text)
      continue
    }
    if (name === 'w:t') inText = !closing && !attributes?.endsWith('/')
    else if (name === 'w:tab' || name === 'w:br') {
      if (++size > textChars) throw new Fault('too_large')
      line += name === 'w:tab' ? ' ' : '\n'
    } else if (name === 'w:pStyle') {
      const level = /w:val="(?:heading|berschrift|Überschrift)\s?([1-6])"/i.exec(attributes ?? '')?.[1]
      if (level) prefix = '#'.repeat(Number(level)) + ' '
    } else if (name === 'w:numPr' && !closing) prefix ||= '- '
    // A row of a table is one line.
    else if (name === 'w:tc') {
      cells += closing ? -1 : 1
      if (closing) {
        if (line.trim()) row.push(line.trim())
        line = ''
      }
    } else if (name === 'w:tr' && closing) {
      line = row.join(' | ')
      row = []
      close()
    } else if (name === 'w:p' && closing) {
      if (cells > 0) line += ' '
      else close()
    }
  }
  line = [...row, line].join(' | ')
  close()
  const text = paragraphs.join('\n\n').replace(/\n\n(?=- )/g, '\n')
  return text ? { ok: true, text } : { ok: false, reason: 'no_text' }
}

function plainFile(data: Buffer): FileRead {
  const sixteen = data[0] === 0xff && data[1] === 0xfe
  let text: string
  try {
    text = new TextDecoder(sixteen ? 'utf-16le' : 'utf-8', { fatal: true }).decode(data)
  } catch {
    text = new TextDecoder('windows-1252').decode(data)
  }
  // Binary data is no text, whatever its name says.
  if (/[^\P{Cc}\s]/u.test(text.slice(0, 20_000))) return { ok: false, reason: 'unsupported' }
  return text.trim() ? { ok: true, text } : { ok: false, reason: 'no_text' }
}

export function fileText(name: string, bytes: Uint8Array): FileRead {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (
    data.subarray(0, 8).equals(Buffer.from('d0cf11e0a1b11ae1', 'hex')) &&
    data.includes(Buffer.from('EncryptedPackage', 'utf16le'))
  )
    return { ok: false, reason: 'encrypted' }
  const read =
    data.subarray(0, 1024).indexOf('%PDF-') >= 0
      ? pdfText(data)
      : data.length > 22 && data.readUInt32LE(0) === 0x04034b50
        ? docxText(data)
        : /\.(?:txt|md|markdown)$/i.test(name)
          ? plainFile(data)
          : { ok: false as const, reason: 'unsupported' as const }
  if (!read.ok) return read
  if (read.text.length > textChars) throw new Fault('too_large')
  const text = read.text
    .replace(/\r\n?/g, '\n')
    .replace(/[^\P{Cc}\n\t]|\p{Cs}|\uFEFF/gu, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return text ? { ok: true, text } : { ok: false, reason: 'no_text' }
}
