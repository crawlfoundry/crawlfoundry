import { useState } from 'react'
import { Button, Icon, Panel, Segments, type Tone } from '@crawlfoundry/ui'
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

// One group with a fixed header and compact rows. Nothing folds, so every group
// keeps its place. Without the full list only open checks are listed.
function Group({
  title,
  checks,
  full,
  open,
}: {
  title: string
  checks: Check[]
  full: boolean
  open: () => void
}) {
  const { t } = usePage()
  const failed = checks.filter((check) => check.failed)
  const tone: Tone = failed.some((c) => c.tone === 'red') ? 'red' : failed.length ? 'amber' : 'teal'
  const rows = full ? checks : failed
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
      {rows.length > 0 && (
        <ul>
          {rows.map((check) => (
            <li key={check.label} className={check.failed ? check.tone : 'passed'}>
              {check.failed ? (
                <Button variant="link" onClick={open}>
                  <span className="ax-dot" aria-hidden="true" />
                  <span className="sr">{t('axCheckOpen')} · </span>
                  {check.label}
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
    </section>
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
  const { t, locale } = usePage()
  const { error, warning } = severityCounts(page.issues)
  const [full, setFull] = useState(false)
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
          <Segments
            label={t('axCheckStatus')}
            value={full ? 'all' : 'open'}
            options={[
              { value: 'open', label: t('axOpenOnly') },
              { value: 'all', label: t('auAll') },
            ]}
            change={(value) => setFull(value === 'all')}
          />
        </div>
      }
    >
      <div className="ax-groups">
        {checkGroupOrder.map((group) => (
          <Group
            key={group}
            title={t(titles[group])}
            full={full}
            checks={[...ruleChecks(checkGroupRules(group)), ...(group === 'links' ? linkChecks : [])]}
            open={() =>
              go(
                group === 'links' && !page.issues.some((rule) => checkGroupRules('links').includes(rule))
                  ? 'links'
                  : 'findings',
              )
            }
          />
        ))}
        <section className={'ax-group ' + (changes.length ? 'blue' : 'teal')}>
          <h3>
            <span className="ax-dot" aria-hidden="true" />
            {changes.length ? (
              <Button variant="link" onClick={() => go('history')}>
                {t(titles.changes)}
              </Button>
            ) : (
              <span>{t(titles.changes)}</span>
            )}
            <small>
              {!data
                ? t('loading')
                : !previous
                  ? t('axNoPrevious')
                  : changes.length
                    ? t('axChanged', { count: changes.length })
                    : t('axUnchanged')}
            </small>
          </h3>
          {changes.length > 0 && (
            <ul>
              {changes.map((field) => (
                <li key={field} className="blue">
                  <span className="ax-dot" aria-hidden="true" />
                  {t(`axChange_${field}`)}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </Panel>
  )
}
