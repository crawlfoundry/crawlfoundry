import type { ReactNode } from 'react'
import { Badge, Panel, type Tone } from '@crawlfoundry/ui'
import type { Observations, RenderGroup, RenderSummary } from '@crawlfoundry/contracts/evidence'
import { usePage } from './context.ts'
import { StatusMark, type Mark } from './audit-page-technical.tsx'

type Row = [label: string, value: ReactNode, mark: Mark]

// Rule set 11. Raw HTML against the rendered DOM of a page the site crawl rendered.
// Only the values that differ are stored, so equal values stay out of the block.
export function RenderComparison({ facts: f }: { facts: Observations }) {
  const { t, locale } = usePage()
  const r = f.render
  if (!r) return null
  const n = (value: number | undefined) => (value ?? 0).toLocaleString(locale)
  const yesNo = (value: boolean | undefined) => t(value ? 'yes' : 'no')
  const change = (before: ReactNode, after: ReactNode) => (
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
  const rows: Row[] = [
    [t('rdWhy'), t(`rdWhy_${r.why}`), 'tracked'],
    status,
    ...(r.redirect ? [[t('rdRedirect'), t('yes'), 'review'] as Row] : []),
    ...(r.title !== undefined
      ? [[t('auTitle'), change(f.title ?? t('auMissing'), r.title ?? t('auMissing')), 'review'] as Row]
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
    ...(r.unknown ? [[t('rdUnknown'), n(r.unknown), 'review'] as Row] : []),
    ...(r.structured !== undefined
      ? [[t('auBlocks'), change(n(f.structured?.entities), n(r.structured)), 'review'] as Row]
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

const decisionTone: Record<RenderGroup['decision'], Tone> = {
  render: 'amber',
  html: 'teal',
  failed: 'red',
  open: 'neutral',
}
// Rule set 11. How the site crawl rendered: templates with their decision and why.
export function RenderRun({ summary: s }: { summary: RenderSummary }) {
  const { t, locale } = usePage()
  const n = (value: number) => value.toLocaleString(locale)
  const state =
    s.state === 'partial'
      ? t(`rdStop_${s.stop ?? 'time'}`)
      : s.state === 'unavailable'
        ? t('rdUnavailable')
        : t(s.mode === 'all' ? 'rdModeAll' : 'rdModeAuto')
  return (
    <Panel
      className="audit-table cr-render"
      title={t('rdRunTitle')}
      tools={
        <span className="as-tools sub">
          {t('rdRunCounts', { rendered: n(s.rendered), pages: n(s.pages), groups: n(s.groups) })}
          {s.control > 0 && ' · ' + t('rdControl', { count: n(s.control), hits: n(s.controlHits) })}
          {' · '}
          {state}
        </span>
      }
    >
      {s.list.length ? (
        <ul className="ax-asset-list">
          {s.list.map((group, index) => (
            <li key={group.pattern + '/' + index}>
              <Badge tone={decisionTone[group.decision]}>{t(`rdDecision_${group.decision}`)}</Badge>
              <div className="ax-asset-main">
                <bdi className="ax-asset-path">{group.pattern}</bdi>
                <span className="sub small">
                  {[
                    t('rdGroupCounts', { pages: n(group.pages), rendered: n(group.rendered) }),
                    ...(group.failed ? [t('rdGroupFailed', { count: n(group.failed) })] : []),
                    ...group.reasons.map((reason) => t(`rdReason_${reason}`)),
                  ].join(' · ')}
                </span>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="audit-foot sub">{t('rdNoGroups')}</p>
      )}
    </Panel>
  )
}
