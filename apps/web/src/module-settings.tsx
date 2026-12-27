import './module-settings.css'
import { useState } from 'react'
import { Feature, type ModuleEffects, type Modules } from '@crawlfoundry/contracts/modules'
import { Button, Icon, Notice, Panel, Switch, type SymbolName } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { ProblemReference } from './evidence.tsx'
import { ResultPanel, useCommand, useSiteQuery } from './feature-state.tsx'
import { errorLabel } from './api.ts'
import { announce } from './closure-api.ts'
import type { Label } from './messages.ts'

type Task = 'find' | 'measure' | 'work'
type Shown = { task: Task; icon: SymbolName; name: Label; use: Label; rest: Label }
const modules: Record<Feature, Shown> = {
  keywords: {
    task: 'find',
    icon: 'search',
    name: 'keywords',
    use: 'moKeywords',
    rest: 'moKeywordsOff',
  },
  competition: {
    task: 'find',
    icon: 'globe',
    name: 'competition',
    use: 'moCompetition',
    rest: 'moCompetitionOff',
  },
  backlinks: {
    task: 'find',
    icon: 'link',
    name: 'backlinks',
    use: 'moBacklinks',
    rest: 'moBacklinksOff',
  },
  visibility: {
    task: 'measure',
    icon: 'bot',
    name: 'visibility',
    use: 'moVisibility',
    rest: 'moVisibilityOff',
  },
  monitoring: {
    task: 'measure',
    icon: 'activity',
    name: 'monitoring',
    use: 'moMonitoring',
    rest: 'moMonitoringOff',
  },
  googleSearch: {
    task: 'measure',
    icon: 'trend',
    name: 'googleSearch',
    use: 'moGoogle',
    rest: 'moGoogleOff',
  },
  // The label `content` names the skip link of the page.
  content: { task: 'work', icon: 'pages', name: 'ctTitle', use: 'moContent', rest: 'moContentOff' },
  agents: { task: 'work', icon: 'jobs', name: 'agents', use: 'moAgents', rest: 'moAgentsOff' },
  reports: { task: 'work', icon: 'chart', name: 'reports', use: 'moReports', rest: 'moReportsOff' },
  knowledge: {
    task: 'work',
    icon: 'book',
    name: 'knowledge',
    use: 'moKnowledge',
    rest: 'moKnowledgeOff',
  },
}
const order = Object.keys(modules)
const tasks = [
  { id: 'find', title: 'moFind', text: 'moFindText' },
  { id: 'measure', title: 'moMeasure', text: 'moMeasureText' },
  { id: 'work', title: 'moWork', text: 'moWorkText' },
] as const satisfies { id: Task; title: Label; text: Label }[]

// Only what the line does not say already: new fetches never start.
const besides = (feature: Feature, effect: ModuleEffects[Feature] | undefined): Label[] =>
  effect
    ? [
        ...(effect.schedules === 'paused' ? (['moSchedulesPaused'] as const) : []),
        ...(effect.schedules === 'partial' ? (['moSchedulesPartial'] as const) : []),
        ...(effect.notifications === 'partial' ? (['moNotificationsPartial'] as const) : []),
        ...(effect.agents === 'continues' && feature !== 'knowledge'
          ? (['moAgentsContinues'] as const)
          : []),
      ]
    : []

