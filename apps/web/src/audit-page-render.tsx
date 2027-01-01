import type { ReactNode } from 'react'
import { Badge, CardEmpty, DataTable, Panel, type Tone } from '@crawlfoundry/ui'
import type { Observations, RenderGroup, RenderSummary } from '@crawlfoundry/contracts/evidence'
import { usePage } from './context.ts'
import { ListFrame } from './audit-frame.tsx'
import { Donut, percent, type Slice } from './audit-statistics-charts.tsx'
import { StatusMark, type Mark } from './audit-status-mark.tsx'

type Row = [label: string, value: ReactNode, mark: Mark]

// Rule set 11. Raw HTML against the rendered DOM of a page the site crawl rendered.
// Only the values that differ are stored, so equal values stay out of the block.
export function RenderComparison({ facts: f }: { facts: Observations }) {
  const { t, locale } = usePage()
  const r = f.render
  if (!r) return null
  const n = (value: number | undefined) => (value ?? 0).toLocaleString(locale)
  const yesNo = (value: boolean | undefined) => t(value ? 'yes' : 'no')
  const change = (before: ReactNode, after: ReactNode) =>
    before === after ? (
      t('rdChangedValue')
    ) : (
      <>
        <bdi>{before}</bdi> → <bdi>{after}</bdi>
      </>
    )
  const status: Row = r.failure
    ? [t('rdState'), t(`rdFailure_${r.failure}`), 'review']
    : [
        t('rdState'),
        t(r.deadline ? 'rdRenderedDeadline' : 'rdRendered', { ms: n(r.ms) }),
        r.deadline ? 'review' : 'ok',
      ]
  const limitations = (): Row[] => {
    const rows: Row[] = []
    if (r.incomplete && !r.deadline) rows.push([t('rdIncomplete'), t('yes'), 'review'])
    if (r.linksLimited) rows.push([t('auLinks'), t('auNotChecked'), 'review'])
    if (r.structuredLimited) rows.push([t('auStructured'), t('auNotChecked'), 'review'])
    if ((r.errors || r.hydration) && (r.blocked || r.unserved))
      rows.push([t('rdDependency'), '–', 'review'])
    return rows
  }
  const rows: Row[] = [
    [t('rdWhy'), t(`rdWhy_${r.why}`), 'tracked'],
    status,
    ...(r.redirect ? [[t('rdRedirect'), t('yes'), 'review'] as Row] : []),
    ...(r.title !== undefined
      ? [[t('auTitle'), change(f.title ?? '–', r.title ?? '–'), 'review'] as Row]
      : []),
    ...(r.noindex !== undefined
      ? [['noindex', change(yesNo(f.noindex), yesNo(r.noindex)), 'review'] as Row]
      : []),
    ...(r.canonical !== undefined || r.canonicalPath !== undefined
      ? [
          [
            t('auCanonicalStatus'),
            change(
              f.technical?.canonicalPath ?? t(`auCanonical_${f.technical?.canonical ?? 'none'}`),
              r.canonicalPath ?? t(`auCanonical_${r.canonical ?? f.technical?.canonical ?? 'none'}`),
            ),
            'review',
          ] as Row,
        ]
      : []),
    ...(r.headings !== undefined ? [['H1', change(n(f.headings), n(r.headings)), 'review'] as Row] : []),
    ...(r.elements !== undefined
      ? [[t('auBrowserElements'), change(n(r.rawElements), n(r.elements)), 'tracked'] as Row]
      : []),
    ...(r.words !== undefined
      ? [[t('auWords'), change(n(f.content?.words), n(r.words)), 'tracked'] as Row]
      : []),
    ...(r.added
      ? [
          [
            t('rdAdded'),
            n(r.added) + (r.addedPaths?.length ? ' · ' + r.addedPaths.join(', ') : ''),
            'review',
          ] as Row,
        ]
      : []),
    ...(r.removed ? [[t('rdRemoved'), n(r.removed), 'review'] as Row] : []),
    ...(r.unknown ? [[t('rdUnknown'), n(r.unknown), 'review'] as Row] : []),
    ...(r.structured !== undefined
      ? [[t('auEntities'), change(n(f.structured?.entities), n(r.structured)), 'review'] as Row]
      : []),
    ...(r.errors || r.hydration
      ? [[t('rdErrors'), n((r.errors ?? 0) + (r.hydration ?? 0)), 'review'] as Row]
      : []),
    ...(r.blocked
      ? [
          [
            t('rdBlocked'),
            n(r.blocked) + (r.blockedPaths?.length ? ' · ' + r.blockedPaths.join(', ') : ''),
            'review',
          ] as Row,
        ]
      : []),
    ...limitations(),
    ...(r.unserved ? [[t('rdUnserved'), n(r.unserved), 'tracked'] as Row] : []),
  ]
  const mark: Mark = rows.some((row) => row[2] === 'review') ? 'review' : 'ok'
  return (
    <Panel className="ax-tech" title={t('rdTitle')} tools={<StatusMark mark={mark} />}>
      <dl>
        {rows.map(([label, value, rowMark]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
            <dd>
              <StatusMark mark={rowMark} />
            </dd>
          </div>
        ))}
      </dl>
    </Panel>
  )
}

