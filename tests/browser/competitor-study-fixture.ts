// A finished deep analysis with invented websites. The real evaluation calculates it, and the real
// server stores and answers it, so the view, the task and the file see what a run would leave.
import { randomUUID } from 'node:crypto'
import type { Client } from 'pg'
import {
  featureNames,
  Features,
  type RivalInput,
  type StudyInput,
  type StudyPage,
  type StudySource,
} from '@crawlfoundry/contracts/competitor-study'
import { pageKey } from '@crawlfoundry/contracts/domain-view'
import { getOperation, policy, startAudit } from '@crawlfoundry/core'
import { evaluate } from '@crawlfoundry/core/study'
import { processAudit } from '@crawlfoundry/core/worker'
import { openDatabase } from '@crawlfoundry/database'
import { sampleSource } from '@crawlfoundry/worker/sample'
import type { local } from '../../tools/local.ts'

const dayMs = 86400000
const iso = (time: number) => new Date(time).toISOString().slice(0, 10)
const own = 'garten.example'
export const rival = 'rosenhof.example'
const none = Features.parse(Object.fromEntries(featureNames.map((name) => [name, null])))

const subjects = {
  rosen:
    'rosen-schneiden rosen-pflanzen rosen-duengen rosen-ueberwintern rosen-im-topf kletterrosen-anbinden rosen-umpflanzen rosen-krankheiten rosen-vermehren rosen-giessen englische-rosen rosen-sorten rosen-mehltau rosen-rost wildrosen-hecke rosen-stecklinge rosen-blattlaeuse rosen-boden rosen-standort rosen-nachbarn',
  rasen:
    'rasen-vertikutieren rasen-saeen rasen-maehen rasen-duengen rasen-lueften rasen-moos-entfernen rasen-kalken rasen-bewaessern rollrasen-verlegen rasen-kanten rasen-nachsaeen rasen-unkraut rasen-winter rasen-sanden rasen-schatten rasen-pilze',
  beete:
    'tomaten-ausgeizen tomaten-pflanzen gurken-anbauen zucchini-ernten kartoffeln-legen karotten-saeen paprika-ziehen kuerbis-lagern salat-saeen bohnen-pflanzen erbsen-saeen zwiebeln-stecken knoblauch-pflanzen kohl-schuetzen radieschen-saeen spinat-ernten mangold-anbauen rote-bete-saeen',
  balkon:
    'balkon-bepflanzen balkonkasten-bepflanzen balkon-kraeuter balkon-sichtschutz balkon-gemuese balkon-erdbeeren balkon-winter balkon-bewaesserung balkon-schatten balkon-bienen balkon-sommerblumen balkon-obst',
  kompost:
    'kompost-anlegen kompost-umsetzen kompost-geruch kompost-ameisen kompost-sieben schnellkomposter wurmkompost kompost-winter kompost-kalk kompost-standort',
  teich:
    'teich-anlegen teich-algen teich-pflanzen teich-winter teich-reinigen teich-fische miniteich-anlegen',
}
type Subject = keyof typeof subjects
const strong: Record<Subject, number> = {
  rosen: 13,
  balkon: 7,
  beete: 5,
  rasen: 2,
  kompost: 1,
  teich: 0,
}

// Even spread without chance, so every run shows the same picture.
const spread = (i: number, step: number, size: number) => (i * step + 3) % size