type Wish = { feature: Feature; enabled: boolean }
function Selection({
  data: loaded,
  answer,
  keep,
}: {
  data: Modules
  answer: Modules | undefined
  keep: (answer: Modules) => void
}) {
  const { t, client, href, go, feed } = usePage()
  const { run, pending, error, clear } = useCommand()
  const [wish, want] = useState<Wish>()
  const data = answer && answer.organizationVersion > loaded.organizationVersion ? answer : loaded
  const available = data.available ?? Feature.options
  const allowed = (feature: Feature) => data.installation.includes(feature)
  const active = (feature: Feature) =>
    allowed(feature) &&
    (pending && wish?.feature === feature ? wish.enabled : data.organization.includes(feature))
  const text = (label: Label) => t(label)

  const latest = () => client.modules(new AbortController().signal)
  const save = (next: Wish, { organizationVersion: version }: Modules) =>
    client.toggleModule({ ...next, level: 'organization', version })
  // The message outlives the page, because a switched module renews the access to the website.
  const tell = ({ feature, enabled }: Wish) => {
    const { name, rest } = modules[feature]
    announce({
      text: enabled
        ? t('moOn', { name: t(name) })
        : `${t('moOff', { name: t(name), rest: t(rest) })} ${t('moKeeps')}`,
      act: {
        text: t('arcUndo'),
        run: async () => {
          const back = { feature, enabled: !enabled }
          await save(back, await latest())
          tell(back)
          feed.refresh()
        },
      },
    })
  }
  function change(next: Wish, again = false) {
    want(next)
    announce()
    run(async () => {
      // Somebody else may have switched another module meanwhile.
      const saved = await save(next, again ? await latest() : data)
      tell(next)
      return saved
    }, keep)
  }

  return (
    <>
      {tasks.map((task) => {
        const items = available
          .filter((feature) => modules[feature].task === task.id)
          .sort((a, b) => order.indexOf(a) - order.indexOf(b))
        if (!items.length) return null
        return (
          <Panel
            key={task.id}
            className="modules"
            title={
              <>
                {t(task.title)}
                <span className="sub">{t(task.text)}</span>
              </>
            }
            tools={
              <span className="sub">
                {t('moCount', { on: items.filter(active).length, all: items.length })}
              </span>
            }
          >
            <ul className="module-rows">
              {items.map((feature) => {
                const { icon, name, use, rest } = modules[feature]
                const on = active(feature)
                const id = 'module-' + feature
                const effects = [
                  'moScope' as const,
                  rest,
                  ...besides(feature, data.effects?.[feature]),
                  'moKeeps' as const,
                ]
                const tip = effects.map(text).join(' ')
                const failed = error !== undefined && wish?.feature === feature
                return (
                  <li key={feature} data-off={!on || undefined}>
                    <span className="end-mark">
                      <Icon name={icon} />
                    </span>
                    <div>
                      <label htmlFor={id}>{t(name)}</label>
                      <span className="sub">
                        {failed ? (
                          <>
                            <strong className="module-failed">{t('moUnsaved')}</strong>{' '}
                            {t(errorLabel(error))}{' '}
                            <Button variant="link" onClick={() => change(wish, true)}>
                              {t('moAgain')}
                            </Button>{' '}
                            <ProblemReference error={error} />
                          </>
                        ) : !allowed(feature) ? (
                          <>
                            <span className="module-hint" title={t('moLockedTip')}>
                              {t('moduleBlocked')}
                            </span>{' '}
                            {data.operator && (
                              <Button
                                variant="link"
                                href={href('/betreiber', { s: 'system' })}
                                onClick={() => go('/betreiber', { s: 'system' })}
                              >
                                {t('moLockedOwn')}
                              </Button>
                            )}
                          </>
                        ) : on ? (
                          t(use)
                        ) : (
                          <>
                            <strong className="module-rests" title={tip}>
                              {t('moRests')}
                            </strong>{' '}
                            {t(rest)}
                          </>
                        )}
                      </span>
                    </div>
                    <Switch
                      id={id}
                      on={on}
                      disabled={!allowed(feature)}
                      title={allowed(feature) && on ? tip : undefined}
                      change={() => {
                        if (pending) return
                        clear()
                        change({ feature, enabled: !on })
                      }}
                    />
                  </li>
                )
              })}
            </ul>
          </Panel>
        )
      })}
    </>
  )
}

// The modules of the whole installation are set by its operator.
export function ModuleSettings() {
  const { client, t } = usePage()
  const query = useSiteQuery(['modules'], client.modules)
  // A change renews the access to the website, so the page reads everything again. Until then the
  // answer of the change stands in, and the page stays as it is.
  const [answer, keep] = useState<Modules>()
  const data = query.data ?? answer
  if (!data) return <ResultPanel query={query}>{() => null}</ResultPanel>
  return data.owner ? (
    <Selection data={data} answer={answer} keep={keep} />
  ) : (
    <Notice title={t('notAvailable')} />
  )
}
