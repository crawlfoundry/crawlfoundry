import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import type { Market } from '@crawlfoundry/contracts/keywords'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'
import { roomy } from './keyword-library.ts'
import { ownHost, span, type RowsInput } from './rankings.ts'
import { selected } from './rankings-depth.ts'
import { featureNames, hitNames, hostMap } from './ranking-hosts.ts'

// Competitor analysis (docs/competitors.md, "Analysis"): the own website and the
// confirmed pool on the rankings measurement of the selection. Row security
// limits every table to the website of the request and its data profile.

const n = z.coerce.number().int().min(0)
const int = z.coerce.number().int()
type Selection = Pick<RowsInput, 'period' | 'filter'>
const rows = (q: Selection): RowsInput => ({ ...q, baseline: 'start' })

// The confirmed pool in the order hosts joined, at most ten.
const pool = (s: Scope) => sql`pool AS MATERIALIZED (SELECT host,label,
    row_number() OVER (ORDER BY confirmed_at,host) AS ord
  FROM data.competitor WHERE workspace_id=${s.site} AND state='confirmed' ORDER BY confirmed_at,host LIMIT 10)`
// The newest stored result list of every selected keyword.
const newest = (s: Scope) => sql`cur AS MATERIALIZED (SELECT r.id,r.phrase,r.day,r.profile,r.pos,r.topic,
    r.lists,r.volume,p.serp
  FROM sel r JOIN data.rank_point p ON p.workspace_id=${s.site} AND p.keyword_id=r.id AND p.day=r.day
    AND p.profile=r.profile
  WHERE r.observed_at IS NOT NULL AND p.results>0)`
// Best organic position of every pool host on the given result lists.
const bestOf = (s: Scope, from: string) => sql`(SELECT c.id,x.host,min(h.organic) AS pos
  FROM ${sql.raw(from)} c JOIN data.rank_hit h ON h.workspace_id=${s.site} AND h.keyword_id=c.id AND h.day=c.day
    AND h.profile=c.profile AND h.organic IS NOT NULL
  JOIN mapped x ON x.actual=h.host
  GROUP BY c.id,x.host)`

const Standing = z.object({
  host: z.string(),
  label: z.string().nullable(),
  ord: n,
  keywords: n,
  top3: n,
  top10: n,
  b1: n,
  b2: n,
  b3: n,
  b4: n,
  b5: n,
  entered: n,
  exited: n,
  ai: n,
  snippet: n,
  local: n,
})
const bands = (column: string) =>
  sql.raw(`count(*) FILTER (WHERE ${column}<=3) AS b1,
    count(*) FILTER (WHERE ${column} BETWEEN 4 AND 10) AS b2,
    count(*) FILTER (WHERE ${column} BETWEEN 11 AND 20) AS b3,
    count(*) FILTER (WHERE ${column} BETWEEN 21 AND 50) AS b4,
    count(*) FILTER (WHERE ${column} BETWEEN 51 AND 100) AS b5`)

const grouped = (source: SQL) => sql`(WITH totals AS (
      SELECT c.topic,count(*) AS keywords,count(*) FILTER (WHERE c.pos<=10) AS own10,
        CASE WHEN bool_or(coalesce(c.pos,999)>10 AND b.id IS NOT NULL)
          THEN sum(c.volume) FILTER (WHERE coalesce(c.pos,999)>10 AND b.id IS NOT NULL)
          ELSE 0 END AS gap
      FROM ${source} c LEFT JOIN (SELECT DISTINCT id FROM now_best WHERE pos<=10) b USING (id)
      GROUP BY c.topic ORDER BY count(*) DESC,c.topic NULLS LAST LIMIT 50
    ), per_host AS (
      SELECT c.topic,nb.host,count(*) AS cnt FROM ${source} c JOIN now_best nb ON nb.id=c.id AND nb.pos<=10
      GROUP BY c.topic,nb.host
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'topic',t.topic,'keywords',t.keywords,'own',t.own10,'gap',t.gap,
      'hosts',coalesce(h.hosts,'{}')) ORDER BY t.keywords DESC,t.topic NULLS LAST),'[]')
    FROM totals t LEFT JOIN (
      SELECT topic,jsonb_object_agg(host,cnt) AS hosts FROM per_host GROUP BY topic
    ) h ON h.topic IS NOT DISTINCT FROM t.topic)`

