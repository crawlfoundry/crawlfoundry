import assert from 'node:assert/strict'
import { test } from 'node:test'
import { crc32, deflateRawSync, deflateSync } from 'node:zlib'
import { fileText } from '../../packages/core/src/document-text.ts'

type Part = string | { dict?: string; data: string | Buffer; pack?: boolean }
// Objects 1 to n. The first is the catalog.
function pdf(...parts: Part[]) {
  const chunks: Buffer[] = [Buffer.from('%PDF-1.7\n')]
  for (const [index, part] of parts.entries()) {
    const open = `${index + 1} 0 obj\n`
    if (typeof part === 'string') {
      chunks.push(Buffer.from(open + part + '\nendobj\n', 'latin1'))
      continue
    }
    const raw = Buffer.isBuffer(part.data) ? part.data : Buffer.from(part.data, 'latin1')
    const data = part.pack ? deflateSync(raw) : raw
    const filter = part.pack ? '/Filter /FlateDecode' : ''
    chunks.push(
      Buffer.from(`${open}<< /Length ${data.length} ${filter} ${part.dict ?? ''} >>\nstream\n`),
      ...[data, Buffer.from('\nendstream\nendobj\n')],
    )
  }
  return Buffer.concat(chunks)
}
const catalog = '<< /Type /Catalog /Pages 2 0 R >>'
const tree = '<< /Type /Pages /Kids [3 0 R] /Count 1 /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>'
const leaf = '<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>'
const simple = '<< /Type /Font /Subtype /TrueType /Encoding /WinAnsiEncoding >>'

