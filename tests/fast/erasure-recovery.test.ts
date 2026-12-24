import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { erasureFileBytes, erasureSeparator, parseErasureLines } from '@crawlfoundry/contracts/recovery'
import { readOperatorInput } from '../../apps/server/src/operator-input.ts'
import { operatorInput } from '../../deploy/receipts.ts'
import { updateNoticeBytes } from '@crawlfoundry/contracts/update-notice'

const first = '1'.repeat(64)
const last = 'a'.repeat(64)
const header = JSON.stringify({ action: 'resume', review: {} })
const decode = (...chunks: string[]) => readOperatorInput(Readable.from(chunks))

await test('update notes have their own bounded attachment and cannot be mixed with recovery receipts', async () => {
  const command = JSON.stringify({ action: 'update-notice' })
  await assert.rejects(decode(command))
  await assert.rejects(decode(JSON.stringify({ action: 'update-notice', notice: {} })))
  await assert.rejects(decode(command.padEnd(4097), erasureSeparator, '{}'))
  await assert.rejects(
    decode(command, erasureSeparator, 'ö'.repeat(updateNoticeBytes / 2), 'x'),
    /too large/,
  )
  await assert.rejects(decode(command, erasureSeparator, first + '\n'))
  await assert.rejects(decode(header, erasureSeparator, '{}'))
})

await test('only canonical complete receipt files may extend a reviewed recovery command', async () => {
  const line = first + '\n'
  assert.deepEqual(parseErasureLines(''), [])
  for (const invalid of [
    first,
    first + '\r\n',
    line + line,
    last + '\n' + line,
    last.toUpperCase() + '\n',
    '\n',
    '\ufeff' + line,
  ]) {
    assert.throws(() => parseErasureLines(invalid))
    await assert.rejects(decode(header, erasureSeparator, invalid))
  }
  const ordinary = { action: 'status' }
  assert.equal(operatorInput(ordinary), JSON.stringify(ordinary))
  assert.deepEqual(await decode(operatorInput(ordinary)), ordinary)
  assert.deepEqual(await decode(header.padEnd(4096)), JSON.parse(header))
  await assert.rejects(decode(header.padEnd(4097), erasureSeparator, line))
  await assert.rejects(decode(header, erasureSeparator))
  await assert.rejects(decode(JSON.stringify({ action: 'resume' }), erasureSeparator, line))
  await assert.rejects(decode(JSON.stringify({ ...ordinary, review: {} }), erasureSeparator, line))
  await assert.rejects(
    decode(JSON.stringify({ action: 'resume', review: {}, erasureReceipts: [first] })),
  )
})

await test('recovery stdin preserves a full receipt list across arbitrary chunks and caps the attachment', async () => {
  const receipts = Array.from({ length: 16_384 }, (_, i) => i.toString(16).padStart(64, '0'))
  const review = {}
  const command = { action: 'resume', review, erasureReceipts: receipts }
  const text = operatorInput({ ...command, erasureReceipts: receipts.toReversed() })
  assert.equal(text.length, header.length + 1 + erasureFileBytes)
  const chunks = Array.from({ length: Math.ceil(text.length / 4093) }, (_, n) =>
    text.slice(n * 4093, (n + 1) * 4093),
  )
  assert.deepEqual(await decode(...chunks), command)
  await assert.rejects(decode(text, first + '\n'), /Too many/)
  assert.throws(() => operatorInput({ ...command, erasureReceipts: [...receipts, first] }))
  const later = { action: 'recover-organization', review, erasureReceipts: [first, last] }
  assert.deepEqual(await decode(operatorInput(later)), later)
})