type Outcome = RenderGroup['decision'] | 'rest'
type RenderRow = {
  key: string
  outcome: Outcome
  // Shows which pages are meant. Without it the row stands for all templates of its outcome.
  path?: string
  templates: number
  pages: number
  rendered: number
  notes: string[]
}
const outcomeTone: Record<Outcome, Tone> = {
  render: 'amber',
  failed: 'red',
  open: 'neutral',
  rest: 'neutral',
  html: 'teal',
}
// What needs a look comes first, what is fine last.
const outcomes: Outcome[] = ['render', 'failed', 'open', 'rest', 'html']

// One row per template that needs something. Templates share a path pattern when their pages are
// built differently, so rows without an example page join per pattern. All templates whose HTML is
// enough are one row, and so are those of a crawl that renders every page without a decision.
function useRenderRows(s: RenderSummary) {
  const { t, locale } = usePage()
  const n = (value: number) => value.toLocaleString(locale)
  const rows = new Map<string, RenderRow & { failed: number; reasons: Set<string> }>()
  const add = (row: Omit<RenderRow, 'notes'>, failed = 0, reasons: string[] = []) => {
    const same = rows.get(row.key) ?? { ...row, notes: [], failed: 0, reasons: new Set<string>() }
    if (rows.has(row.key)) {
      same.templates += row.templates
      same.pages += row.pages
      same.rendered += row.rendered
    }
    same.failed += failed
    for (const reason of reasons) same.reasons.add(reason)
    rows.set(row.key, same)
  }
  for (const { decision, pattern, example, pages, rendered, failed, reasons } of s.list) {
    const single = decision !== 'html' && s.mode === 'auto'
    const path = single ? (example ?? pattern) : undefined
    add(
      {
        key: decision + ' ' + (path ?? ''),
        outcome: decision,
        ...(path && { path }),
        templates: 1,
        pages,
        rendered,
      },
      failed,
      single ? reasons.filter((r) => r !== 'failed').map((r) => t(`rdReason_${r}`)) : [],
    )
  }
  const listed = s.list.reduce((sum, group) => sum + group.pages, 0)
  const renderedListed = s.list.reduce((sum, group) => sum + group.rendered, 0)
  if (s.groups > s.list.length)
    add({
      key: 'rest',
      outcome: 'rest',
      templates: s.groups - s.list.length,
      pages: Math.max(0, s.pages - listed),
      rendered: Math.max(0, s.rendered - renderedListed),
    })
  return [...rows.values()]
    .map((row): RenderRow => ({
      ...row,
      notes: [...row.reasons, ...(row.failed ? [t('rdGroupFailed', { count: n(row.failed) })] : [])],
    }))
    .sort((a, b) => outcomes.indexOf(a.outcome) - outcomes.indexOf(b.outcome) || b.pages - a.pages)
}