const Groups = z.array(
  z.object({
    topic: z.string().nullable(),
    keywords: n,
    own: n,
    gap: n.nullable(),
    hosts: z.record(z.string(), n),
  }),
)

export async function standing(tx: Tx, s: Scope, q: Selection) {
  // Both comparisons join the entire selection, even before a new import has statistics.
  await roomy(tx)
  const w = span(q.period)
  const observed = sql`${hitNames(s, sql`cur`)} UNION ${hitNames(s, sql`first`)}
    UNION ${featureNames(s, sql`cur`)}`
  const result = await tx.execute(sql`WITH ${selected(s, rows(q), true)}, ${pool(s)}, ${newest(s)},
      first AS MATERIALIZED (SELECT c.id,x.day,c.profile,x.pos
        FROM cur c CROSS JOIN LATERAL (
          SELECT p.day,p."position" AS pos FROM data.rank_point p
          WHERE p.workspace_id=${s.site} AND p.keyword_id=c.id AND p.profile=c.profile
            AND p.day>=${w.from} AND p.day<c.day AND p.results>0
          ORDER BY p.day LIMIT 1) x),
      ${hostMap(s, observed, sql`SELECT host FROM pool`)},
      now_best AS MATERIALIZED ${bestOf(s, 'cur')},
      then_best AS MATERIALIZED ${bestOf(s, 'first')},
      feat AS MATERIALIZED (SELECT f.feature,x.host,count(DISTINCT c.id) AS cnt
        FROM cur c JOIN data.rank_feature_hit f ON f.workspace_id=${s.site} AND f.keyword_id=c.id
          AND f.day=c.day AND f.profile=c.profile
        JOIN mapped x ON x.actual=f.host GROUP BY 1,2),
      own_feat AS MATERIALIZED (SELECT f.feature,count(DISTINCT c.id) AS cnt
        FROM cur c JOIN data.rank_feature_hit f ON f.workspace_id=${s.site} AND f.keyword_id=c.id
          AND f.day=c.day AND f.profile=c.profile
        JOIN names n ON n.actual=f.host AND n.mine GROUP BY 1),
      moved AS MATERIALIZED (SELECT x.host,
          count(*) FILTER (WHERE coalesce(nb.pos,999)<=10 AND coalesce(tb.pos,999)>10) AS entered,
          count(*) FILTER (WHERE coalesce(tb.pos,999)<=10 AND coalesce(nb.pos,999)>10) AS exited
        FROM pool x CROSS JOIN first f
        LEFT JOIN now_best nb ON nb.id=f.id AND nb.host=x.host
        LEFT JOIN then_best tb ON tb.id=f.id AND tb.host=x.host GROUP BY x.host),
      hosts AS (SELECT x.host,x.label,x.ord,count(b.id) AS keywords,count(*) FILTER (WHERE b.pos<=3) AS top3,
          count(*) FILTER (WHERE b.pos<=10) AS top10,${bands('b.pos')},
          coalesce((SELECT m.entered FROM moved m WHERE m.host=x.host),0) AS entered,
          coalesce((SELECT m.exited FROM moved m WHERE m.host=x.host),0) AS exited,
          coalesce((SELECT cnt FROM feat f WHERE f.host=x.host AND f.feature='ai'),0) AS ai,
          coalesce((SELECT cnt FROM feat f WHERE f.host=x.host AND f.feature='snippet'),0) AS snippet,
          coalesce((SELECT cnt FROM feat f WHERE f.host=x.host AND f.feature='local'),0) AS local
        FROM pool x LEFT JOIN now_best b ON b.host=x.host GROUP BY x.host,x.label,x.ord),
      mine AS (SELECT ${ownHost(s.domain)}::text AS host,NULL::text AS label,0 AS ord,
          count(*) FILTER (WHERE c.pos IS NOT NULL) AS keywords,count(*) FILTER (WHERE c.pos<=3) AS top3,
          count(*) FILTER (WHERE c.pos<=10) AS top10,${bands('c.pos')},
          (SELECT count(*) FROM first f JOIN cur n ON n.id=f.id
            WHERE coalesce(n.pos,999)<=10 AND coalesce(f.pos,999)>10) AS entered,
          (SELECT count(*) FROM first f JOIN cur n ON n.id=f.id
            WHERE coalesce(f.pos,999)<=10 AND coalesce(n.pos,999)>10) AS exited,
          coalesce((SELECT cnt FROM own_feat WHERE feature='ai'),0) AS ai,
          coalesce((SELECT cnt FROM own_feat WHERE feature='snippet'),0) AS snippet,
          coalesce((SELECT cnt FROM own_feat WHERE feature='local'),0) AS local
        FROM cur c),
      listed AS MATERIALIZED (SELECT c.id,c.pos,c.volume,l.topic
        FROM cur c LEFT JOIN LATERAL unnest(c.lists) AS l(topic) ON true)
    SELECT (SELECT max(day) FROM cur) AS day,(SELECT count(*) FROM cur) AS sample,
      (SELECT count(*) FROM first) AS compared,
      (SELECT coalesce(jsonb_agg(to_jsonb(h) ORDER BY h.ord),'[]') FROM (
        SELECT * FROM mine UNION ALL SELECT * FROM hosts) h) AS hosts,
      (SELECT EXISTS (SELECT FROM cur WHERE serp IS NOT NULL)) AS features,
      ${grouped(sql`cur`)} AS topics, ${grouped(sql`listed`)} AS lists,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('phrase',w.phrase,'volume',w.volume,
          'own',coalesce(w.pos,999)<=10,'hosts',coalesce(b.hosts,'[]'))
          ORDER BY w.volume DESC NULLS LAST,w.phrase,w.id),'[]')
        FROM (SELECT id,phrase,volume,pos FROM cur ORDER BY volume DESC NULLS LAST,phrase,id LIMIT ${wordLimit}) w
        LEFT JOIN (SELECT id,jsonb_agg(host ORDER BY host) AS hosts FROM now_best
          WHERE pos<=10 GROUP BY id) b USING (id)) AS words`)
  return z
    .object({
      day: int.nullable(),
      sample: n,
      compared: n,
      hosts: z.array(Standing),
      features: z.boolean(),
      topics: Groups,
      lists: Groups,
      words: z.array(Word),
    })
    .parse(result.rows[0])
}

