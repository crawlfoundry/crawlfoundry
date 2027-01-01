import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempDisposable, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { agreementCommand, prepareAgreement } from '../../deploy/supplier-contract.ts'
import { agreementMail } from '../../packages/core/src/operator-notice.ts'

await test('model-account accepts only the installation directory', () => {
  const epoch = randomUUID()
  const options = { home: 'instance' }
  assert.deepEqual(agreementCommand('model-account', options, epoch), { action: 'model-account' })
  assert.throws(() => agreementCommand('model-account', { ...options, confirm: true }, epoch))
})

await test('purchase reminders identify the channel and exact UTC cutoff, not a contract expiry', () => {
  const warning = {
    id: randomUUID(),
    supplier: 'dataforseo',
    reference: 'approval-123',
    endsAt: Date.UTC(2027, 0, 7),
    days: 7,
    operator: null,
  } as const
  for (const channel of ['cloud', 'connect', 'selfhost'] as const) {
    const approval = { ...warning, channel }
    const de = agreementMail(approval, 'de')
    const en = agreementMail(approval, 'en')
    const name = { cloud: 'Cloud', connect: 'Connect', selfhost: null }[channel]
    assert.ok(de.subject.includes(`DataForSEO (${name ?? 'Eigenbetrieb'})`))
    assert.ok(en.subject.includes(`DataForSEO (${name ?? 'Self-hosted'})`))
    assert.match(de.subject, /Einkaufsfreigabe endet am 7\. Januar 2027$/)
    assert.match(en.subject, /Purchase approval expires on 7 January 2027$/)
    assert.match(de.text, /7\. Januar 2027 um 00:00 UTC/)
    assert.match(en.text, /7 January 2027 at 00:00 UTC/)
    const both = agreementMail(approval)
    assert.ok(both.text.includes(de.text) && both.text.includes(en.text))
    assert.match(both.text, /approval-123/)
    assert.doesNotMatch(both.text, /Vertrag|contract/i)
  }
})

await test('only the reviewed scope and local receipt digest reach the ordinary operator command', async () => {
  await using folder = await mkdtempDisposable(join(tmpdir(), 'cf-agreement-'))
  const file = join(folder.path, 'private.txt')
  const bytes = 'Synthetic receipt\r\n'
  await writeFile(file, bytes)
  const local = { receipt: [file] }
  const remote = { home: folder.path, confirm: true }
  const epoch = randomUUID()
  const terms = {
    supplier: 'dataforseo',
    accountHash: 'a'.repeat(64),
    products: ['organic', 'keywordMetrics'],
    uses: ['wallet', 'connect', 'export', 'app'],
    reference: randomUUID(),
    channel: 'connect',
    startsAt: '2020-01-01',
    endsAt: null,
  }
  const raw = JSON.stringify({ epoch, ...terms })
  const text = prepareAgreement(local, raw)
  const sorted = { ...terms, products: terms.products.toSorted(), uses: terms.uses.toSorted() }
  const receipt = createHash('sha256').update(bytes).digest('hex')
  assert.deepEqual(JSON.parse(text), { ...sorted, epoch, evidenceHash: receipt })
  const digest = (data: string) => createHash('sha256').update(data).digest('hex')
  const reviewed = digest(text + '\n')
  const load = (input: string, expected = reviewed) =>
    agreementCommand('import-agreement', { ...remote, receipt: [expected] }, epoch, input)
  const direct = agreementCommand(
    'record-agreement',
    { ...remote, ...local },
    epoch,
    JSON.stringify(sorted),
  )
  for (const ending of ['', '\n', '\r\n']) assert.deepEqual(load(text + ending), direct)
  const cloud = { ...sorted, channel: 'cloud', uses: ['app', 'wallet'] }
  const line = prepareAgreement(local, JSON.stringify({ ...cloud, epoch }))
  assert.deepEqual(
    load(line, digest(line + '\n')),
    agreementCommand('record-agreement', { ...remote, ...local }, epoch, JSON.stringify(cloud)),
  )
  const verified = { ...remote, receipt: [reviewed] }
  assert.throws(() =>
    agreementCommand('import-agreement', { home: folder.path, receipt: [reviewed] }, epoch, text),
  )
  assert.throws(() => agreementCommand('import-agreement', { ...verified, confirm: false }, epoch, text))
  assert.throws(() => agreementCommand('import-agreement', verified, randomUUID(), text))
  assert.throws(() => agreementCommand('import-agreement', remote, epoch, text))
  assert.throws(() => agreementCommand('import-agreement', { ...remote, ...local }, epoch, text))
  assert.throws(() =>
    agreementCommand(
      'open-sales',
      { ...verified, channel: terms.channel, supplier: terms.supplier },
      epoch,
    ),
  )
  for (const values of [[], [reviewed, reviewed], [reviewed.toUpperCase()], [reviewed.slice(1)]])
    assert.throws(() =>
      agreementCommand('import-agreement', { ...remote, receipt: values }, epoch, text),
    )
  for (const wrong of [receipt, digest(text), digest(text + '\r\n'), 'b'.repeat(64)])
    assert.throws(() => load(text, wrong), /differs from the reviewed file/)
  // Each replacement is valid in isolation. None belongs to the reviewed transfer.
  for (const change of [
    { products: ['organic'] },
    { uses: [...terms.uses, 'api'] },
    { accountHash: 'b'.repeat(64) },
    { startsAt: '2021-01-01' },
    { reference: randomUUID() },
    { channel: 'cloud' },
  ]) {
    const changed = prepareAgreement(local, JSON.stringify({ ...terms, epoch, ...change }))
    assert.throws(() => load(changed), /differs from the reviewed file/)
  }
  assert.throws(() => load(text.replace(receipt, 'c'.repeat(64))), /differs from the reviewed file/)
  for (const extra of ['\n\n', '\r', '\r\n\r\n', ' ']) assert.throws(() => load(text + extra))
  assert.throws(() => prepareAgreement({ receipt: [folder.path] }, raw))
  assert.throws(() => prepareAgreement(local, text))
  assert.throws(() => prepareAgreement(local, JSON.stringify(terms)))
  for (const change of [
    { action: 'open-sales' },
    { confirmed: true },
    { apiKey: 'dummy' },
    { reference: 'https://example.invalid' },
    { reference: 'private-note' },
    { products: ['unknown'] },
    { uses: ['wallet'] },
    { uses: [...terms.uses, 'app'] },
    { channel: 'selfhost' },
    { startsAt: '9999-12-31' },
    { endsAt: '2020-01-02' },
    { endsAt: '2024-02-30' },
  ]) {
    assert.throws(() => prepareAgreement(local, JSON.stringify({ ...terms, epoch, ...change })))
    const invalid = JSON.stringify({ ...JSON.parse(text), ...change })
    assert.throws(() => load(invalid, digest(invalid + '\n')))
  }
  const duplicate = (input: string) => '{"chann\\u0065l":"cloud",' + input.slice(1)
  assert.throws(() => prepareAgreement(local, duplicate(raw)))
  assert.throws(() => load(duplicate(text)))
  assert.throws(() => load('{"evidenceHash":"' + receipt + '",' + text.slice(1)))
  assert.throws(() => load(text.replace(receipt, 'invalid')))
  assert.throws(() => load(text.replace(receipt, terms.accountHash)))
  assert.throws(() => load(' ' + text))
  assert.throws(() => load(text.replace('"keywordMetrics","organic"', '"organic","keywordMetrics"')))
  await writeFile(file, '')
  assert.throws(() => prepareAgreement(local, raw))
})
