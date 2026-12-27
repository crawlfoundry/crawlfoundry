import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import {
  MeasuredQuestionsQuery,
  MeasuredSourcesQuery,
  type MeasuredSourceRow,
} from '@crawlfoundry/contracts/visibility-measured'
import type { AnswerExportRow } from '@crawlfoundry/contracts/visibility-export'
import { reportText, visibilityPart } from '@crawlfoundry/contracts/shared-reports'
import { addressParts, answerPeriod } from '../../apps/web/src/citations-data.ts'
import { citationMessages } from '../../apps/web/src/citations-messages.ts'
import { answerArea } from '../../apps/web/src/export-answers.ts'
import { citationArea } from '../../apps/web/src/export-citations.ts'
import { translator } from '../../apps/web/src/messages.ts'
import { visibilityAreaMessages } from '../../apps/web/src/visibility-area-messages.ts'
import { brandOf, byShare, pointKeys } from '../../apps/web/src/visibility-figures.ts'

const t = translator('de')
const now = Date.UTC(2026, 11, 20, 12)

await test('the address decides what the lists show', () => {
  // The server ends the period with today in the time zone of the organization.
  assert.deepEqual([answerPeriod(undefined), answerPeriod('90')], [{ days: 30 }, { days: 90 }])
  assert.partialDeepStrictEqual(MeasuredSourcesQuery.parse({}), {
    view: 'pages',
    sort: 'answers',
    descending: true,
  })
  const chosen = {
    ...{ view: 'domains', kind: 'read', owner: 'own', sort: 'by:api:openai' },
    ...{ descending: false, assistant: 'api:openai' },
  }
  assert.partialDeepStrictEqual(MeasuredSourcesQuery.parse(chosen), chosen)
  assert.throws(() => MeasuredSourcesQuery.parse({ sort: 'answers; DROP' }))
  assert.throws(() => MeasuredSourcesQuery.parse({ size: 1000 }))
  assert.throws(() => MeasuredQuestionsQuery.parse({ sort: 'share; DROP' }))
  assert.throws(() => MeasuredQuestionsQuery.parse({ show: 'everything' }))
})

await test('a page is shown by its path and its website', () => {
  assert.deepEqual(addressParts({ item: 'garten.example/h%C3%BCte?a=1', domain: 'garten.example' }), {
    path: '/hüte?a=1',
    host: 'garten.example',
  })
  // A broken escape stays as it is stored.
  assert.equal(addressParts({ item: 'a.example/%E0%A4%A', domain: 'a.example' }).path, '/%E0%A4%A')
})

await test('brands keep their color and two measurements of one day their own place', () => {
  const names = [
    { domain: 'garten.example', own: true, name: 'Garten' },
    { domain: 'beet.example', own: false, name: 'Beet' },
    { domain: 'hof.example', own: false, name: null },
  ] as Parameters<typeof brandOf>[0]
  assert.deepEqual(
    names.map((row) => brandOf(names, row.domain, row.own).look),
    ['kv-tone-0', 'kv-tone-1', 'kv-tone-2'],
  )
  // Without a name nobody can say whether it was mentioned.
  assert.partialDeepStrictEqual(brandOf(names, 'hof.example', false), {
    name: 'hof.example',
    known: false,
  })
  const shares = [{ mentionedPercent: null }, { mentionedPercent: 0 }, { mentionedPercent: 40 }]
  assert.deepEqual(
    byShare(shares).map((row) => row.mentionedPercent),
    [40, 0, null],
  )
  const [first, second, other] = pointKeys([
    { at: now },
    { at: now + 60_000 },
    { at: now + 172_800_000 },
  ])
  assert.notEqual(first, second)
  assert.match(other ?? '', /^2026-12-22$/)
})