function zip(files: Record<string, string>) {
  const locals: Buffer[] = []
  const names: Buffer[] = []
  let at = 0
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text)
    const data = deflateRawSync(raw)
    const head = Buffer.alloc(30)
    head.writeUInt32LE(0x04034b50)
    head.writeUInt16LE(8, 8)
    head.writeUInt32LE(crc32(raw), 14)
    head.writeUInt32LE(data.length, 18)
    head.writeUInt32LE(raw.length, 22)
    head.writeUInt16LE(name.length, 26)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50)
    entry.writeUInt16LE(8, 10)
    entry.writeUInt32LE(data.length, 20)
    entry.writeUInt32LE(raw.length, 24)
    entry.writeUInt16LE(name.length, 28)
    entry.writeUInt32LE(at, 42)
    locals.push(head, Buffer.from(name), data)
    names.push(entry, Buffer.from(name))
    at += 30 + name.length + data.length
  }
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(at, 16)
  return Buffer.concat([...locals, ...names, end])
}
const word = (body: string) =>
  zip({ 'word/document.xml': `<?xml version="1.0"?><w:document><w:body>${body}</w:body></w:document>` })
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`

await test('a PDF gives its text in lines and paragraphs, with its own letter tables', () => {
  const table = '1 beginbfchar <0003> <00DC> endbfchar 1 beginbfrange <0010> <0012> <0061> endbfrange'
  const content = [
    'BT /F1 12 Tf 50 700 Td (Unser Team pflegt G\\344rten und Ter-) Tj',
    '0 -14 Td [(rassen in) -300 (Tirol.)] TJ 0 -40 Td (Ein zweiter Absatz \\(kurz\\).) Tj ET',
    'BT /F2 12 Tf 50 600 Td <0003001000110012> Tj ET',
  ].join('\n')
  const file = pdf(
    ...[catalog, tree, leaf, { data: content, pack: true }, simple],
    ...['<< /Type /Font /Subtype /Type0 /ToUnicode 7 0 R >>', { data: table, pack: true }],
  )
  const read = fileText('firma.bin', file)
  assert.ok(read.ok)
  assert.equal(
    read.text,
    'Unser Team pflegt Gärten und Terrassen in Tirol.\n\nEin zweiter Absatz (kurz).\n\nÜabc',
  )
})

await test('a PDF without readable text names the reason and never loops', () => {
  const page = (data: string, ...more: Part[]) =>
    pdf(catalog, tree, leaf, { data }, simple, simple, ...more)
  const refused = (file: Buffer) => {
    const read = fileText('a.pdf', file)
    return read.ok ? read.text : read.reason
  }
  assert.equal(refused(page('0 0 m 10 10 l S')), 'no_text')
  assert.equal(refused(Buffer.from('%PDF-1.7\nleer')), 'unreadable')
  assert.equal(refused(pdf(catalog, '<< /Kids [2 0 R] /Encrypt 9 0 R >>')), 'encrypted')
  assert.equal(refused(pdf(catalog, '<< /Kids [2 0 R 2 0 R] >>')), 'unreadable')
  // A form that draws itself again and again, and a font table that repeats one huge range.
  const loop = '<< /Type /Pages /Kids [3 0 R] /Resources << /XObject << /X 7 0 R >> >> >>'
  const again = { dict: '/Subtype /Form', data: '/X Do\n'.repeat(5000) }
  assert.equal(refused(pdf(catalog, loop, leaf, { data: '/X Do' }, simple, simple, again)), 'no_text')
  const ranges = 'beginbfrange' + '<0000> <FFFF> <0041>\n'.repeat(20_000) + 'endbfrange'
  const wide = '<< /Type /Font /Subtype /Type0 /ToUnicode 7 0 R >>'
  const heavy = pdf(...[catalog, tree, leaf, { data: 'BT /F2 1 Tf <0000> Tj ET' }, simple, wide], {
    data: ranges + 'beginbfchar'.repeat(100_000),
    pack: true,
  })
  assert.equal(refused(heavy), 'no_text')
})

await test('a Word file keeps headings, lists and table rows', () => {
  const style = (name: string) => `<w:pPr><w:pStyle w:val="${name}"/></w:pPr>`
  const cell = (text: string) => `<w:tc><w:p>${run(text)}</w:p></w:tc>`
  const read = fileText(
    'firma.docx',
    word(
      [
        `<w:p>${style('berschrift1')}${run('Wer wir sind')}</w:p>`,
        `<w:p>${run('Gärten &amp; Terrassen ')}${run('seit 1998.')}<w:del><w:delText>Alt</w:delText></w:del></w:p>`,
        `<w:p><w:pPr><w:numPr></w:numPr></w:pPr>${run('Schneiden')}</w:p>`,
        `<w:p><w:pPr><w:numPr></w:numPr></w:pPr>${run('Düngen')}</w:p>`,
        `<w:tbl><w:tr>${cell('Preis')}${cell('49 €')}</w:tr></w:tbl>`,
      ].join(''),
    ),
  )
  assert.ok(read.ok)
  assert.equal(
    read.text,
    '# Wer wir sind\n\nGärten & Terrassen seit 1998.\n- Schneiden\n- Düngen\n\nPreis | 49 €',
  )
  assert.deepEqual(fileText('tabelle.docx', zip({ 'xl/workbook.xml': '<a/>' })), {
    ok: false,
    reason: 'unsupported',
  })
  // A name without an end and a table row of many cells stay cheap.
  assert.equal(fileText('a.docx', word('<' + 'a'.repeat(2_000_000))).ok, false)
  assert.equal(fileText('b.docx', word(`<w:tr>${cell('a').repeat(100_000)}</w:tr>`)).ok, true)
})

await test('plain files are read by their content, other files are refused', () => {
  const read = (name: string, bytes: Uint8Array) => {
    const result = fileText(name, bytes)
    return result.ok ? result.text : result.reason
  }
  assert.equal(read('a.md', Buffer.from('\uFEFF# Titel\r\n\r\n\r\n\r\nText')), '# Titel\n\nText')
  assert.equal(read('a.txt', Buffer.from('Gärten', 'latin1')), 'Gärten')
  assert.equal(read('a.txt', Buffer.from('\uFEFFGärten', 'utf16le')), 'Gärten')
  assert.equal(read('a.txt', Buffer.from([1, 2, 0, 3])), 'unsupported')
  assert.equal(read('a.txt', Buffer.from('  \n')), 'no_text')
  assert.equal(read('a.html', Buffer.from('<p>Text</p>')), 'unsupported')
})