export function studyInput(today: number, change = 1): StudyInput {
  const all = (Object.keys(subjects) as Subject[]).flatMap((topic, t) =>
    subjects[topic].split(' ').map((slug, i) => ({
      ...{ topic, slug, i, t, good: i < strong[topic] },
      url: `https://${rival}/ratgeber/${topic}/${slug}/`,
    })),
  )
  // The pages of the pond are only in the sitemap.
  const listed = all.filter(({ topic, i }) => topic !== 'teich' || i < 3)
  const pages: RivalInput['pages'] = listed.map(({ url, good, i, t }) => {
    const base = good ? 1900 / (i + 1.4) + 90 - t * 9 : 24 - spread(i, 5, 17)
    const drift = change < 1 ? 1 + ((spread(i + t, 7, 11) - 6) / 11) * (1 - change) * 4 : 1
    const keywords = good ? 160 - i * 6 : 14 + spread(i, 5, 12)
    return {
      ...{ url, keywords, visits: Math.max(1, Math.round(base * drift)) },
      top10: Math.round(keywords * (good ? 0.55 : 0.1)),
      risen: good ? 24 - i : spread(i, 3, 5),
      fallen: good ? spread(i, 3, 9) : 3 + spread(i, 5, 9),
    }
  })
  pages.push({
    ...{ url: `https://${rival}/rasenrechner/`, visits: 640, keywords: 72 },
    ...{ top10: 31, risen: 9, fallen: 4 },
  })
  const day = iso(today - (change < 1 ? 35 : 2) * dayMs)
  const measured = (words: number, tables: number, more: Partial<Features>): Features => ({
    ...none,
    ...{ words, tables, subheadings: 5, images: 4, textLinks: 7, lists: 2, depth: 2 },
    ...more,
  })
  return {
    ...{ rival, own, today: iso(today), basis: 'visits' },
    listing: { day, total: 260, visits: 14200, byKeywords: true },
    history: Array.from({ length: 12 }, (_, m) => ({
      month: iso(Date.UTC(2026, m, 1)),
      visits: 7400 + m * 520 + spread(m, 5, 7) * 130,
      keywords: 1900 + m * 74,
    })),
    pages,
    sitemap: all.map(({ url, i }) => ({ url, images: 2, changed: iso(today - (20 + i * 11) * dayMs) })),
    read: listed.map(({ url, good, i, t }) => ({
      ...{ url, finalUrl: url, title: titleOf(url), published: iso(today - (90 + i * 17) * dayMs) },
      features: measured(
        good ? 1650 + spread(i, 7, 13) * 45 : 880 + spread(i, 7, 13) * 40,
        good ? 2 + (i % 2) : i % 4 === 0 ? 1 : 0,
        {
          images: good ? 9 + (i % 4) : 3 + (i % 4),
          steps: good ? i % 5 !== 0 : i % 4 === 0,
          video: (i + t) % 3 === 0,
          author: true,
          dateShown: i % 2 === 0,
          ageDays: 90 + i * 17,
        },
      ),
    })),
    keywords: listed
      .filter(({ good }) => good)
      .flatMap(({ url, slug, i }) =>
        ['', ' anleitung', ' zeitpunkt'].map((tail, k) => ({
          ...{ phrase: slug.replaceAll('-', ' ') + tail, url },
          ...{ position: 2 + ((i + k * 3) % 8), visits: Math.round(120 / (k + 1)) },
          ...{ volume: 2400 - i * 110 - k * 500, difficulty: 14 + ((i * 7 + k * 5) % 40) },
          intent: 'informational' as const,
        })),
      )
      .map((row) => ({ ...row, volume: Math.max(90, row.volume) })),
    ownPages: ownPaths.map((path, i) => ({
      url: `https://${own}${path}`,
      title: titleOf(path),
      article: true,
      incoming: 3 + i,
      visits: 20 + i * 4,
      keywords: 6 + i,
      features: measured(720 + i * 30, 0, { images: 3, steps: false, textLinks: 12, lists: 4 }),
    })),
    authority: { rival: 320, own: 190 },
    // Balcony articles do not fit what the own website offers.
    fitTerms: ['rosen', 'rasen', 'beete', 'kompost', 'teich', 'rasenrechner'],
    pageFacts: Object.fromEntries(
      listed
        .filter(({ i }) => i < 6)
        .map(({ url, i, slug }) => [
          pageKey(url),
          {
            ...{ top10Terms: null, links: 14 - i * 2, sourceKeys: ['links'] },
            quote: i === 0 ? slug.replaceAll('-', ' ') + ' in fünf Schritten' : null,
          },
        ]),
    ),
  }
}
const ownPaths = [
  '/blog/rosen-schneiden/',
  '/blog/rosen-pflanzen/',
  '/blog/rosen-duengen/',
  '/blog/rasen-vertikutieren/',
  '/blog/rasen-saeen/',
  '/blog/tomaten-pflanzen/',
  '/blog/kompost-anlegen/',
]
const titleOf = (path: string) =>
  path
    .split('/')
    .at(-2)!
    .split('-')
    .map((word) =>
      word
        .replaceAll('ae', 'ä')
        .replaceAll('oe', 'ö')
        .replace(/(?<!a)ue/g, 'ü'),
    )
    .map((word) => word[0]!.toUpperCase() + word.slice(1))
    .join(' ')

const market = {
  ...{ market: 'DE', language: 'de', device: 'desktop' },
  ...{ location: null, engine: 'google' },
} as const