// Keywords of the newest measurement for the term groups, the largest first.
const wordLimit = 5000
const Word = z.object({
  phrase: z.string(),
  volume: n.nullable(),
  own: z.boolean(),
  hosts: z.array(z.string()),
})
type Word = z.infer<typeof Word>
export type Group = {
  topic: string | null
  keywords: number
  own: number
  gap: number | null
  hosts: Record<string, number>
}

function groupOf(name: string | null, words: Word[]): Group {
  const gaps = words.filter((w) => !w.own && w.hosts.length)
  const known = gaps.flatMap((w) => w.volume ?? [])
  const hosts: Record<string, number> = {}
  for (const w of words) for (const h of new Set(w.hosts)) hosts[h] = (hosts[h] ?? 0) + 1
  return {
    topic: name,
    keywords: words.length,
    own: words.filter((w) => w.own).length,
    gap: gaps.length && !known.length ? null : known.reduce((a, b) => a + b, 0),
    hosts,
  }
}
const byName = (a: Group, b: Group) =>
  b.keywords - a.keywords ||
  (a.topic === null ? 1 : b.topic === null ? -1 : a.topic.localeCompare(b.topic))

// Function words that never name a group.
const stop = new Set(
  (
    'der die das den dem des ein eine einen einem einer und oder für mit von zu zum zur im in am an auf aus bei ' +
    'ist sind was wie wo wer kann ohne nach über unter vs the a an and or for of to in on at by with what how ' +
    'is are best top free online kostenlos beste besten'
  ).split(' '),
)
const tokens = (phrase: string) =>
  phrase
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((x) => x.length >= 2 && !stop.has(x))

