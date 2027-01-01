import { useState } from 'react'
import { Button } from '@crawlfoundry/ui'
import type { AuditId } from '@crawlfoundry/contracts/access'
import type { AuditPriority } from '@crawlfoundry/contracts/audit-insights'
import { pageAddress, type CreatePackage, type Rule } from '@crawlfoundry/contracts/evidence'
import { ruleLimits } from '@crawlfoundry/contracts/audit-export'
import { usePage } from './context.ts'
import { advice } from './evidence.tsx'
import { useCommand } from './feature-state.tsx'
import { useFreeTask } from './free-task.ts'
import { seconds } from './audit-evidence.tsx'

type Page = AuditPriority['pages'][number]
export type FindingText = {
  title: string
  cause: string
  // The next step in a few words, also the title of its task.
  step: string
  steps: string[]
  done: string
}

export const firstSentence = (text: string) => /^.*?[.!?](?=\s+\p{Lu}|$)/su.exec(text)?.[0] ?? text

export function useFindingText() {
  const { t, locale } = usePage()
  return (item: AuditPriority): FindingText => {
    const count = item.affected
    switch (item.kind) {
      case 'index': {
        const reason = item.reason
        return {
          title: t(`fdIndex_${reason}`, { count }),
          cause: t(`fdIndexCause_${reason}`),
          step: t(`fdIndexStep_${reason}`),
          steps: [t(`fdIndexFix_${reason}`), t('fdIndexThen'), t('fdCheckAgain')],
          done: t('fdIndexDone'),
        }
      }
      case 'duplicate':
        return {
          title: t('fdPair'),
          cause: t('fdPairCause'),
          step: t('fdPairStep'),
          steps: [t('fdPairFix'), t('fdPairThen'), t('fdCheckAgain')],
          done: t('fdPairDone'),
        }
      case 'menu':
        return {
          title: t('fdMenu', { count }),
          cause: t('fdMenuCause', { source: pageAddress(item.source) }),
          step: t('fdMenuStep'),
          steps: [
            t('fdMenuFix', { source: pageAddress(item.source) }),
            t('fdMenuThen'),
            t('fdCheckAgain'),
          ],
          done: t('fdMenuDone'),
        }
      case 'island':
        return {
          title: t('fdIsland', { count }),
          cause: t('fdIslandCause'),
          step: t('fdIslandStep'),
          steps: [
            t('fdIslandFix', { entry: pageAddress(item.pages[0]!) }),
            t('fdIslandThen'),
            t('fdCheckAgain'),
          ],
          done: t('fdIslandDone'),
        }
      case 'loading':
        return {
          title: t('fdLoad', { pattern: item.template }),
          cause: t('fdLoadCause', {
            count,
            sample: item.sample,
            before: seconds(item.beforeMs, locale),
            after: seconds(item.afterMs, locale),
          }),
          step: t(item.metric === 'ttfb' ? 'fdLoadStepServer' : 'fdLoadStepContent'),
          steps: [
            t(item.metric === 'ttfb' ? 'fdLoadFixServer' : 'fdLoadFixContent'),
            t('fdLoadThen'),
            t('fdCheckAgain'),
          ],
          done: t('fdLoadDone'),
        }
      case 'rule':
        return {
          title: t(item.rule),
          cause: firstSentence(t(`auWhat_${item.rule}`, ruleLimits)),
          step: firstSentence(t(advice(item.rule))),
          steps: [t(advice(item.rule)), t('fdCheckAgain')],
          done: t('fdRuleDone'),
        }
    }
  }
}

// What a page was in the last run and what it is now, as far as the finding compares runs.
export function usePageChange() {
  const { t, locale } = usePage()
  const clicks = (value: number | null) =>
    value === null ? t('fdNoWay') : t('fdClickCount', { count: value })
  return (item: AuditPriority, page: Page): readonly [string, string] | null => {
    if (item.kind === 'index') return [t(`fdIndexWas_${item.reason}`), t(`fdIndexNow_${item.reason}`)]
    if (page.before === undefined || page.after === undefined) return null
    if (item.kind === 'menu') return [clicks(page.before), clicks(page.after)]
    if (item.kind === 'loading' && page.after !== null)
      return [seconds(page.before, locale), seconds(page.after, locale)]
    return null
  }
}

export type TaskDraft = {
  // The same finding opens the same task from every view.
  finding?: Omit<CreatePackage, 'auditId'>
  subject: string
  goal: string
  rationale: string
  measuredAt: number
  pages: { path: string; host?: string | undefined }[]
}

export function findingTask(item: AuditPriority, text: FindingText, measuredAt: number): TaskDraft {
  const first = item.kind === 'menu' ? item.source : item.pages[0]!
  const ids = [...new Set([first.urlId, ...item.pages.slice(0, 3).map((page) => page.urlId)])]
  return {
    ...(item.kind === 'rule' &&
      item.affected === 1 &&
      item.pages.length === 1 && { finding: { rule: item.rule, urlId: first.urlId } }),
    subject: item.kind === 'rule' ? ruleSubject(item.rule) : ['audit:' + item.kind, ...ids].join('/'),
    goal: item.kind === 'rule' ? text.title : text.step + ' · ' + pageAddress(first).slice(0, 400),
    rationale: [text.cause, ...text.steps].join('\n'),
    measuredAt,
    pages: item.kind === 'menu' ? [first, ...item.pages] : item.pages,
  }
}
export const ruleSubject = (rule: Rule) => 'audit:rule/' + rule

// The one main action beside a next step. The Action Center opens with the task, a task that
// exists already is the same one.
export function TaskButton({
  report,
  draft,
  main = true,
}: {
  report: AuditId
  draft: TaskDraft
  main?: boolean
}) {
  const { t, site, openSite } = usePage()
  const { offered, create, finding } = useFreeTask()
  const command = useCommand(report + draft.subject)
  const [dismissed, dismiss] = useState(false)
  if (!offered) return null
  const save = () =>
    command.run(
      () =>
        draft.finding
          ? finding({ auditId: report, ...draft.finding })
          : create({
              subject: draft.subject,
              goal: draft.goal.slice(0, 500),
              rationale: draft.rationale.slice(0, 2000),
              measuredAt: draft.measuredAt,
              pages: draft.pages
                .map(({ host, path }) => pageAddress({ host: host ?? site.domain, path }))
                .filter((address) => address.length <= 1024)
                .slice(0, 50),
            }),
      ({ status, packageId }) => {
        if (status === 'dismissed') dismiss(true)
        else openSite(site, '/action', { task: packageId })
      },
    )
  return (
    <>
      <Button
        variant={main ? 'primary' : 'plain'}
        icon="plus"
        className="af-task"
        disabled={command.pending || dismissed}
        title={dismissed ? t('dvChanceDismissed') : t('fdTaskHint')}
        onClick={save}
      >
        {t('fdTask')}
      </Button>
      {command.problem}
    </>
  )
}
