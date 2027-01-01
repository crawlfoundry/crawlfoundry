import { Button, Icon, Panel, type Tone } from '@crawlfoundry/ui'
import { ruleSeverity, type Rule } from '@crawlfoundry/contracts/evidence'
import type { PageInsight } from '@crawlfoundry/contracts/audit-insights'
import { usePage, type Search } from './context.ts'
import type { Label } from './messages.ts'
import type { Insight } from './audit-state.tsx'
import {
  checkGap,
  checkGroupRules,
  incomingCheck,
  pageChanges,
  pageIssueComparison,
  ruleChecked,
  severityCounts,
  type CheckGroup,
} from '@crawlfoundry/contracts/audit-export'

// label names the passed check, issue the failed one.
type Check = { label: string; issue: string; failed: boolean; tone: Tone; gap?: string | undefined }
// Long groups first in their column, short ones below them, for even columns.
const balanced: readonly (readonly CheckGroup[])[] = [
  ['crawl', 'media', 'international'],
  ['content', 'structured'],
  ['links'],
]
const titles: Record<CheckGroup | 'changes', Label> = {
  crawl: 'axGroupCrawl',
  content: 'axGroupContent',
  links: 'axGroupLinks',
  media: 'axGroupMedia',
  international: 'axGroupInternational',
  structured: 'axSchema',
  changes: 'axGroupChanges',
}

