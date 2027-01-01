import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { crc32, deflateRawSync, deflateSync } from 'node:zlib'
import { OrganizationId } from '@crawlfoundry/contracts/access'
import { fileText } from '../../packages/core/src/document-text.ts'
import { readDocument } from '../../packages/core/src/document-reader.ts'
import { fileProcess, withFileRequest } from '../../packages/core/src/file-process.ts'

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
    const data = part.pack ? deflateSync(raw, { level: 9 }) : raw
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
    head.writeUInt16LE(20, 4)
    head.writeUInt16LE(8, 8)
    head.writeUInt32LE(crc32(raw), 14)
    head.writeUInt32LE(data.length, 18)
    head.writeUInt32LE(raw.length, 22)
    head.writeUInt16LE(name.length, 26)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50)
    entry.writeUInt16LE(20, 4)
    entry.writeUInt16LE(20, 6)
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
  end.writeUInt16LE(Object.keys(files).length, 8)
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(Buffer.concat(names).length, 12)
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

await test('a PDF without readable text names the reason', () => {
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
  const forms = '<< /Type /Pages /Kids [3 0 R] /Resources << /XObject << /X 7 0 R >> >> >>'
  const drawing = { dict: '/Subtype /Form', data: '0 0 m 10 10 l S\n/X Do' }
  assert.equal(refused(pdf(catalog, forms, leaf, { data: '/X Do' }, simple, simple, drawing)), 'no_text')
  const wide = '<< /Type /Font /Subtype /Type0 /ToUnicode 7 0 R >>'
  const table = '2 beginbfrange <0000> <0019> <0041>\n<0000> <0019> <0061> endbfrange\n1 beginbfchar'
  const sample = pdf(catalog, tree, leaf, { data: 'BT /F2 1 Tf <0000> Tj ET' }, simple, wide, {
    data: table,
    pack: true,
  })
  assert.equal(refused(sample), 'no_text')
})

await test('a PDF catalog in an object stream needs a complete index', () => {
  const packed = (index: string, count: number, body: string) =>
    pdf(
      { dict: `/Type /ObjStm /N ${count} /First ${index.length}`, data: index + body, pack: true },
      tree,
      leaf,
      { data: 'BT /F1 1 Tf (A readable document with enough letters.) Tj ET' },
      simple,
    )
  for (const end of [0, catalog.length, catalog.length + 1])
    assert.deepEqual(fileText('a.pdf', packed(`7 0 8 ${end} `, 2, catalog)), {
      ok: false,
      reason: 'unreadable',
    })
  assert.ok(fileText('a.pdf', packed('7 0 ', 1, catalog)).ok)
})