// Groups by a shared main term, deterministic and free: the term (one word or
// two neighbouring words) shared by the most keywords not yet grouped wins. A
// term in more than half of all keywords is too broad to tell topics apart.
// Keywords without a shared term stay in the rest group.
export function termGroups(words: Word[], limit = 50): Group[] {
  const terms = words.map((w) => {
    const t = tokens(w.phrase)
    return new Set([...t, ...t.slice(1).map((x, i) => t[i] + ' ' + x)])
  })
  const broad = words.length >= 8 ? words.length / 2 : Infinity
  const left = new Set(words.keys())
  const all = new Map<string, number>()
  for (const set of terms) for (const term of set) all.set(term, (all.get(term) ?? 0) + 1)
  const groups: Group[] = []
  while (groups.length < limit - 1) {
    const count = new Map<string, number>()
    for (const i of left) for (const term of terms[i]!) count.set(term, (count.get(term) ?? 0) + 1)
    let best: string | undefined
    let score = 0
    for (const [term, c] of count) {
      if (c < 2 || (all.get(term) ?? 0) > broad) continue
      // On a tie the single word wins, it names the group more plainly.
      const words = term.split(' ').length
      const better =
        c > score ||
        (c === score &&
          best !== undefined &&
          (words < best.split(' ').length || (words === best.split(' ').length && term < best)))
      if (better) [best, score] = [term, c]
    }
    if (!best) break
    const members = [...left].filter((i) => terms[i]!.has(best))
    for (const i of members) left.delete(i)
    groups.push(
      groupOf(
        best,
        members.map((i) => words[i]!),
      ),
    )
  }
  if (left.size)
    groups.push(
      groupOf(
        null,
        [...left].map((i) => words[i]!),
      ),
    )
  return groups.sort(byName)
}

// AI answers of the period, per model, and how many cite each host as a source.
export async function citations(tx: Tx, s: Scope, period: Selection['period'], hosts: string[]) {
  const from = Date.parse(period.from + 'T00:00:00Z')
  const to = Date.parse(period.to + 'T00:00:00Z') + 86400000 - 1
  const result = await tx.execute(sql`WITH ans AS MATERIALIZED (
      SELECT d.id,d.body->>'model' AS model,ARRAY(
        SELECT DISTINCT lower(regexp_replace(substring(u FROM '^[a-zA-Z][a-zA-Z0-9+.-]*://([^/:?#]+)'),'^www\\.',''))
        FROM jsonb_array_elements_text(d.body->'citations') u) AS hosts
      FROM data.document d WHERE d.workspace_id=${s.site} AND d.kind='answer'
        AND (d.body->>'observedAt')::bigint BETWEEN ${from} AND ${to}),
    wanted AS (SELECT host,ord FROM unnest(${sql.param(hosts)}::text[]) WITH ORDINALITY AS w(host,ord)),
    ${hostMap(s, sql`SELECT DISTINCT unnest(hosts) AS host FROM ans`, sql`SELECT host FROM wanted`, true)},
    sources AS MATERIALIZED (SELECT DISTINCT a.id,m.host FROM ans a
      CROSS JOIN LATERAL unnest(a.hosts) u(actual) JOIN mapped m ON m.actual=u.actual)
    SELECT a.model,count(*) AS answers,
      (SELECT coalesce(jsonb_agg(x.cnt ORDER BY x.ord),'[]') FROM (
        SELECT w.ord,count(c.id) AS cnt
        FROM wanted w CROSS JOIN ans b LEFT JOIN sources c ON c.id=b.id AND c.host=w.host
        WHERE b.model=a.model GROUP BY w.ord) x) AS cited
    FROM ans a WHERE a.model IS NOT NULL GROUP BY a.model ORDER BY count(*) DESC,a.model LIMIT 12`)
  return z.array(z.object({ model: z.string(), answers: n, cited: z.array(n) })).parse(result.rows)
}

