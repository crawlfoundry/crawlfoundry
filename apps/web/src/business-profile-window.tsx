import { useState, type ReactNode } from 'react'
import type { ProfileBoard } from '@crawlfoundry/contracts/evaluations'
import type { TaskCreated } from '@crawlfoundry/contracts/task-work'
import { Button, DataTable, Dialog, Pager, type Column } from '@crawlfoundry/ui'
import { attributeName } from './business-attributes.ts'
import {
  dayName,
  openingText,
  stepText,
  week,
  type Chosen,
  type Tone,
} from './business-profiles-data.ts'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { useFreeTask } from './free-task.ts'
import { pagerText } from './overview-pager.ts'

export type ComparedStep = 'saturday' | 'attributes'
type Row = { id: string; name: string; own: string; tone: Tone; others: string; missing: boolean }
const rowsPerPage = 8

// The figures behind a next step, line by line: the own listing and how many of the others.
export function ProfileWindow({
  step,
  data,
  chosen,
  close,
}: {
  step: ComparedStep
  data: ProfileBoard
  chosen: Chosen
  close: () => void
}) {
  const { t, locale, openSite, site } = usePage()
  const task = useFreeTask()
  const command = useCommand('profile-task')
  const [made, setMade] = useState<TaskCreated>()
  const [page, setPage] = useState(1)
  const rows = step === 'saturday' ? days() : attributes()
  const found = data.steps.find((row) => row.step === step)
  function days(): Row[] {
    const others = data.against.filter(({ hours }) => hours)
    return week.map((day) => {
      const own = chosen.hours && openingText(chosen.hours, day, t, locale)
      const open = others.filter(({ openDays }) => openDays.includes(day)).length
      const missing = !own && open * 2 >= others.length && open > 0
      return {
        ...{ id: day, name: dayName(day, locale, 'long'), own: own ?? t('lpShut'), missing },
        tone: missing ? 'bad' : undefined,
        others: t('lpOpenCount', { count: open, total: others.length }),
      }
    })
  }
  function attributes(): Row[] {
    const others = data.against.filter(({ attributes: stated }) => stated)
    const list = (data.comparedAttributes ?? []).map((code) => {
      const has = chosen.attributes?.includes(code) === true
      const count = others.filter(({ attributes: stated }) => stated?.includes(code)).length
      const row: Row = {
        ...{ id: code, name: attributeName(code, locale), missing: !has },
        ...{ own: t(has ? 'lpYes' : 'lpMissing'), tone: has ? 'good' : 'bad' },
        others: t('lpAttributesOf', { count, total: others.length }),
      }
      return { row, count }
    })
    // What the others state most often and is missing here stands first.
    return list
      .sort((a, b) => Number(b.row.missing) - Number(a.row.missing) || b.count - a.count)
      .map(({ row }) => row)
  }
  const column = (id: string, title: string, display: (row: Row) => ReactNode): Column<Row> => ({
    ...{ id, title, display, mobile: true, numeric: id !== 'name' },
  })
  const title = t(step === 'saturday' ? 'lpHours' : 'lpAttributes')
  const create = () =>
    command.run(async () => {
      if (!found) return
      const text = stepText(found, chosen.category, t, locale)
      setMade(
        await task.create({
          subject: 'listing:' + chosen.id + ':' + step,
          ...{ goal: text.title, rationale: chosen.name + ': ' + text.why },
          evidence: rows
            .filter(({ missing }) => missing)
            .slice(0, 20)
            .map(({ name, others }) => ({ label: name, value: t('lpOtherOnes') + ': ' + others })),
          ...(chosen.measuredAt !== null && { measuredAt: chosen.measuredAt }),
        }),
      )
    })
  return (
    <Dialog title={title} closeLabel={t('close')} close={close} dismissible>
      <div className="lp-window">
        <DataTable<Row>
          caption={title}
          rows={rows}
          columns={[
            column('name', t(step === 'saturday' ? 'lpDay' : 'lpDetail'), ({ name }) => name),
            column('own', t('lpYou'), ({ own, tone }) => (
              <span className={'lp-value ' + (tone ?? '')}>{own}</span>
            )),
            column('others', t('lpOtherOnes'), ({ others }) => others),
          ]}
          identify={({ id }) => id}
          page={{ number: page, size: rowsPerPage }}
          empty={null}
        />
        {rows.length > rowsPerPage && (
          <Pager
            compact
            page={page}
            pageSize={rowsPerPage}
            total={rows.length}
            change={(next) => setPage(next.page)}
            text={pagerText(t, locale)}
          />
        )}
        {command.problem}
        <div className="actions end">
          {made && (
            <span className="sub" role="status">
              {t(made.status === 'created' ? 'lpTaskMade' : 'lpTaskKnown')}
            </span>
          )}
          <Button onClick={close}>{t('close')}</Button>
          {made ? (
            <Button
              variant="primary"
              onClick={() => openSite(site, '/action', { task: made.packageId })}
            >
              {t('lpTaskOpen')}
            </Button>
          ) : (
            task.offered &&
            found && (
              <Button
                variant="primary"
                icon={command.pending ? 'loading' : 'plus'}
                disabled={command.pending}
                onClick={create}
              >
                {t('lpTaskCreate')}
              </Button>
            )
          )}
        </div>
      </div>
    </Dialog>
  )
}