// The own website after an audit, with the pages a task can lead to.
async function auditOf({ admin, site, db, epoch, urls, owner }: Seed) {
  const worker = await openDatabase({ url: urls.worker, role: 'worker', epoch, policy })
  const { operationId } = await startAudit(db, owner, site, randomUUID(), {
    ...{ mode: 'sample', pageLimit: 25 },
  })
  try {
    await processAudit(worker, sampleSource, operationId)
  } finally {
    await worker.close()
  }
  const { auditId } = await getOperation(db, owner, site, operationId)
  await admin.query(
    `WITH address AS (INSERT INTO data.url_ref(workspace_id,normalization,path)
      SELECT $1,1,p FROM unnest($3::text[]) p RETURNING id,path)
     INSERT INTO data.audit_page(workspace_id,audit_id,url_id,ordinal,status,facts,issues,incoming,outgoing)
     SELECT $1,$2,id,1000+row_number() OVER (ORDER BY path),200,
      (SELECT facts FROM data.audit_page WHERE audit_id=$2 AND ordinal=0)
       ||jsonb_build_object('title',initcap(replace(split_part(path,'/',3),'-',' '))),'{}'::text[],3,0
     FROM address`,
    [site, auditId, ownPaths],
  )
  return auditId
}

type Local = Awaited<ReturnType<typeof local>>
type Seed = Pick<Local, 'db' | 'epoch' | 'urls'> & {
  admin: Client
  site: Local['fixture']['a']
  org: string
  owner: Local['fixture']['owner']
  period: { from: string; to: string }
  now: number
}
export type Saved = { id: string; number: number; pages: StudyPage[] }

// Two finished runs of the same competitor. The second one compares itself with the first.
export async function savedStudies(seed: Seed) {
  const { admin, site, org, period, now } = seed
  const audit = await auditOf(seed)
  const scope = { host: rival, market, period, filter: {} }
  const save = async (back: number, before: Saved | undefined, state: 'completed' | 'partial') => {
    const at = now - back * dayMs
    const day = iso(at - 2 * dayMs)
    const sources: StudySource[] = [
      ...(['pages', 'keywords', 'links'] as const).map((kind) => ({
        ...{ key: kind, kind, day, partial: kind === 'pages' },
      })),
      { key: 'content', kind: 'content', day: iso(at), partial: false },
      { key: 'public', kind: 'public', day: iso(at), partial: false },
    ]
    const { result, pages } = evaluate(
      studyInput(at, before ? 1 : 0.6),
      before?.pages ?? [],
      sources,
      'de',
    )
    const id = randomUUID()
    const { rows } = await admin.query<{ number: string }>(
      `INSERT INTO jobs.competitor_study(id,workspace_id,organization_id,customer_id,actor,epoch,stamp,generation,
        request_id,input_hash,host,scope,number,source_refs,previous_id,state,reason,planned,read,skipped,
        due_at,deadline,created_at,finished_at,expires_at)
       SELECT $1,s.id,s.organization_id,s.customer_id,$3,(SELECT gen_random_uuid()),'test',gen_random_uuid(),
        gen_random_uuid(),'test',$4,$5,(SELECT coalesce(max(c.number),0)+1 FROM jobs.competitor_study c WHERE c.workspace_id=s.id),$6,$7,$8,$9,108,$10,$11,
        $12,$12,$12::bigint-240000,$12::bigint,$12::bigint-240000+7776000000 FROM app.workspace s WHERE s.id=$2 AND s.organization_id=$13
       RETURNING number`,
      [
        ...[id, site, seed.owner.subject, rival, JSON.stringify(scope)],
        JSON.stringify({ channel: 'app', docs: [], ranks: [], features: ['content'], audit }),
        ...[before?.id ?? null, state, state === 'partial' ? 'throttled' : null],
        ...[state === 'partial' ? 74 : 108, state === 'partial' ? 34 : 0, at, org],
      ],
    )
    await admin.query(
      `INSERT INTO data.competitor_study_page(workspace_id,run_id,page_key,url,status,projection)
       SELECT $1,$2,p->>'key',p#>>'{page,url}','listed',p->'page' FROM jsonb_array_elements($3::jsonb) p`,
      [site, id, JSON.stringify(pages.map((page) => ({ key: pageKey(page.url), page })))],
    )
    await admin.query(
      `INSERT INTO data.competitor_study_result(workspace_id,run_id,result,wording_state) VALUES($1,$2,$3,'idle')`,
      [site, id, JSON.stringify({ ...result, previousId: before?.id ?? null })],
    )
    return { id, number: Number(rows[0]!.number), pages }
  }
  const first = await save(35, undefined, 'completed')
  const second = await save(0, first, 'completed')
  return { first, second, partial: () => save(0.01, second, 'partial') }
}