// Positions of two sides on the selection. A side is the own website (null) or a host.
export async function duel(
  tx: Tx,
  s: Scope,
  q: Selection,
  a: string | null,
  b: string | null,
  limit: number,
) {
  await roomy(tx)
  const w = span(q.period)
  const side = (host: string | null) =>
    host === null ? sql`p.pos` : sql`min(h.organic) FILTER (WHERE h.host=${host})`
  const targets = sql`SELECT unnest(${sql.param([a, b].filter((h) => h !== null))}::text[]) AS host`
  const result = await tx.execute(sql`WITH ${selected(s, rows(q), true)},
      measured AS MATERIALIZED (SELECT r.id,p.day,p.profile,p."position" AS pos
        FROM sel r JOIN data.rank_point p ON p.workspace_id=${s.site} AND p.keyword_id=r.id
          AND p.profile=r.profile AND p.day BETWEEN ${w.from} AND ${w.to} AND p.results>0
        WHERE r.observed_at IS NOT NULL),
      ${hostMap(s, hitNames(s, sql`measured`), targets)},
      -- Positions and pages use the same hits. Keep only the two sides.
      duel_hits AS MATERIALIZED (SELECT p.id,p.day,p.profile,m.host,h.organic,h.url,h.cut
        FROM measured p JOIN data.rank_hit h ON h.workspace_id=${s.site} AND h.keyword_id=p.id
          AND h.day=p.day AND h.profile=p.profile AND h.organic IS NOT NULL
        JOIN mapped m ON m.actual=h.host),
      pts AS MATERIALIZED (SELECT p.id,p.day,${side(a)} AS a,${side(b)} AS b
        FROM measured p LEFT JOIN duel_hits h ON h.id=p.id AND h.day=p.day AND h.profile=p.profile
        GROUP BY p.id,p.day,p.pos),
      latest AS MATERIALIZED (SELECT r.id,r.phrase,r.volume,x.a,x.b FROM sel r JOIN pts x ON x.id=r.id AND x.day=r.day
        WHERE x.a IS NOT NULL OR x.b IS NOT NULL),
      lead AS (SELECT id,day,a,b,CASE WHEN coalesce(a,999)<coalesce(b,999) THEN 'a'
          WHEN coalesce(b,999)<coalesce(a,999) THEN 'b' END AS leader FROM pts),
      seq AS (SELECT l.*,lag(l.leader) OVER w AS prev,lag(l.day) OVER w AS was,lag(l.a) OVER w AS a0,
          lag(l.b) OVER w AS b0 FROM lead l WHERE l.leader IS NOT NULL
        WINDOW w AS (PARTITION BY l.id ORDER BY l.day)),
      changed AS MATERIALIZED (SELECT x.*,r.phrase,r.volume FROM seq x JOIN sel r ON r.id=x.id
        WHERE x.prev IS NOT NULL AND x.prev<>x.leader),
      bh AS MATERIALIZED (SELECT DISTINCT ON (r.id,data.rank_page(h.url)) r.id,r.volume,
          data.rank_page(h.url) AS page,h.url,h.organic,x.a
        FROM sel r JOIN pts x ON x.id=r.id AND x.day=r.day
        JOIN duel_hits h ON h.id=r.id AND h.day=r.day AND h.profile=r.profile AND h.host=${b}::text
          AND h.url IS NOT NULL AND NOT h.cut
        ORDER BY r.id,data.rank_page(h.url),h.organic)
    SELECT (SELECT count(*) FROM latest) AS total,(SELECT max(day) FROM pts) AS day,
      (SELECT count(*) FROM latest WHERE coalesce(a,999)<coalesce(b,999)) AS "winsA",
      (SELECT count(*) FROM latest WHERE coalesce(b,999)<coalesce(a,999)) AS "winsB",
      (SELECT count(*) FROM latest WHERE a IS NOT NULL AND b IS NOT NULL) AS shared,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('url',g.url,'keywords',g.keywords,'top10',g.top10,
          'best',g.best,'volume',g.volume,'shared',g.shared) ORDER BY g.volume DESC NULLS LAST,g.keywords DESC,g.url),'[]')
        FROM (SELECT min(url) AS url,count(*) AS keywords,count(*) FILTER (WHERE organic<=10) AS top10,
            min(organic) AS best,sum(volume) AS volume,count(*) FILTER (WHERE a IS NOT NULL) AS shared
          FROM bh GROUP BY page ORDER BY sum(volume) DESC NULLS LAST,count(*) DESC,min(url) LIMIT 8) g) AS pages,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('id',l.id,'phrase',l.phrase,'volume',l.volume,'a',l.a,'b',l.b)
        ORDER BY l.volume DESC NULLS LAST,l.phrase),'[]') FROM (
        SELECT * FROM latest ORDER BY volume DESC NULLS LAST,phrase LIMIT ${limit}) l) AS points,
      (SELECT count(DISTINCT id) FROM changed) AS changes,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('phrase',c.phrase,'day',c.day,'a',c.a,'b',c.b,
          'leader',c.leader,'before',jsonb_build_object('day',c.was,'a',c.a0,'b',c.b0)) ORDER BY c.day DESC,c.volume DESC NULLS LAST,c.phrase),'[]') FROM (
        SELECT * FROM (SELECT DISTINCT ON (id) * FROM changed ORDER BY id,day DESC) z
        ORDER BY z.day DESC,z.volume DESC NULLS LAST,z.phrase LIMIT 5) c) AS recent`)
  const side_ = int.nullable()
  return z
    .object({
      total: n,
      winsA: n,
      winsB: n,
      shared: n,
      day: n.nullable(),
      points: z.array(
        z.object({ id: z.uuid(), phrase: z.string(), volume: n.nullable(), a: side_, b: side_ }),
      ),
      changes: n,
      pages: z.array(
        z.object({
          url: z.string(),
          keywords: n,
          top10: n,
          best: n,
          volume: n.nullable(),
          shared: n,
        }),
      ),
      recent: z.array(
        z.object({
          phrase: z.string(),
          day: n,
          a: side_,
          b: side_,
          leader: z.enum(['a', 'b']),
          before: z.object({ day: n, a: side_, b: side_ }),
        }),
      ),
    })
    .parse(result.rows[0])
}

