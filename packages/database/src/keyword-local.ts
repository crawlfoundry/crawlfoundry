// Search volume of one town beside the saved keywords. A national value never stands in.
import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { KeywordTotals, LocalVolumeState, type BulkFilter } from '@crawlfoundry/contracts/keywords'
import {
  localVolumeLength,
  localVolumeSigns,
  localVolumeWords,
} from '@crawlfoundry/contracts/local-volume'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'

type Town = { place?: BulkFilter['place'] }
// The signs of localVolumePhrase for PostgreSQL, which knows no Unicode classes. No text
// stored there carries a zero character or half a pair.
function signs() {
  const code = (value: number) => '\\u' + value.toString(16).padStart(4, '0')
  const ranges: string[] = []
  let from = 0
  for (let at = 1; at <= 0x10000; at++) {
    const half = at >= 0xd800 && at <= 0xdfff
    const hit = at < 0x10000 && !half && localVolumeSigns.test(String.fromCharCode(at))
    if (hit && !from) from = at
    if (!hit && from) {
      ranges.push(code(from) + '-' + code(at - 1))
      from = 0
    }
  }
  return '[' + ranges.join('') + '\\U00010000-\\U0010ffff]'
}
const refusedSigns = signs()
const refusedText = (text: SQL) => sql`(${text}='' OR ${text} ~ ${refusedSigns}
  OR char_length(${text})>${localVolumeLength}
  OR regexp_count(${text},'\\s+')>=${localVolumeWords})`
// localVolumePhrase in SQL. phrase: as written, key: normalized, both without outer spaces.
export const localRefused = (phrase: SQL, key: SQL) =>
  sql`(${refusedText(phrase)} OR ${refusedText(key)})`
const stateOf = (phrase: SQL, key: SQL) =>
  sql`coalesce(lv.outcome,CASE WHEN ${localRefused(phrase, key)} THEN 'refused' ELSE 'open' END)`
const state = stateOf(sql`k.phrase`, sql`k.normalized`)
export const localOrder = { localVolume: sql`lv.volume`, localCpc: sql`lv.cpc_minor` }

// One row at most: the primary key names website, country, language, town and keyword.
export const localJoin = (s: Scope, { place }: Town) =>
  place === undefined
    ? sql``
    : sql` LEFT JOIN data.local_volume lv ON lv.workspace_id=${s.site} AND lv.market=k.market
        AND lv.language=k.language AND lv.place=${place}::integer AND lv.key=k.normalized`

// The bounds of the figure run with those of every other column.
export const localClauses = (q: Pick<BulkFilter, 'place' | 'localState'>) =>
  q.place !== undefined && q.localState ? [sql`${state}=${q.localState}`] : []

const group = (row: SQL) =>
  sql`data.volume_group(${row}.series_key,${row}.phrase_key,${row}.volume,${row}.cpc_minor,${row}.competition)`
// Older answers can contain future months. Keep the original receipt and grouping keys.
const requestMonth = sql`to_char(to_timestamp(lv.measured_at/1000.0) AT TIME ZONE 'UTC','YYYY-MM-01')`
export const localTrend = sql`(CASE WHEN lv.trend -> -1 ->> 'month' > ${requestMonth}
  THEN (SELECT coalesce(jsonb_agg(item ORDER BY item->>'month'),'[]')
    FROM jsonb_array_elements(lv.trend) item
    WHERE item->>'month'<=${requestMonth})
  ELSE lv.trend END)`

// For the shared selection of a table. Similar keywords with one value carry one unit.
export const localColumns = ({ place }: Town) =>
  place === undefined
    ? sql``
    : sql`,${state} AS lv_state,lv.volume AS lv_volume,lv.measured_at AS lv_at,${localTrend} AS lv_trend,
      CASE WHEN lv.volume IS NOT NULL
        THEN data.volume_unit(lv.market,lv.language,lv.place::text,lv.key,${group(sql`lv`)}) END AS lv_unit`

