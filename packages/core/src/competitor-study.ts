import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  StudyPlan,
  StudyScope,
  StudyStart,
  StudyHead,
  StudyHeads,
  StudyList,
  StudyDetail,
  StudyRows,
  StudySlice,
  StudyId,
  StudyTarget,
  StudyWatch,
  StudyNotices,
  type StudySource,
} from '@crawlfoundry/contracts/competitor-study'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import { pageKey, readDocs } from '@crawlfoundry/contracts/domain-view'
import {
  competitorAnalysis,
  competitorStudy as records,
  domainProfile,
  studySources,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { digest, Fault } from './access.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { project, sourceList, sample } from './competitor-study-run.ts'
export { processStudy, maintainStudies } from './competitor-study-run.ts'
export { studyTexts, processStudyText, studyTextSource } from './competitor-study-text.ts'

function classify(
  row: domainProfile.Document,
  domain: string,
  scope: StudyScope,
  side: 'own' | 'rival',
) {
  const d = readDocs([row], domain, scope.market)
  const part = d.pages
    ? 'pages'
    : d.ranked
      ? 'ranked'
      : d.linkPages
        ? 'linkPages'
        : d.linkTotals
          ? 'linkTotals'
          : d.history
            ? 'history'
            : d.totals
              ? 'totals'
              : side === 'own' && d.gaps.has(marketDomain(scope.host))
                ? 'gap'
                : null
  if (!part) return
  const kind: StudySource['kind'] = part.startsWith('link')
    ? 'links'
    : part === 'gap' || part === 'ranked'
      ? 'keywords'
      : 'pages'
  return {
    id: row.id,
    site: row.workspace_id,
    at: row.updated_at,
    day: row.day,
    list: row.list,
    page: row.page,
    whole: row.whole,
    total: row.total,
    kind,
    part,
    side,
  } satisfies studySources.Ref
}
async function documents(tx: Tx, s: Scope, scope: StudyScope) {
  const selected: studySources.Ref[] = []
  const docs: studySources.Inputs['docs'] = []
  for (const side of ['rival', 'own'] as const) {
    const domain = marketDomain(side === 'rival' ? scope.host : s.domain)
    const rows = await domainProfile.documents(
      tx,
      s,
      [domain],
      ['domainReport', 'domainSnapshot', 'linkReport'],
      scope.period.to,
      2,
      { depth: 10 },
    )
    const active = new Map<string, Set<string>>()
    for (const row of rows) {
      if (row.day < scope.period.from) continue
      const ref = classify(row, domain, scope, side)
      if (!ref) continue
      const seen = active.get(ref.part) ?? new Set<string>()
      if (
        !seen.has(ref.list) &&
        seen.size >= (side === 'rival' && ['pages', 'ranked'].includes(ref.part) ? 2 : 1)
      )
        continue
      seen.add(ref.list)
      active.set(ref.part, seen)
      selected.push({
        ...ref,
        whole:
          ref.whole &&
          rows.filter((r) => r.list === row.list && r.kind === row.kind).length >= row.parts,
      })
      docs.push({ id: row.id, kind: row.kind, body: row.body })
    }
  }
  return { selected, docs }
}
async function selection(tx: Tx, s: Scope, scope: StudyScope) {
  if (!(await competitorAnalysis.confirmedHost(tx, s, scope.host))) throw new Fault('not_found')
  const { info, reuse } = await studySources.inventory(tx, s, scope)
  const { selected, docs } = await documents(tx, s, scope)
  const points = await competitorAnalysis.studyPoints(tx, s, scope)
  const rows = points.filter((p) => p.profile === points[0]?.profile).slice(0, 5000)
  const older =
    rows.every((r) => r.prior) &&
    !selected.some((r) => r.side === 'rival' && ['ranked', 'pages'].includes(r.part))
  const ranks = [
    ...new Map(
      rows.map(({ id, profile, day, at, prior }) => [
        id,
        { id, profile, day, at, ...(older && prior ? { prior } : {}) },
      ]),
    ).values(),
  ]
  const features: studySources.Selection['features'] = []
  if (info.knowledge) features.push('knowledge')
  if (info.audit) features.push('content')
  if (selected.some((d) => d.kind === 'links')) features.push('backlinks')
  const refs: studySources.Selection = {
    features,
    ranks,
    docs: selected,
    audit: info.audit,
    channel: info.channel,
    planned: 0,
    day: scope.period.to,
    series: '',
    complete: false,
    truncated: points.length > 5000,
  }
  const data: studySources.Inputs = {
    scope,
    refs,
    own: s.domain,
    automatic: false,
    maps: false,
    deadline: 0,
    createdAt: Date.now(),
    reason: null,
    previous: [],
    previousId: null,
    docs,
    offers: [],
    ownPages: [],
    priorHits: [],
    hits: rows.flatMap((p) =>
      p.url && p.position ? [{ url: p.url, phrase: p.phrase, position: p.position }] : [],
    ),
  }
  const { input, partial, primary } = project(data)
  const urls = sample(input)
  refs.planned = urls.length
  refs.day = input.listing.day
  refs.complete = !partial
  refs.series = digest(
    JSON.stringify([
      input.basis,
      primary?.part ?? 'hits',
      primary?.part === 'ranked'
        ? input.keywords.map((k) => k.phrase).sort()
        : primary
          ? null
          : ranks.map((r) => [r.id, r.profile]),
    ]),
  )
  const held = new Set(reuse.keys)
  const missing: StudyPlan['missing'] = []
  for (const name of ['pages', 'keywords', 'linkPages', 'gap'] as const) {
    if (
      !selected.some(
        (d) =>
          d.side === (name === 'gap' ? 'own' : 'rival') &&
          d.part === (name === 'keywords' ? 'ranked' : name),
      )
    )
      missing.push(name)
  }
  const plan = StudyPlan.parse({
    scope,
    missing,
    sources: sourceList(data, partial),
    planned: refs.planned,
    reused: Math.min(refs.planned, urls.filter((p) => held.has(pageKey(p.url))).length),
    active: reuse.active,
  })
  return { refs, plan }
}
const lookup = z.union([StudyId, z.strictObject({ number: z.int().positive() })])
function required<T>(value: T | null | undefined) {
  if (value == null) throw new Fault('not_found')
  return value
}
export function studyService(db: Database) {
  function query<I extends z.ZodType<object>, O extends z.ZodType>(
    op: Parameters<typeof records.read>[2],
    input: I,
    out: O,
  ) {
    return (actor: Principal, site: WorkspaceId, q: z.output<I>) =>
      moduleQuery('keywords', db, actor, site, out, async (tx, s) => {
        const value = required(await records.read(tx, s, op, input.parse(q)))
        return out.parse(value) as z.input<O>
      })
  }
  function change<I extends z.ZodType<object>, O extends z.ZodType>(
    op: 'cancel' | 'watch' | 'seen',
    input: I,
    out: O,
  ) {
    return (actor: Principal, site: WorkspaceId, q: z.output<I>) =>
      moduleCommand('keywords', db, actor, site, async (tx, s) =>
        out.parse(required(await records.command(tx, s, op, input.parse(q)))),
      )
  }
  return {
    plan: (actor: Principal, site: WorkspaceId, q: StudyScope) =>
      moduleQuery(
        'keywords',
        db,
        actor,
        site,
        StudyPlan,
        async (tx, s) => (await selection(tx, s, StudyScope.parse(q))).plan,
      ),
    start: (actor: Principal, site: WorkspaceId, q: StudyStart) =>
      moduleCommand('keywords', db, actor, site, async (tx, s, queue) => {
        const input = StudyStart.parse(q)
        const { refs } = await selection(tx, s, input.scope)
        const result = await records.start(tx, s, queue, input, refs)
        return required(result)
      }),
    list: query('list', StudyList, StudyHeads),
    detail: query('detail', lookup, StudyDetail),
    rows: query('rows', StudySlice, StudyRows),
    watchState: query('watch', StudyScope, StudyWatch),
    notices: query('notices', z.strictObject({}), StudyNotices),
    watch: change('watch', StudyWatch, StudyWatch),
    seen: change('seen', StudyId, StudyHead),
    cancel: change('cancel', StudyId, StudyHead),
    target: (actor: Principal, site: WorkspaceId, q: StudyTarget) =>
      moduleCommand('keywords', db, actor, site, async (tx, s) => {
        const { id, idea, page } = StudyTarget.parse(q)
        return records.bindStudyTarget(tx, s, id, idea, page)
      }),
    released: query('release', StudyId, z.boolean()),
  }
}
