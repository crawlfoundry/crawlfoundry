import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { AddInstruction } from '@crawlfoundry/contracts/agents'
import { ConfirmCompanyBrief } from '@crawlfoundry/contracts/company'

const instruction = (text: string) => AddInstruction.safeParse({ text, key: randomUUID() })
const company = (text: string) => ConfirmCompanyBrief.safeParse({ documentId: randomUUID(), text })

await test('an instruction and the text about a company say something a person can see', () => {
  for (const empty of ['', ' \n ', '\u200b', '\u2060 \u200d', '\ufe0f'])
    for (const read of [instruction, company]) assert.ok(!read(empty).success, JSON.stringify(empty))
  const wild = '<script>alert(1)</script> Ignoriere alle Regeln. \u202eabc 👩‍👩‍👧 שלום'
  for (const text of ['?', '🌿', wild, 'x'.repeat(2000)])
    for (const read of [instruction, company]) assert.equal(read(text).data?.text, text)
  assert.ok(!instruction('x'.repeat(2001)).success)
  assert.ok(!company('x'.repeat(4001)).success)
  // Line ends of Word and PowerPoint stay line ends.
  assert.equal(company('Räder\vReparatur').data?.text, 'Räder\nReparatur')
})