// shared counts the other keywords of the website that carry the same value, whatever the filter.
export const localRow = ({ place }: Town, shown = state) =>
  place === undefined
    ? sql``
    : sql`,jsonb_build_object('state',${shown},'volume',lv.volume,'competition',lv.competition,
      'cpc',CASE WHEN lv.cpc_minor IS NOT NULL THEN jsonb_build_object('minor',lv.cpc_minor,'currency','USD') END,
      'trend',coalesce(${localTrend},'[]'::jsonb),'observedAt',lv.measured_at,'spelled',lv.spelled,
      'shared',(SELECT count(*) FROM data.local_volume o WHERE lv.series_key IS NOT NULL
        AND o.workspace_id=lv.workspace_id AND o.market=lv.market AND o.language=lv.language
        AND o.place=lv.place AND o.series_key=lv.series_key AND o.key<>lv.key
        AND ${group(sql`o`)}=${group(sql`lv`)})) AS local`

// Allow a one-month reporting lag. Compare the same set throughout, even for shared local values.
export const monthlyDemand = (series: SQL) => sql`(WITH series AS (${series}),
  recent AS (SELECT trend,keywords,trend -> -1 ->> 'month' AS latest,trend -> -2 ->> 'month' AS prior
    FROM series WHERE trend -> -1 IS NOT NULL),
  anchor AS (SELECT m.month FROM recent
    CROSS JOIN LATERAL (VALUES (latest),(prior)) m(month)
    WHERE m.month >= (SELECT to_char(max(latest)::date-interval '1 month','YYYY-MM-DD') FROM recent)
    GROUP BY m.month ORDER BY sum(keywords) DESC,m.month DESC LIMIT 1),
  compared AS (SELECT trend,keywords FROM recent,anchor WHERE anchor.month IN (latest,prior))
  SELECT coalesce(jsonb_agg(d ORDER BY d.month),'[]') FROM (
    SELECT t.month,sum(t.volume)::bigint AS volume,sum(keywords)::int AS counted
    FROM compared CROSS JOIN LATERAL jsonb_to_recordset(trend) AS t(month text,volume bigint)
    GROUP BY 1 HAVING count(*)=(SELECT count(*) FROM compared)
    ORDER BY 1 DESC LIMIT 12) d)`

export const localSummary = ({ place }: Town) =>
  place === undefined
    ? sql`NULL::jsonb`
    : sql`(WITH once AS (SELECT DISTINCT ON (lv_unit) lv_volume AS volume,lv_trend AS trend,
        count(*) OVER (PARTITION BY lv_unit) AS keywords FROM sel
        WHERE lv_unit IS NOT NULL ORDER BY lv_unit,lv_at DESC,lv_volume DESC)
      SELECT jsonb_build_object('volume',(SELECT sum(volume) FROM once),
      'demand',${monthlyDemand(sql`SELECT trend,keywords FROM once`)},
      'states',jsonb_build_object(${sql.join(
        LocalVolumeState.options.map((v) => sql`${v}::text,count(*) FILTER(WHERE lv_state=${v})`),
        sql`,`,
      )}),'since',min(lv_at)) FROM sel)`
export const LocalSummary = KeywordTotals.omit({ place: true, retired: true })

// The state of a match of a keyword search. Its own key is folded, so the stored form is built.
export const candidateState = stateOf(sql`c.phrase`, sql`data.volume_key(c.phrase)`)

// The town of stored values. It keeps its name after the supplier dropped it, only buying ends.
export async function townOf(tx: Tx, market: string, code: number) {
  const { rows } = await tx.execute(sql`SELECT p.code,p.name,p.kind,p.label_de,
      (p.retired_at IS NOT NULL OR p.volume IS NOT TRUE) AS retired
    FROM data.market_place p WHERE p.code=${code} AND p.country=${market}`)
  return z
    .object({
      code: z.int(),
      name: z.string(),
      kind: z.string(),
      label_de: z.string().nullable(),
      retired: z.boolean(),
    })
    .optional()
    .parse(rows[0])
}
