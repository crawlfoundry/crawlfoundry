import { useState, type ReactNode } from 'react'
import type {
  Opportunity,
  PageScore,
  ScorePart,
  StepAction,
} from '@crawlfoundry/contracts/agent/content'
import { Button, Panel, StepChoice, StepDialog } from '@crawlfoundry/ui'
import { copyTask, useContentRights } from './content-actions.ts'
import { actionIcon, ageText, Facts, useFigures, type Fact } from './content-parts.tsx'
import type { AgentStarter } from './content-start.tsx'
import { usePage } from './context.ts'
import type { Translate } from './messages.ts'

export type Step = PageScore['steps'][number]

const missing = ({ evidence }: Step) => Math.max(1, evidence.target - evidence.observed)
export function stepTitle(t: Translate, step: Step) {
  const { action, evidence } = step
  if (action === 'cover_terms') {
    const words = evidence.terms.slice(0, 3).join(', ')
    const more = missing(step) - Math.min(3, evidence.terms.length)
    return t('coStep_cover_terms', { words: more > 0 ? `${words} +${more}` : words })
  }
  if (action === 'fix_headings') return t(evidence.observed ? 'coStep_fix_headings' : 'coStepNoHeading')
  return t(`coStep_${action}`, { count: missing(step) })
}
export function stepWhy(t: Translate, { action, evidence, location }: Step) {
  const { observed, target, query, atLeast } = evidence
  const { number } = location
  switch (action) {
    case 'cover_terms':
      return t('coBecause_cover_terms', { observed, target })
    case 'match_intent':
      return t('coBecause_match_intent', { query: query ?? '' })
    case 'fix_headings':
      return observed ? t('coBecause_fix_headings', { count: observed }) : t('coBecauseNoHeading')
    case 'add_subheadings':
      return t('coBecause_add_subheadings', { count: observed, target })
    case 'simplify':
      return number ? t('coBecauseParagraph', { number }) : t('coBecause_simplify')
    case 'update':
      return t('coBecause_update', { age: ageText(t, observed, atLeast) })
    case 'link_page':
      return t('coBecause_link_page', { count: observed, target })
    case 'cite':
      return number ? t('coBecauseUncited', { number }) : t('coBecause_cite')
  }
}

// What the chosen steps make of the parts and of the whole score.
export function afterSteps({ parts, steps, measured }: PageScore, chosen: ReadonlySet<StepAction>) {
  const values = Object.fromEntries(parts.map(({ part, value }) => [part, value])) as Record<
    ScorePart,
    number | null
  >
  let gained = 0
  for (const { part, action, gain } of steps) {
    const value = values[part]
    const weight = parts.find((entry) => entry.part === part)?.weight
    if (!chosen.has(action) || value === null || !weight) continue
    values[part] = Math.min(100, Math.round(value + (gain * measured) / weight))
    gained += gain
  }
  return { values, gained }
}

const points = (signed: (value: number, digits?: number) => string, gain: number) =>
  signed(gain, gain < 1 ? 1 : 0)

// The task in plain words, for whichever agent a person uses.
function taskText(t: Translate, { url, title, steps }: { url: string; title: string; steps: Step[] }) {
  return [
    t('coCopyGoal', { title, url }),
    '',
    ...steps.map((step, i) => `${i + 1}. ${stepTitle(t, step)}. ${stepWhy(t, step)}`),
    ...steps.flatMap(({ action, evidence }) =>
      action === 'cover_terms' && evidence.terms.length
        ? ['', t('coCopyWords', { words: evidence.terms.join(', ') })]
        : [],
    ),
    '',
    t('coCopyRules'),
  ].join('\n')
}