// Show the measured checks first and group the reasons for missing checks below.
function Group({ title, checks, open }: { title: string; checks: Check[]; open: () => void }) {
  const { t } = usePage()
  const failed = checks.filter((check) => check.failed)
  const gaps = checks.filter((check) => check.gap)
  const total = checks.length - gaps.length
  const tone: Tone = failed.some((c) => c.tone === 'red')
    ? 'red'
    : failed.length
      ? 'amber'
      : gaps.length
        ? 'blue'
        : 'teal'
  return (
    <section className={'ax-group ' + tone}>
      <h3>
        <span className="ax-dot" aria-hidden="true" />
        <span>{title}</span>
        <small>
          {failed.length
            ? t('axChecksFailed', { count: failed.length, total })
            : !total
              ? t('axNoChecks')
              : t(gaps.length ? 'axPassCount' : 'axChecksPassed', { total })}
        </small>
      </h3>
      {total > 0 && (
        <ul>
          {[...failed, ...checks.filter((check) => !check.failed && !check.gap)].map((check) => (
            <li key={check.label} className={check.failed ? check.tone : 'passed'}>
              {check.failed ? (
                <Button variant="link" onClick={open}>
                  <span className="ax-dot" aria-hidden="true" />
                  <span className="sr">{t('axCheckOpen')} · </span>
                  {check.issue}
                </Button>
              ) : (
                <>
                  <Icon name="done" />
                  <span className="sr">{t('axCheckOk')} · </span>
                  {check.label}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {gaps.length > 0 && (
        <details className="ax-gaps sub">
          <summary>{t('axUnchecked', { count: gaps.length })}</summary>
          <ul>
            {gaps.map((check) => (
              <li key={check.label}>
                {check.gap} · {check.label}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  )
}

function networkChecks(page: PageInsight, version: number | null, t: ReturnType<typeof usePage>['t']) {
  const incoming = incomingCheck(page)
  const graph = page.graph
  const linkChecks: Check[] = []
  if (incoming !== 'start') {
    linkChecks.push({
      label: t('axCheckIncoming'),
      issue: t('axCheckIncomingFail'),
      failed: incoming === 'absent',
      gap: incoming === 'sample' ? t('axNoSampleSource') : undefined,
      tone: 'amber',
    })
    if (graph) {
      const sources = page.facts?.links?.incoming
      const partial = sources === undefined || graph.sources !== sources
      linkChecks.push({
        label: t('axCheckReachable'),
        issue: t('axCheckReachableFail'),
        failed: !partial && graph.depth === null,
        gap: partial && graph.depth === null ? t('axGap_sample') : undefined,
        tone: 'amber',
      })
      if (graph.contentSources !== undefined)
        linkChecks.push({
          label: t('axCheckContentLinks'),
          issue: t('axCheckContentLinksFail'),
          failed: !partial && graph.contentSources === 0,
          gap: partial && !graph.contentSources ? t('axGap_sample') : undefined,
          tone: 'amber',
        })
    }
  }
  if (version !== null && version < 9)
    linkChecks.push({
      label: t('axCheckOutgoing'),
      issue: t('axCheckOutgoingFail'),
      failed: page.facts?.links?.body !== undefined && !page.outgoing,
      gap: page.facts?.links?.body === undefined ? t('axGap_sample') : undefined,
      tone: 'amber',
    })
  return linkChecks
}

// Status of every recorded check of one URL, grouped like the issue catalog.
// Link checks read the stored graph. Changes compare the previous comparable run.
export function PageChecks({
  data,
  page,
  version,
  go,
}: {
  data: Insight<'page'> | undefined
  page: PageInsight
  version: number | null
  go: (detail: Search['auditDetail']) => void
}) {
  const { t, locale } = usePage()
  const { error, warning } = severityCounts(page.issues)
  const incoming = incomingCheck(page)
  const ruleChecks = (rules: readonly Rule[]): Check[] =>
    rules.flatMap((rule): Check[] => {
      const failed = page.issues.includes(rule)
      if (!failed && !ruleChecked(rule, version)) return []
      if (
        !failed &&
        incoming === 'start' &&
        ['links_orphan', 'links_weak', 'links_navigation_only'].includes(rule)
      )
        return []
      const gap = checkGap(rule, page)
      return [
        {
          label: t(`ck_${rule}`),
          issue: t(rule),
          failed,
          gap: gap && t(`axGap_${gap}`),
          tone: ruleSeverity(rule) === 'error' ? 'red' : 'amber',
        },
      ]
    })
  const linkChecks = networkChecks(page, version, t)
  const previous = data?.prior.find((item) => item.page)?.page
  const changes = previous ? pageChanges(previous, page) : []
  return (
    <Panel
      className="ax-status"
      title={t('axCheckStatus')}
      tools={
        <div className="toolbar">
          {(
            [
              ['errors', error, 'red'],
              ['warnings', warning, 'amber'],
            ] as const
          ).map(([label, value, tone]) => (
            <Button
              key={label}
              variant="ghost"
              className={'ax-count ' + (value ? tone : '')}
              disabled={!value}
              onClick={() => go('findings')}
            >
              <strong>{value.toLocaleString(locale)}</strong> {t(label)}
            </Button>
          ))}
        </div>
      }
    >
      {incoming === 'sample' && <p className="audit-foot sub">{t('axNoSampleSource')}</p>}
      <div className="ax-groups">
        {balanced.map((column) => (
          <div key={column.join()} className="ax-group-column">
            {column.map((group) => (
              <Group
                key={group}
                title={t(titles[group])}
                checks={[
                  ...ruleChecks(checkGroupRules(group)),
                  ...(group === 'links' ? linkChecks : []),
                ]}
                open={() =>
                  go(
                    group === 'links' &&
                      !page.issues.some((rule) => checkGroupRules('links').includes(rule))
                      ? 'links'
                      : 'findings',
                  )
                }
              />
            ))}
          </div>
        ))}
      </div>
      <div className={'ax-changes ' + (changes.length ? 'blue' : '')}>
        <span className="sub">{t('axChangesSince')}</span>
        {!data ? (
          <span>{t('loading')}</span>
        ) : !previous ? (
          <span>{t('axNoPrevious')}</span>
        ) : changes.length ? (
          <>
            {changes.map((field) => (
              <Button key={field} variant="link" onClick={() => go('history')}>
                {t(`axChange_${field}`)}
              </Button>
            ))}
          </>
        ) : (
          <span>{t(pageIssueComparison(previous, page).gap ? 'axNoProvenChanges' : 'axUnchanged')}</span>
        )}
      </div>
    </Panel>
  )
}
