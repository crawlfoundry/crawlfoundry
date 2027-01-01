import type { Prompt } from '@crawlfoundry/contracts/documents'
import type { Keyword } from '@crawlfoundry/contracts/keywords'
import { questionKey } from '@crawlfoundry/contracts/question-text'
import { keywords, visibilityBrand, type Scope, type Tx } from '@crawlfoundry/database'
import { optional } from './content.ts'
import { Fault } from './fault.ts'

type Place = Pick<Prompt, 'market' | 'language'>
export const identity = ({ market, language }: Place, text: string) =>
  JSON.stringify([market, language, questionKey(text)])

// Keep the source read and the destination change under the same website lock.
async function across<T>(
  tx: Tx,
  s: Scope,
  feature: 'keywords' | 'visibility',
  read: (tx: Tx) => Promise<T>,
) {
  return (await optional(tx, s, feature, read))?.value
}
export async function sourceRows<T>(
  tx: Tx,
  s: Scope,
  feature: 'keywords' | 'visibility',
  read: (tx: Tx) => Promise<T[]>,
) {
  const rows = await across(tx, s, feature, read)
  if (!rows) throw new Fault('forbidden')
  return rows
}

// Older questions can share the wording. Prefer a watched one, then the lowest ID.
export async function questionsByText(tx: Tx, s: Scope) {
  const questions = await visibilityBrand.questions(tx, s)
  const found = new Map<string, (typeof questions)[number]>()
  for (const row of questions) {
    const key = identity(row.body, row.body.text)
    const old = found.get(key)
    if (!old || (row.body.tracked === old.body.tracked ? row.id < old.id : row.body.tracked))
      found.set(key, row)
  }
  return found
}

export async function questionOfKeyword(tx: Tx, s: Scope, entry: Keyword) {
  const key = identity(entry, entry.phrase)
  const match = await across(tx, s, 'visibility', async (other) =>
    (await questionsByText(other, s)).get(key),
  )
  if (!match?.body.tracked) return {}
  return { question: { id: match.id, lists: entry.lists } }
}

export async function keywordOfQuestion(tx: Tx, s: Scope, body: Prompt) {
  const key = identity(body, body.text)
  const match = await across(tx, s, 'keywords', async (other) =>
    (await keywords.forQuestions(other, s, [questionKey(body.text)])).find(
      (row) => identity(row, row.phrase) === key,
    ),
  )
  return match ? { keyword: { id: match.id, lists: match.lists } } : {}
}