function Order({
  row,
  steps,
  after,
  start,
  close,
}: {
  row: Opportunity | undefined
  steps: Step[]
  after: ReturnType<typeof afterSteps>
  // Left out where nobody may give tasks to an agent.
  start?: (() => void) | undefined
  close: () => void
}) {
  const { t } = usePage()
  const { number, signed } = useFigures()
  const words = steps.find(({ action }) => action === 'cover_terms')?.evidence.terms ?? []
  const change: Fact[] = steps.map((step) => ({
    ...{ id: step.action, icon: actionIcon[step.action], tone: 'none' as const },
    title: stepTitle(t, step),
    note: stepWhy(t, step),
    value: <span className="c-good">{points(signed, step.gain)}</span>,
  }))
  const figure = (id: string, title: string, value: number | null | undefined, digits = 0): Fact[] =>
    value == null
      ? []
      : [
          {
            id,
            icon: 'chart',
            tone: 'none',
            title,
            value: number(value, digits),
            note: t('coFromGoogle'),
          },
        ]
  const known: Fact[] = [
    ...(words.length
      ? [
          {
            ...{ id: 'words', icon: 'list' as const, tone: 'none' as const },
            title: t('coMissingWords', { count: words.length }),
            note: words.slice(0, 12).join(', '),
          },
        ]
      : []),
    ...(row?.keyword
      ? [
          {
            ...{ id: 'query', icon: 'search' as const, tone: 'none' as const },
            title: t('coQuoted', { phrase: row.keyword }),
            note: t('coStrongestQuery'),
          },
        ]
      : []),
    ...figure('clicks', t('coClicks'), row?.clicks),
    ...figure('impressions', t('coImpressions'), row?.impressions),
    ...figure('position', t('coPosition'), row?.position, 1),
  ]
  const rule = (id: string, icon: Fact['icon'], title: string, note: string): Fact => ({
    ...{ id, icon, tone: 'none', title, note },
  })
  const rules = [
    rule('scope', 'rows', t('coRuleScope'), t('coRuleScopeText')),
    rule('approve', 'eye', t('coRuleApprove'), t('coRuleApproveText')),
    rule('price', 'wallet', t('coRulePrice'), t('coRulePriceText')),
    rule('effect', 'chart', t('coRuleEffect'), t('coRuleEffectText')),
  ]
  const page = (id: string, label: string, content: ReactNode) => ({
    ...{ id, label, content: <div className="cx-bleed">{content}</div> },
  })
  return (
    <StepDialog
      title={t('coOrderTitle', { points: points(signed, after.gained) })}
      close={close}
      closeLabel={t('close')}
      settled
      steps={[
        page('change', t('coOrderChange'), <Facts items={change} />),
        page('known', t('coOrderKnown'), <Facts items={known} />),
        page('rules', t('coOrderRules'), <Facts items={rules} />),
      ]}
      finish={
        start
          ? {
              label: t('coAgent'),
              icon: 'bot',
              ready: steps.length > 0,
              run: () => {
                close()
                start()
              },
            }
          : { label: t('close'), run: close }
      }
    />
  )
}

// What to do on this page, each step with the points it brings.
// Without a step: what the page needs first, or that it needs nothing.
const calmText = ({ score, unscored }: PageScore) =>
  unscored === 'short'
    ? (['coWriteMore', 'coWriteMoreText'] as const)
    : unscored
      ? (['coNextNone', unscored === 'not_indexable' ? 'coHiddenText' : 'coNothingUnscored'] as const)
      : score === null
        ? (['coNextCheck', 'coUnreadText'] as const)
        : (['coAllGood', 'coAllGoodText'] as const)

export function StepsPanel({
  score,
  row,
  title,
  chosen,
  choose,
  agent,
}: {
  score: PageScore
  row: Opportunity | undefined
  title: string
  chosen: ReadonlySet<StepAction>
  choose: (next: ReadonlySet<StepAction>) => void
  agent: AgentStarter
}) {
  const { t } = usePage()
  const { signed } = useFigures()
  const { tasks } = useContentRights()
  const [looking, look] = useState(false)
  const { steps } = score
  const picked = steps.filter(({ action }) => chosen.has(action))
  const after = afterSteps(score, chosen)
  const start = () =>
    agent.page(
      score.pageId,
      title,
      picked.map(({ action }) => action),
    )
  const toggle = (action: StepAction) => {
    const next = new Set(chosen)
    if (!next.delete(action)) next.add(action)
    choose(next)
  }
  const copy = () => copyTask(t, taskText(t, { url: score.url, title, steps: picked }))
  const calm = calmText(score)
  if (!steps.length)
    return (
      <Panel title={t('coSteps')}>
        <div className="cx-fill cx-calm">
          <b>{t(calm[0])}</b>
          <p>{t(calm[1])}</p>
        </div>
      </Panel>
    )
  return (
    <Panel
      title={t('coSteps')}
      tools={
        <span className="cx-ico">
          <Button
            variant="ghost"
            icon="eye"
            className="icon-only"
            title={t('coOrderLook')}
            aria-label={t('coOrderLook')}
            disabled={!picked.length}
            onClick={() => look(true)}
          />
          <Button
            variant="ghost"
            icon="copy"
            className="icon-only"
            title={t('coOrderCopy')}
            aria-label={t('coOrderCopy')}
            disabled={!picked.length}
            onClick={copy}
          />
        </span>
      }
    >
      <ul className={'cx-steps cx-fill' + (steps.length > 3 ? ' even' : '')}>
        {steps.map((step) => {
          return (
            <StepChoice
              key={step.action}
              on={chosen.has(step.action)}
              change={() => toggle(step.action)}
              title={stepTitle(t, step)}
              note={stepWhy(t, step)}
              points={points(signed, step.gain)}
              tip={t('coPartFromTo', {
                part: t(`coPart_${step.part}`),
                from: score.parts.find(({ part }) => part === step.part)?.value ?? 0,
                to: afterSteps(score, new Set([step.action])).values[step.part] ?? 0,
              })}
            />
          )
        })}
      </ul>
      {agent.problem}
      {tasks && (
        <div className="cx-foot">
          <Button
            variant="primary"
            icon={agent.pending ? 'loading' : 'bot'}
            disabled={!picked.length || agent.pending}
            onClick={start}
          >
            {t('coAgent')}
          </Button>
          <span className="sub">{t('coAgentPrice')}</span>
        </div>
      )}
      {looking && (
        <Order
          {...{ row, after }}
          steps={picked}
          start={tasks ? start : undefined}
          close={() => look(false)}
        />
      )}
    </Panel>
  )
}