const cited = (item: string, owner: MeasuredSourceRow['owner'], answers: number): MeasuredSourceRow => ({
  item,
  domain: item.split('/')[0] ?? item,
  owner,
  answers,
  cited: answers,
  read: 0,
  percent: 12.5 * answers,
  questions: 1,
  change: null,
  assistants: { 'api:openai': answers },
})
await test('the file of the links keeps raw values and names its base', () => {
  const area = citationArea({
    t,
    locale: 'de',
    at: now,
    view: 'pages',
    kind: 'cited',
    answers: 8,
    assistants: [
      { id: 'api:openai', origin: 'api', provider: 'openai', model: 'gpt', answers: 5 },
      { id: 'api:gemini', origin: 'api', provider: 'gemini', model: 'g', answers: 3 },
    ],
  })
  const row = cited('garten.example/a', 'own', 3)
  const value = (key: string) => area.columns.find((c) => c.key === key)?.value(row)
  assert.deepEqual(
    [value('page'), value('owner'), value('share_percent'), value('answers_api_gemini')],
    ['garten.example/a', 'own', 37.5, 0],
  )
  // The server has already checked the rows, so the browser asks for nothing more.
  assert.deepEqual(area.checks([row]), [])
  const content = area.content([cited('lexikon.example/x', 'other', 2), row], 10)
  assert.equal(content.lead?.rows[0]?.id, 'garten.example/a')
  assert.doesNotThrow(() => area.content([], 10))
})

const answer = (extra: Partial<AnswerExportRow> = {}): AnswerExportRow => ({
  id: DocumentId.parse(randomUUID()),
  prompt: DocumentId.parse(randomUUID()),
  question: 'Wer bietet Hochbeete an?',
  provider: 'openai',
  model: 'gpt',
  origin: 'api',
  at: now,
  state: 'delivered',
  reason: null,
  mentioned: false,
  brands: [],
  cited: ['https://a.example/', 'https://b.example/'],
  read: [],
  response: 'Niemand.',
  ...extra,
})
await test('the file of the answers never turns something unknown into a no', () => {
  const area = answerArea({ t, locale: 'de' })
  const failed = answer({
    id: null,
    question: null,
    state: 'failed',
    reason: 'unavailable',
    mentioned: null,
    brands: null,
    cited: null,
    read: null,
    response: null,
  })
  const given = answer()
  const shown = (row: AnswerExportRow, key: string) => {
    const column = area.columns.find((c) => c.key === key)
    return (column?.shown ?? column?.value)?.(row)
  }
  assert.equal(shown(given, 'mentioned'), t('avNo'))
  assert.equal(shown(failed, 'mentioned'), null)
  assert.equal(shown(failed, 'question'), t('ztDetailNoText'))
  assert.equal(shown(failed, 'reason'), t('vsGapUnavailable'))
  assert.equal(shown(given, 'cited_links'), 'https://a.example/\nhttps://b.example/')
  const [first, second] = (area.json?.([given, failed]) ?? []) as unknown[]
  assert.partialDeepStrictEqual(first, {
    mentioned: false,
    cited_links: given.cited,
    answer: 'Niemand.',
  })
  assert.partialDeepStrictEqual(second, { question: null, mentioned: null, brands: null, answer: null })
  // A failed question can keep the id of its purchase. There is no answer to check behind it.
  const paid = { ...failed, id: DocumentId.parse(randomUUID()) }
  assert.deepEqual(area.checks([paid]), [])
  assert.equal(shown({ ...paid, reason: 'empty' }, 'reason'), t('vsGapEmpty'))
  // Only an answer with an id can be checked, in blocks the server accepts.
  const many = Array.from({ length: 5001 }, () => given)
  assert.deepEqual(
    area.checks([failed, ...many]).map((check) => ('ids' in check ? check.ids?.length : 0)),
    [5000, 1],
  )
  assert.doesNotThrow(() => area.content([given, failed], 10))
})

await test('a report names the origin of its answers', () => {
  const input = { total: 4, mentions: 1, cited: 1, from: '2026-12-01', to: '2026-12-20' }
  for (const language of ['de', 'en'] as const) {
    const context = { language, label: () => 'Dezember' }
    const text = JSON.stringify(visibilityPart({ ...input, origin: 'app' }, context))
    assert.ok(text.includes(reportText(language)('rpOriginApp')))
    assert.ok(
      !JSON.stringify(visibilityPart(input, context)).includes(reportText(language)('rpOriginApp')),
    )
  }
})

await test('both languages use the same placeholders', () => {
  const names = (text: string) =>
    [...new Set([...text.matchAll(/(?<!(?:one|other) )\{(\w+)[,}]/g)].map((m) => m[1]))].sort()
  const texts = { ...citationMessages, ...visibilityAreaMessages }
  for (const [key, [de, en]] of Object.entries(texts)) assert.deepEqual(names(de), names(en), key)
})
