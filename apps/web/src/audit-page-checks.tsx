import type { ReactNode } from 'react'
import { Badge, Button, type Tone } from '@crawlfoundry/ui'
import { ruleSeverity, type Rule } from '@crawlfoundry/contracts/evidence'
import type { PageInsight } from '@crawlfoundry/contracts/audit-insights'
import { usePage, type Search } from './context.ts'
import type { Label } from './messages.ts'
import type { Insight } from './audit-state.tsx'
import {
  checkGroupOrder,
  checkGroupRules,
  pageChanges,
  severityCounts,
  type CheckGroup,
} from './audit-page-facts.ts'

type Check = { label: string; failed: boolean; tone: Tone }
const titles: Record<CheckGroup | 'changes', Label> = {
  crawl: 'axGroupCrawl',
  content: 'axGroupContent',
  links: 'axGroupLinks',
  media: 'axGroupMedia',
  international: 'axGroupInternational',
  structured: 'axSchema',
  changes: 'axGroupChanges',
}

function Group({
  title,
  checks,
  open,
  extra,
}: {
  title: string
  checks: Check[]
  open?: () => void
  extra?: ReactNode
}) {
  const { t } = usePage()
  const failed = checks.filter((check) => check.failed)
  const tone: Tone = failed.some((c) => c.tone === 'red') ? 'red' : failed.length ? 'amber' : 'teal'
  return (
    <details className={'ax-check ' + tone}>
      <summary>
        <span className="ax-dot" aria-hidden="true" />
        <strong>{title}</strong>
        <span className="sub">
          {failed.length
            ? t('axChecksFailed', { count: failed.length, total: checks.length }) +
              ' · ' +
              (failed[0]?.label ?? '')
            : t('axChecksPassed', { total: checks.length })}
        </span>
      </summary>
      <ul>
        {checks.map((check) => (
          <li key={check.label}>
            <Badge tone={check.failed ? check.tone : 'teal'}>
              {t(check.failed ? 'axCheckOpen' : 'axCheckOk')}
            </Badge>
            <span>{check.label}</span>
          </li>
        ))}
      </ul>
      {extra}
      {open && failed.length > 0 && (
        <Button variant="link" onClick={open}>
          {t('axShowFindings')}
        </Button>
      )}
    </details>
  )
}

// Status of every recorded check of one URL, grouped like the issue catalog.
// Link checks read the stored graph. Changes compare the previous comparable run.
export function PageChecks({
  data,
  page,
  go,
}: {
  data: Insight<'page'> | undefined
  page: PageInsight
  go: (detail: Search['auditDetail']) => void
}) {
  const { t } = usePage()
  const ruleChecks = (rules: readonly Rule[]): Check[] =>
    rules.map((rule) => ({
      label: t(rule),
      failed: page.issues.includes(rule),
      tone: ruleSeverity(rule) === 'error' ? 'red' : 'amber',
    }))
  const graph = page.graph
  const linkChecks: Check[] = [
    { label: t('axCheckIncoming'), failed: page.incoming === 0, tone: 'amber' },
    { label: t('axCheckOutgoing'), failed: page.outgoing === 0 && page.status === 200, tone: 'amber' },
    ...(graph
      ? [
          { label: t('axCheckReachable'), failed: graph.depth === null, tone: 'amber' as const },
          ...(graph.contentSources === undefined || graph.depth === 0
            ? []
            : [
                {
                  label: t('axCheckContentLinks'),
                  failed: graph.contentSources === 0,
                  tone: 'amber' as const,
                },
              ]),
        ]
      : []),
  ]
  const previous = data?.prior.find((item) => item.page)?.page
  const changes = previous ? pageChanges(previous, page) : []
  const groups = checkGroupOrder.map((group) => (
    <Group
      key={group}
      title={t(titles[group])}
      checks={[...ruleChecks(checkGroupRules(group)), ...(group === 'links' ? linkChecks : [])]}
      open={() =>
        go(
          group === 'links' && !page.issues.some((rule) => checkGroupRules('links').includes(rule))
            ? 'links'
            : 'findings',
        )
      }
    />
  ))
  return (
    <div className="ax-checks">
      {groups}
      <details className={'ax-check ' + (changes.length ? 'blue' : 'teal')}>
        <summary>
          <span className="ax-dot" aria-hidden="true" />
          <strong>{t(titles.changes)}</strong>
          <span className="sub">
            {!data
              ? t('loading')
              : !previous
                ? t('axNoPrevious')
                : changes.length
                  ? t('axChanged', { count: changes.length }) +
                    ' · ' +
                    changes.map((field) => t(`axChange_${field}`)).join(', ')
                  : t('axUnchanged')}
          </span>
        </summary>
        {changes.length > 0 && (
          <Button variant="link" onClick={() => go('history')}>
            {t('axShowChanges')}
          </Button>
        )}
      </details>
    </div>
  )
}

// Open findings by severity. Each figure opens the findings tab.
export function SeverityColumn({ page, go }: { page: PageInsight; go: () => void }) {
  const { t, locale } = usePage()
  const { error, warning } = severityCounts(page.issues)
  return (
    <div className="ax-severity">
      {(
        [
          ['error', error, 'red'],
          ['warning', warning, 'amber'],
        ] as const
      ).map(([key, value, tone]) => (
        <Button key={key} variant="ghost" className={'ax-figure ' + tone} disabled={!value} onClick={go}>
          <strong>{value.toLocaleString(locale)}</strong>
          <span>{t(key === 'error' ? 'errors' : 'warnings')}</span>
        </Button>
      ))}
    </div>
  )
}