// True when the host is a confirmed pool host of the website.
export async function confirmedHost(tx: Tx, s: Scope, host: string) {
  const result = await tx.execute(sql`SELECT EXISTS (SELECT FROM data.competitor
    WHERE workspace_id=${s.site} AND state='confirmed' AND host=${host}) AS ok`)
  return z.object({ ok: z.boolean() }).parse(result.rows[0]).ok
}

export async function studyPoints(tx: Tx, s: Scope, q: Selection & { market: Market; host: string }) {
  const { market, language, device, location } = q.market
  const w = span(q.period)
  const result = await tx.execute(sql`WITH ${selected(s, rows(q))}, chosen AS (
  SELECT r.id,r.day,r.profile,r.observed_at AS at,r.phrase,
    (SELECT jsonb_build_array(o.day,o.observed_at) FROM data.rank_point o
     WHERE o.workspace_id=${s.site} AND o.keyword_id=r.id AND o.profile=r.profile
      AND o.results>0 AND o.day>=${w.from} AND o.day<r.day ORDER BY o.day DESC LIMIT 1) AS prior
   FROM sel r JOIN data.rank_point p
   ON p.workspace_id=${s.site} AND p.keyword_id=r.id AND p.day=r.day AND p.profile=r.profile AND p.results>0
   WHERE r.day BETWEEN ${w.from} AND ${w.to} AND r.market=${market} AND r.language=${language}
    AND r.device=${device} AND coalesce(r.location,'')=${location ?? ''}
   ORDER BY r.profile DESC,r.id LIMIT 5001)
  SELECT c.id,c.day,c.profile,c.at,c.prior,h.url,h.organic AS position,c.phrase FROM chosen c
  LEFT JOIN data.rank_hit h ON h.workspace_id=${s.site} AND h.keyword_id=c.id AND h.profile=c.profile AND h.day=c.day
    AND h.host IN (${q.host},${'www.' + q.host}) AND NOT h.cut AND h.url IS NOT NULL AND h.organic IS NOT NULL
  ORDER BY c.profile DESC,c.id,h.url,h.organic LIMIT 5001`)
  return z
    .array(
      z.object({
        id: z.uuid(),
        day: n,
        profile: z.string(),
        at: n,
        prior: z.tuple([n, n]).nullable(),
        phrase: z.string(),
        url: z.string().nullable(),
        position: n.nullable(),
      }),
    )
    .parse(result.rows)
}
