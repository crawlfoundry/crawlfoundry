import { Button, Icon, Panel, type Tone } from '@crawlfoundry/ui'
import { ruleSeverity, type Rule } from '@crawlfoundry/contracts/evidence'
import type { PageInsight } from '@crawlfoundry/contracts/audit-insights'
import { usePage, type Search } from './context.ts'
import type { Label } from './messages.ts'
import type { Insight } from './audit-state.tsx'
import {
  checkGroupRules,
  pageChanges,
  ruleChecked,
  severityCounts,
  type CheckGroup,
} from '@crawlfoundry/contracts/audit-export'

// label names the passed check, issue the failed one.
type Check = { label: string; issue: string; failed: boolean; tone: Tone }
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

// One group with a fixed header and every check of it. Nothing folds.
function Group({ title, checks, open }: { title: string; checks: Check[]; open: () => void }) {
  const { t } = usePage()
  const failed = checks.filter((check) => check.failed)
  const tone: Tone = failed.some((c) => c.tone === 'red') ? 'red' : failed.length ? 'amber' : 'teal'
  return (
    <section className={'ax-group ' + tone}>
      <h3>
        <span className="ax-dot" aria-hidden="true" />
        <span>{title}</span>
        <small>
          {failed.length
            ? t('axChecksFailed', { count: failed.length, total: checks.length })
            : t('axChecksPassed', { total: checks.length })}
        </small>
      </h3>
      <ul>
        {[...failed, ...checks.filter((check) => !check.failed)].map((check) => (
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
    </section>
  )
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
  const ruleChecks = (rules: readonly Rule[]): Check[] =>
    rules
      .filter((rule) => ruleChecked(rule, version, !!page.facts?.render))
      .map((rule) => ({
        label: t(`ck_${rule}`),
        issue: t(rule),
        failed: page.issues.includes(rule),
        tone: ruleSeverity(rule) === 'error' ? 'red' : 'amber',
      }))
  const graph = page.graph
  const linkChecks: Check[] = [
    {
      label: t('axCheckIncoming'),
      issue: t('axCheckIncomingFail'),
      failed: page.incoming === 0,
      tone: 'amber',
    },
    // Rule set 9 checks outgoing links as links_dead_end.
    ...(version !== null && version >= 9
      ? []
      : [
          {
            label: t('axCheckOutgoing'),
            issue: t('axCheckOutgoingFail'),
            failed: page.outgoing === 0 && page.status === 200,
            tone: 'amber' as const,
          },
        ]),
    ...(graph
      ? [
          {
            label: t('axCheckReachable'),
            issue: t('axCheckReachableFail'),
            failed: graph.depth === null,
            tone: 'amber' as const,
          },
          ...(graph.contentSources === undefined || graph.depth === 0
            ? []
            : [
                {
                  label: t('axCheckContentLinks'),
                  issue: t('axCheckContentLinksFail'),
                  failed: graph.contentSources === 0,
                  tone: 'amber' as const,
                },
              ]),
        ]
      : []),
  ]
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
          <span>{t('axUnchanged')}</span>
        )}
      </div>
    </Panel>
  )
}