await test('a PDF keeps the text around an inline image and a separate incomplete stream', () => {
  const before = 'The garden is green'
  const after = ' all year round.'
  const data = [
    'BT /F1 12 Tf (The Garden is Green) Tj ET',
    'BI /W 4 /H 1 /BPC 8 /CS /G ID (abc EI',
    'BT /F1 12 Tf (' + after + ') Tj ET',
  ].join('\n')
  const font = '<< /Type /Font /Encoding << /Differences [255 /A /B 256 /C 71 /g] >> >>'
  const file = pdf(catalog, tree, leaf, { data }, font, {
    dict: '/Type /ObjStm /N 1 /First 4',
    data: '',
  })
  assert.deepEqual(fileText('a.pdf', file), { ok: true, text: before + after })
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
  assert.equal(fileText('draft.docx', word('<w:paragraph')).ok, false)
  const cells = Array.from({ length: 365 }, (_, i) => String(i + 1))
  assert.deepEqual(fileText('year.docx', word('<w:tr>' + cells.map(cell).join('') + '</w:tr>')), {
    ok: true,
    text: cells.join(' | '),
  })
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

await test('a complete PDF and Word package keep the same text in the child', async () => {
  const text = 'We keep the garden green all year.'
  const body = pdf(
    catalog,
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    { data: `BT /F1 12 Tf 72 710 Td (${text}) Tj ET`, pack: true },
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  )
  const offsets = Array.from(
    { length: 5 },
    (_, i) => String(body.indexOf(`${i + 1} 0 obj`)).padStart(10, '0') + ' 00000 n \n',
  )
  const trailer =
    'xref\n0 6\n0000000000 65535 f \n' +
    offsets.join('') +
    `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${body.length}\n%%EOF\n`
  const file = Buffer.concat([body, Buffer.from(trailer)])
  const schemas = 'http://schemas.openxmlformats.org'
  const doc = zip({
    '[Content_Types].xml': `<Types xmlns="${schemas}/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    '_rels/.rels': `<Relationships xmlns="${schemas}/package/2006/relationships">
      <Relationship Id="rId1" Type="${schemas}/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/document.xml': `<w:document xmlns:w="${schemas}/wordprocessingml/2006/main"><w:body><w:p>${run(text)}</w:p></w:body></w:document>`,
  })
  for (const [name, bytes] of [
    ['a.pdf', file],
    ['a.docx', doc],
  ] as const) {
    assert.deepEqual(fileText(name, bytes), { ok: true, text })
    assert.deepEqual(await readDocument(name, bytes), { ok: true, text })
  }
})

await test('a damaged or oversized file leaves the reader ready for the next document', async () => {
  assert.deepEqual(await readDocument('guide.pdf', Buffer.from('%PDF-1.7')), {
    ok: false,
    reason: 'unreadable',
  })
  await assert.rejects(readDocument('notes.txt', Buffer.alloc(5_000_001, 97)), { code: 'too_large' })
  await assert.rejects(readDocument('notes.txt', Buffer.alloc(400_001, 97)), { code: 'too_large' })
  assert.deepEqual(await readDocument('guide.txt', Buffer.from('Garden guide')), {
    ok: true,
    text: 'Garden guide',
  })
})

await test('a busy organization can retry without spending its next import', async () => {
  const scope = { org: OrganizationId.parse(randomUUID()), actor: randomUUID() }
  const signal = new AbortController()
  const pending = fileProcess(['-e', 'setInterval(() => {}, 1000)'], Buffer.alloc(0), 64, {
    scope,
    signal: signal.signal,
  })
  let built = false
  const upload = () => {
    built = true
    return Buffer.from('Garden')
  }
  try {
    await assert.rejects(fileProcess([], upload, 64, { html: true, scope }), {
      code: 'rate_limited',
      details: { retryAfter: 5 },
    })
    assert.equal(built, false)
  } finally {
    signal.abort()
    await assert.rejects(pending, { code: 'unavailable' })
  }
  await assert.rejects(fileProcess(['-e', 'process.exit(1)'], upload, 64, { html: true, scope }), {
    code: 'invalid_request',
  })
  assert.equal(built, true)
})

await test('the reader remains available after cancellation and closed pipes', async () => {
  const signal = new AbortController()
  const wait = ['-e', 'setInterval(() => {}, 1000)']
  const first = withFileRequest(signal.signal, () => fileProcess(wait, Buffer.alloc(0), 64))
  const second = readDocument('a.txt', Buffer.from('second'))
  const third = readDocument('b.txt', Buffer.from('third'))
  const cancelled = assert.rejects(first, { code: 'unavailable' })
  signal.abort()
  await assert.rejects(third, { code: 'rate_limited', details: { retryAfter: 5 } })
  await cancelled
  await assert.rejects(readDocument('a.txt', Buffer.alloc(1), signal.signal), { code: 'unavailable' })
  assert.deepEqual(await second, { ok: true, text: 'second' })
  const shutdown = new AbortController()
  const pending = withFileRequest(
    new AbortController().signal,
    () => fileProcess(wait, Buffer.alloc(0), 64),
    shutdown.signal,
  )
  shutdown.abort()
  await assert.rejects(pending, { code: 'unavailable' })
  const start = Date.now()
  await assert.rejects(fileProcess(wait, Buffer.alloc(0), 64), { code: 'too_large' })
  assert.ok(Date.now() - start >= 4900)
  const largeOutput = ['-e', 'process.stdout.write(Buffer.alloc(1024))']
  await assert.rejects(fileProcess(largeOutput, Buffer.alloc(0), 64), { code: 'too_large' })
  await assert.rejects(fileProcess(['missing-reader.mjs'], Buffer.alloc(0), 64), {
    code: 'unavailable',
  })
  const failed = ['-e', 'process.exit(134)']
  await assert.rejects(fileProcess(failed, Buffer.alloc(5_000_000), 64), { code: 'too_large' })
  assert.deepEqual(await readDocument('b.txt', Buffer.from('ready')), { ok: true, text: 'ready' })
})

await test('a file import uses its own time limit', { timeout: 4000 }, async () => {
  const wait = ['-e', 'setInterval(() => {}, 1000)']
  await assert.rejects(fileProcess(wait, Buffer.alloc(0), 64, { timeoutMs: 100 }), { code: 'too_large' })
})
