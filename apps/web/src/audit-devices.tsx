import type { ReactNode } from 'react'
import { Badge, Panel, Segments, type Tone } from '@crawlfoundry/ui'
import type { AuditId, UrlId } from '@crawlfoundry/contracts/access'
import type { DeviceGroup, DeviceSummary } from '@crawlfoundry/contracts/devices'
import type { DeviceFacts, Observations } from '@crawlfoundry/contracts/evidence'
import { usePage } from './context.ts'
import { useSiteQuery } from './feature-state.tsx'
import { ListFrame } from './audit-frame.tsx'
import { StatusMark, type Mark } from './audit-status-mark.tsx'

// Rule set 13. Every crawl fetches its pages as mobile, as Google indexes them, and
// the desktop version only where it can differ. The address carries ?device=desktop.
// Pages without a stored difference show the mobile values for both devices.
export function useDevice() {
  const { search } = usePage()
  return search.device === 'desktop' ? 'desktop' : 'mobile'
}

export function useDevices(auditId: AuditId | undefined, enabled = true) {
  const { client } = usePage()
  return useSiteQuery(
    ['audit-devices', auditId],
    (signal) => client.devices(auditId as AuditId, signal),
    enabled && !!auditId,
  )
}

// The compact switch in the Site Audit header row. all: real visitors are also known without
// their kind of device.
export function DeviceToggle({ all = false }: { all?: boolean }) {
  const { t, search, openSite, site } = usePage()
  const device = useDevice()
  return (
    <Segments
      label={t('dvToggle')}
      value={all && search.device === 'all' ? 'all' : device}
      options={[
        ...(all ? [{ value: 'all' as const, label: t('csAll'), icon: 'devices' as const }] : []),
        { value: 'desktop', label: t('dvDesktop'), icon: 'monitor' },
        { value: 'mobile', label: t('dvMobile'), icon: 'phone' },
      ]}
      change={(value) =>
        openSite(site, '/audit', { ...search, device: value === 'mobile' ? undefined : value })
      }
    />
  )
}

