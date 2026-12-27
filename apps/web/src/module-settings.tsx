import './module-settings.css'
import { useEffect, useState } from 'react'
import { Feature, type ModuleEffects, type Modules } from '@crawlfoundry/contracts/modules'
import { Button, Icon, Notice, Panel, Switch } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { ProblemReference } from './evidence.tsx'
import { ResultPanel, useCommand, useSiteQuery } from './feature-state.tsx'
import { errorLabel } from './api.ts'
import { announce } from './closure-api.ts'
import type { Label } from './messages.ts'
import { inOrder, modules, tasks } from './module-list.ts'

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
  // The switch pressed while the one before is still being saved.
  const [next, line] = useState<Wish>()
  const data = answer && answer.organizationVersion > loaded.organizationVersion ? answer : loaded
  const available = data.available ?? Feature.options
  const allowed = (feature: Feature) => data.installation.includes(feature)
  const active = (feature: Feature) =>
    allowed(feature) &&
    (next?.feature === feature
      ? next.enabled
      : pending && wish?.feature === feature
        ? wish.enabled
        : data.organization.includes(feature))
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
          await feed.own(async () => keep(await save(back, await latest())))
          tell(back)
        },
      },
    })
  }
  function change(next: Wish, again = false) {
    want(next)
    announce()
    run(async () => {
      // Somebody else may have switched another module meanwhile.
      const saved = await feed.own(async () => save(next, again ? await latest() : data))
      tell(next)
      return saved
    }, keep)
  }
  // It needs the access and the version the first change came back with. After a failure the
  // message stays instead.
  useEffect(() => {
    if (pending || !next) return
    line(undefined)
    if (!error) change(next)
  }, [pending, next])

  return (
    <>
      {tasks.map((task) => {
        const items = inOrder(available).filter((feature) => modules[feature].task === task.id)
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
                        const pressed = { feature, enabled: !on }
                        if (pending) return line(pressed)
                        clear()
                        change(pressed)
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
  // A change renews the access to the website. Until the list has loaded again the answer of the
  // change stands in, and the page stays as it is.
  const [answer, keep] = useState<Modules>()
  const data = query.data ?? answer
  if (!data) return <ResultPanel query={query}>{() => null}</ResultPanel>
  return data.owner ? (
    <Selection data={data} answer={answer} keep={keep} />
  ) : (
    <Notice title={t('notAvailable')} />
  )
}
