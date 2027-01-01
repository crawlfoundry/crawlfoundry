import { useState } from 'react'
import { Button, Check, Dialog, Field, Icon } from '@crawlfoundry/ui'
import { purchaseEvent, type GoalChange, type GoalEvent } from '@crawlfoundry/contracts/visitor-goals'
import { usePage } from './context.ts'
import { ResultPanel, useCommand, useSiteQuery } from './feature-state.tsx'
import { eventName } from './goals-data.ts'
import type { GoalView } from './goals-client.ts'
import type { Label, Translate } from './messages.ts'
import { Paged } from './paged.tsx'

// The address Google names in its own help. It opens the events of the property used last.
export const eventAdministration = 'https://analytics.google.com/analytics/web/#/?pagename=admin-events'

type Change = Omit<GoalChange, 'event'>
// Without a choice of this website: purchases, and what is marked in Google Analytics.
const usual = ({ event, marked }: GoalEvent) => event === purchaseEvent || marked === true
function choice(row: GoalEvent, change: Change | undefined) {
  const own = change?.counts === undefined ? row.ownCounts : change.counts
  const label = change?.label === undefined ? row.ownLabel : change.label
  const counts = change?.counts === undefined ? row.counts : (change.counts ?? usual(row))
  return { own, label, counts }
}
// An empty name, or the one the event has anyway, is no own name.
const named = (t: Translate, event: string, label: string | null) =>
  label?.trim() && label.trim() !== eventName(t, event) ? label.trim() : null
function origin(row: GoalEvent, own: boolean | null, counts: boolean): Label {
  if (own !== null && own !== usual(row)) return own ? 'glOriginOwn' : 'glOriginOff'
  if (!counts) return 'glOriginNone'
  if (row.marked) return 'glOriginSource'
  return row.event === purchaseEvent ? 'glOriginSale' : 'glOriginOwn'
}

// Which events count as a goal here and what they are called.
export function ChooseGoals({
  span,
  close,
  saved,
}: {
  span: GoalView['span']
  close: () => void
  saved: () => void
}) {
  const { t, client } = usePage()
  const query = useSiteQuery(['goal-events', span], (signal) => client.goalEvents(span, signal))
  const { run, pending, problem } = useCommand()
  const [changes, change] = useState<ReadonlyMap<string, Change>>(new Map())
  const manage = query.data?.canManage === true
  const edit = (event: string, next: Change) =>
    change((all) => new Map(all).set(event, { ...all.get(event), ...next }))
  return (
    <Dialog title={t(manage ? 'glChoose' : 'glShown')} closeLabel={t('close')} close={close}>
      <div className="gl-window gl-choice">
        <p>{t(manage ? 'glIntro' : 'glIntroRead')}</p>
        <ResultPanel query={query}>
          {({ events }) => (
            <Events events={events} changes={changes} edit={manage && !pending ? edit : undefined} />
          )}
        </ResultPanel>
        {problem}
        <div className="feature-row split">
          <a className="btn link" href={eventAdministration} target="_blank" rel="noreferrer">
            {t('glMark')} <Icon name="external" />
          </a>
          <span className="feature-row">
            <Button onClick={close}>{t(manage ? 'cancel' : 'close')}</Button>
            {manage && (
              <Button
                variant="primary"
                disabled={!changes.size || pending}
                onClick={() =>
                  run(
                    () =>
                      client.saveGoals({
                        goals: [...changes].map(([event, next]) => ({
                          event,
                          ...next,
                          ...(next.label !== undefined && { label: named(t, event, next.label) }),
                        })),
                      }),
                    saved,
                  )
                }
              >
                {t('save')}
              </Button>
            )}
          </span>
        </div>
      </div>
    </Dialog>
  )
}
function Events({
  events,
  changes,
  edit,
}: {
  events: GoalEvent[]
  changes: ReadonlyMap<string, Change>
  // Missing for people who may only look.
  edit: ((event: string, next: Change) => void) | undefined
}) {
  const { t, locale } = usePage()
  const [term, search] = useState('')
  const [naming, name] = useState<string>()
  const wanted = term.trim().toLocaleLowerCase(locale)
  // The order follows what is stored, so a tick moves nothing.
  const rows = events
    .map((row) => ({ row, ...choice(row, changes.get(row.event)) }))
    .map((entry) => ({
      ...entry,
      title: eventName(t, entry.row.event, named(t, entry.row.event, entry.label)),
    }))
    .filter(({ row, title }) => (title + ' ' + row.event).toLocaleLowerCase(locale).includes(wanted))
    .sort(
      (a, b) =>
        Number(b.row.counts) - Number(a.row.counts) ||
        (b.row.count ?? 0) - (a.row.count ?? 0) ||
        a.row.event.localeCompare(b.row.event),
    )
  return (
    <>
      <Field type="search" label={t('glFind')} value={term} change={search} />
      <Paged items={rows} most={7} of={wanted}>
        {(shown) => (
          <ul className="gl-events" aria-label={t('glShown')}>
            {shown.map(({ row, own, counts, label, title }) => (
              <li key={row.event}>
                <Check
                  hiddenLabel
                  label={t('glCounts', { name: title })}
                  checked={counts}
                  disabled={!edit}
                  change={(checked) =>
                    edit?.(row.event, {
                      // The same as in the source needs no choice of its own.
                      counts: row.marked !== null && checked === usual(row) ? null : checked,
                    })
                  }
                />
                <span className="gl-event">
                  {naming === row.event && edit ? (
                    <Field
                      type="text"
                      label={t('glName', { event: row.event })}
                      maxLength={60}
                      placeholder={eventName(t, row.event)}
                      value={label ?? eventName(t, row.event)}
                      change={(next) => edit(row.event, { label: next })}
                    />
                  ) : (
                    <strong title={title}>{title}</strong>
                  )}
                  <code title={row.event}>{row.event}</code>
                </span>
                <span className="gl-origin" title={row.once ? t('glOnce') : undefined}>
                  {t(origin(row, own, counts))}
                </span>
                <span className="gl-times">
                  {row.count === null ? t('glUnread') : t('glTimes', { count: row.count })}
                </span>
                {edit && (
                  <Button
                    variant="ghost"
                    className="icon-only"
                    icon={naming === row.event ? 'check' : 'edit'}
                    aria-pressed={naming === row.event}
                    aria-label={t('glRename', { name: title })}
                    title={t('glRename', { name: title })}
                    onClick={() => name(naming === row.event ? undefined : row.event)}
                  />
                )}
              </li>
            ))}
            {!rows.length && <li className="sub">{t(events.length ? 'glNoMatch' : 'glNoEvents')}</li>}
          </ul>
        )}
      </Paged>
    </>
  )
}