type Row = [label: string, value: ReactNode, mark: Mark]
// Page detail: the differing desktop values of one page. Nothing when both versions
// match or the page was not compared.
export function DeviceComparison({
  auditId,
  urlId,
  facts: f,
}: {
  auditId: AuditId
  urlId: UrlId
  facts: Observations
}) {
  const { t, locale } = usePage()
  const devices = useDevices(auditId)
  const d: DeviceFacts | undefined = devices.data?.pages.find((page) => page.urlId === urlId)?.device
  if (!d) return null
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
  const differences = (): Row[] => {
    const rows: Row[] = []
    if (d.contentLimited) rows.push([t('dvMissingWords'), t('auNotChecked'), 'review'])
    if (d.linksLimited) rows.push([t('auLinks'), t('auNotChecked'), 'review'])
    if (d.structuredLimited) rows.push([t('auStructured'), t('auNotChecked'), 'review'])
    if (d.missingWords) rows.push([t('dvMissingWords'), n(d.missingWords), 'review'])
    if (d.missingType) rows.push([t('dvMissingType'), d.missingType, 'review'])
    return rows
  }
  const rows: Row[] = [
    [t('dvWhy'), t(`dvWhy_${d.why}`), 'tracked'],
    ...(d.failure ? [[t('dvFailure'), t(`dvFailure_${d.failure}`), 'review'] as Row] : []),
    ...(d.status !== undefined ? [['HTTP', change('200', String(d.status)), 'review'] as Row] : []),
    ...(d.title !== undefined
      ? [[t('auTitle'), change(f.title ?? '–', d.title ?? '–'), 'review'] as Row]
      : []),
    ...(d.description !== undefined
      ? [[t('dvDescription'), change(f.description ?? '–', d.description ?? '–'), 'review'] as Row]
      : []),
    ...(d.noindex !== undefined
      ? [['noindex', change(yesNo(f.noindex), yesNo(d.noindex)), 'review'] as Row]
      : []),
    ...(d.canonical !== undefined || d.canonicalPath !== undefined
      ? [
          [
            t('auCanonicalStatus'),
            change(
              f.technical?.canonicalPath ?? t(`auCanonical_${f.technical?.canonical ?? 'none'}`),
              d.canonicalPath ?? t(`auCanonical_${d.canonical ?? f.technical?.canonical ?? 'none'}`),
            ),
            'review',
          ] as Row,
        ]
      : []),
    ...(d.headings !== undefined ? [['H1', change(n(f.headings), n(d.headings)), 'review'] as Row] : []),
    ...(d.words !== undefined
      ? [[t('auWords'), change(n(f.content?.words), n(d.words)), 'tracked'] as Row]
      : []),
    ...(d.added
      ? [
          [
            t('dvAdded'),
            n(d.added) + (d.addedPaths?.length ? ' · ' + d.addedPaths.join(', ') : ''),
            'review',
          ] as Row,
        ]
      : []),
    ...(d.structured !== undefined
      ? [[t('auEntities'), change(n(f.structured?.entities), n(d.structured)), 'review'] as Row]
      : []),
    ...(d.viewport !== undefined
      ? [[t('dvViewport'), change(yesNo(f.technical?.viewport), yesNo(d.viewport)), 'review'] as Row]
      : []),
    ...differences(),
    ...(d.gained?.length
      ? [[t('dvGained'), d.gained.map((rule) => t(rule)).join(', '), 'review'] as Row]
      : []),
    ...(d.lost?.length
      ? [[t('dvLost'), d.lost.map((rule) => t(rule)).join(', '), 'tracked'] as Row]
      : []),
  ]
  const mark: Mark = rows.some((row) => row[2] === 'review') ? 'review' : 'ok'
  return (
    <Panel className="ax-tech" title={t('dvTitle')} tools={<StatusMark mark={mark} />}>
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

const decisionTone: Record<DeviceGroup['decision'], Tone> = {
  desktop: 'amber',
  same: 'teal',
  failed: 'red',
  open: 'neutral',
}
// Overview, findings and pages in the desktop view: how the crawl compared both
// versions, which templates differ and which findings change on desktop. Shown only
// when a difference exists, otherwise the mobile values stand for both.
export function DeviceRun({ auditId, summary: s }: { auditId: AuditId; summary: DeviceSummary }) {
  const { t, locale } = usePage()
  const device = useDevice()
  const devices = useDevices(auditId, device === 'desktop')
  if (device !== 'desktop' || (!s.differing && !s.separate && !s.failed)) return null
  const n = (value: number) => value.toLocaleString(locale)
  const rules = (devices.data?.rules ?? []).filter((rule) => rule.gained || rule.lost)
  // Templates share a path pattern when their pages are built differently: one row per pattern.
  const groups = new Map<string, DeviceGroup>()
  for (const group of s.list) {
    if (group.decision === 'same') continue
    const key = group.decision + ' ' + group.pattern
    const same = groups.get(key)
    groups.set(
      key,
      same
        ? {
            ...same,
            pages: same.pages + group.pages,
            checked: same.checked + group.checked,
            differing: same.differing + group.differing,
            reasons: [...new Set([...same.reasons, ...group.reasons])],
          }
        : group,
    )
  }
  return (
    <ListFrame
      className="cr-device"
      title={t('dvRunTitle')}
      tools={
        <span className="as-tools sub">
          {t('dvRunCounts', { checked: n(s.checked), pages: n(s.pages), differing: n(s.differing) })}
          {s.state === 'partial' && ' · ' + t(`dvStop_${s.stop ?? 'time'}`)}
        </span>
      }
    >
      <ul className="ax-asset-list">
        {rules.map((rule) => (
          <li key={rule.rule}>
            <Badge tone={rule.gained ? 'amber' : 'teal'}>
              {rule.gained ? '+' + n(rule.gained) : '−' + n(rule.lost)}
            </Badge>
            <div className="ax-asset-main">
              <span className="ax-asset-path">{t(rule.rule)}</span>
              <span className="sub small">
                {t('dvRuleCounts', { gained: n(rule.gained), lost: n(rule.lost) })}
              </span>
            </div>
          </li>
        ))}
        {[...groups].map(([key, group]) => (
          <li key={key}>
            <Badge tone={decisionTone[group.decision]}>{t(`dvDecision_${group.decision}`)}</Badge>
            <div className="ax-asset-main">
              <bdi className="ax-asset-path">{group.pattern}</bdi>
              <span className="sub small">
                {[
                  t('dvGroupCounts', {
                    pages: n(group.pages),
                    checked: n(group.checked),
                    differing: n(group.differing),
                  }),
                  ...group.reasons.map((reason) => t(`dvReason_${reason}`)),
                ].join(' · ')}
              </span>
            </div>
          </li>
        ))}
      </ul>
    </ListFrame>
  )
}