// Rule set 11. How the site crawl rendered: how many pages need JavaScript, then which.
export function RenderRun({ summary: s }: { summary: RenderSummary }) {
  const { t, locale } = usePage()
  const n = (value: number) => value.toLocaleString(locale)
  const rows = useRenderRows(s)
  const name = (outcome: Outcome) =>
    outcome === 'render' && s.mode === 'all' ? t('rdAll') : t(`rdDecision_${outcome}`)
  const tone = (outcome: Outcome) =>
    outcome === 'render' && s.mode === 'all' ? 'blue' : outcomeTone[outcome]
  const state =
    s.state === 'partial'
      ? t(`rdStop_${s.stop ?? 'time'}`)
      : s.state === 'unavailable'
        ? t('rdUnavailable')
        : undefined
  const shares: Slice[] = outcomes.flatMap((outcome) => {
    const value = rows.reduce((sum, row) => sum + (row.outcome === outcome ? row.pages : 0), 0)
    // What was found to be so stays in the legend, also with no page.
    const always = s.mode === 'auto' && (outcome === 'render' || outcome === 'html')
    return value || always ? [{ key: outcome, label: name(outcome), value, tone: tone(outcome) }] : []
  })
  const main = s.mode === 'all' ? 'render' : 'html'
  const share = shares.find((slice) => slice.key === main)?.value ?? 0
  return (
    <ListFrame
      className="cr-render"
      title={t('rdRunTitle')}
      tools={
        (s.pages > 0 || state) && (
          <span
            className="sub"
            title={[
              t(s.mode === 'all' ? 'rdModeAll' : 'rdModeAuto'),
              t('rdTemplates', { count: s.groups }),
              ...(s.control ? [t('rdControl', { count: n(s.control), hits: n(s.controlHits) })] : []),
            ].join(' · ')}
          >
            {state ? (
              <Badge tone="amber">{state}</Badge>
            ) : (
              t('rdRunCounts', { rendered: n(s.rendered), pages: n(s.pages) })
            )}
          </span>
        )
      }
      lead={
        s.pages > 0 && (
          <Donut
            label={t('rdRunTitle')}
            total={s.pages}
            figure={percent(share, s.pages, locale)}
            caption={name(main)}
            rows={shares}
          />
        )
      }
    >
      <DataTable
        caption={t('rdRunTitle')}
        rows={rows}
        identify={(row) => row.key}
        empty={<CardEmpty text={t('rdNoGroups')} />}
        columns={[
          {
            id: 'result',
            title: t('rdResult'),
            mobile: true,
            display: (row) => <Badge tone={tone(row.outcome)}>{name(row.outcome)}</Badge>,
          },
          {
            id: 'template',
            title: t('rdTemplate'),
            mobile: true,
            display: (row) => (
              <span
                className="cr-template"
                title={[row.path, ...row.notes].filter(Boolean).join(' · ') || undefined}
              >
                {row.path && <bdi className="ax-asset-path">{row.path}</bdi>}
                {(!row.path || row.templates > 1) && (
                  <span className="sub">{t('rdTemplates', { count: row.templates })}</span>
                )}
                {row.notes.length > 0 && <span className="sub">{row.notes.join(', ')}</span>}
              </span>
            ),
          },
          {
            id: 'pages',
            title: t('rdPages'),
            numeric: true,
            mobile: true,
            display: (row) => n(row.pages),
          },
          {
            id: 'rendered',
            title: t('rdRenderedShort'),
            numeric: true,
            display: (row) => n(row.rendered),
          },
        ]}
      />
    </ListFrame>
  )
}
