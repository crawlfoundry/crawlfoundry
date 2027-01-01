import { createHash } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { LabCheck, type LabInput } from '@crawlfoundry/contracts/answer-lab'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'
import { LabScore, value } from './answer-lab-sources.ts'

const row = z.strictObject({
  speaker: z.string(),
  model: z.string(),
  market: z.string(),
  lang: z.string(),
  at: z.int().nullable(),
  dirty: z.boolean(),
  k: z.int().nullable(),
  m: z.int().nullable(),
  hits: LabScore.shape.hits.nullable(),
  pairs: LabScore.shape.pairs.nullable(),
})
type Row = z.infer<typeof row>
type Score = { [K in keyof Row]: NonNullable<Row[K]> }
type Method = keyof Score['hits'] | 'random'
const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length
const rate = (r: Score, method: Method) => (method === 'random' ? r.k / r.m : r.hits[method] / r.k)

function interval(scores: Score[], name: Method) {
  const values = scores.map((s) => rate(s, 'lab') - rate(s, name))
  let seed = 20261231
  const draw = () => {
    seed = (seed + 0x6d2b79f5) >>> 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const distribution = Array.from({ length: 2000 }, () => {
    let total = 0
    for (let i = 0; i < values.length; i++) total += values[Math.floor(draw() * values.length)]!
    return total / values.length
  }).sort((a, b) => a - b)
  return { name, lead: mean(values), low: distribution[50]!, high: distribution[1950]! }
}
function result(scores: Score[]): LabCheck['result'] {
  const questions = scores.length
  if (questions < 30) return { questions, needed: 30, verdict: 'tooFew' }
  const accuracy = (name: Method) => ({
    name,
    hitRate: mean(scores.map((s) => rate(s, name))),
    pairs: name === 'random' ? 0.5 : mean(scores.map((s) => s.pairs[name] / (s.k * (s.m - s.k)))),
  })
  const methods = ['random', 'bm25', 'length'] as const
  const leads = methods.map((method) => interval(scores, method))
  return {
    questions,
    needed: 30,
    lab: accuracy('lab'),
    baselines: methods.map(accuracy),
    leads,
    cited: scores.reduce((n, r) => n + r.k, 0),
    pages: scores.reduce((n, r) => n + r.m, 0),
    verdict: leads.every((i) => i.low > 0) ? 'better' : 'notBetter',
  }
}
function group(speaker: string, rows: Row[]): LabCheck {
  const scores = rows.filter(
    (s): s is Score =>
      !s.dirty && s.k !== null && s.m !== null && s.hits !== null && s.pairs !== null && s.at !== null,
  )
  return LabCheck.parse({
    speaker,
    excluded: rows.filter((s) => !s.dirty && !s.hits).length,
    updating: rows.some((s) => s.dirty),
    at: rows.reduce((max, r) => Math.max(max, r.at ?? 0), 0) || null,
    result: result(scores),
  })
}

// The SQL projection is authorized anew. Only its exact digest can reuse the bootstrap.
const recent = new Map<string, LabCheck[]>()
export async function check(tx: Tx, s: Scope, input: LabInput['check']) {
  const rows = await value(
    tx,
    z.array(row),
    sql`data.answer_lab_scores(${s.site},${s.org},${input.speaker ?? null})`,
  )
  const key = createHash('sha256')
    .update(JSON.stringify([s.site, s.binding, s.stamp, input.speaker, rows]))
    .digest('hex')
  const known = recent.get(key)
  if (known) return { checks: structuredClone(known) }
  const groups = Map.groupBy(rows, (r) => JSON.stringify([r.speaker, r.model, r.market, r.lang]))
  const checks = [...groups.values()].map((g) => group(g[0]!.speaker, g))
  if (!checks.length) checks.push(group(input.speaker ?? 'all', []))
  if (recent.size >= 64) recent.delete(recent.keys().next().value!)
  recent.set(key, structuredClone(checks))
  return { checks }
}
