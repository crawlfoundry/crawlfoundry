import { useState, type ReactNode } from 'react'
import { Button, Field, Icon, Segments, Select } from '@crawlfoundry/ui'
import {
  Device,
  Intent,
  Market,
  Origin,
  Priority,
  type Filter,
  type ViewMode,
} from '@crawlfoundry/contracts/keywords'
import { usePage, type Search } from './context.ts'
import { marketNames } from './keyword-dialogs.tsx'
import { originLabel, type Summary } from './keyword-library-data.ts'
import type { ExampleState } from './keyword-library-examples.ts'

type Focus = NonNullable<Filter['focus']>
export const rankingFilters = ['top3', 'top10', 'up', 'down', 'new'] as const
const labels = {
  top3: 'klRankThree',
  top10: 'kwTopTen',
  up: 'klUp',
  down: 'klDown',
  new: 'klNew',
  tracked: 'kwTracked',
  untracked: 'klUntracked',
  missing: 'klNoVolume',
  easy: 'klEasy',
} as const
export function focusFor(value: Filter['focus'], tracking: boolean, example: boolean) {
  if (!value) return undefined
  if (tracking) return rankingFilters.some((key) => key === value) ? value : undefined
  if (value === 'easy') return value
  return !example && (value === 'missing' || value === 'tracked' || value === 'untracked')
    ? value
    : undefined
}

type FilterBarProps = {
  filter: Filter
  state: ExampleState | undefined
  preset: NonNullable<Search['kwPreset']>
  changePreset: (preset: NonNullable<Search['kwPreset']>) => void
  mode?: ViewMode
  changeMode?: (mode: ViewMode) => void
  data: Summary & { topics?: string[] }
  example: boolean
  canEdit?: boolean
  onManageLists?: () => void
  viewsControl?: ReactNode
  update: (patch: Partial<Filter>, state?: ExampleState) => void
  reset: () => void
}
export function FilterBar({
  filter: q,
  state,
  preset,
  changePreset,
  mode = 'table',
  changeMode,
  data,
  example,
  canEdit = false,
  onManageLists,
  viewsControl,
  update,
  reset,
}: FilterBarProps) {
  const { t, locale } = usePage()
  const [more, setMore] = useState(false)
  const { summary } = data
  const counts = {
    top3: summary?.topThree,
    top10: data.topTen,
    up: summary?.up,
    down: summary?.down,
    new: summary?.new,
  }
  const active = !!(
    q.text ||
    q.device ||
    q.url ||
    q.list ||
    q.listId ||
    q.market ||
    q.language ||
    q.origin ||
    q.focus ||
    q.topic ||
    q.topicState ||
    q.intent ||
    q.priority ||
    q.positionBand ||
    state
  )
  const focusOptions: { value: Focus | ExampleState | ''; label: string }[] = [
    { value: '', label: t('klFilters') },
    ...(example
      ? ([
          { value: 'live', label: t('klPublished') },
          { value: 'plan', label: t('klQueue') },
          { value: 'open', label: t('open') },
        ] as const)
      : (['tracked', 'untracked', 'missing'] as const).map((value) => ({
          value,
          label: t(labels[value]),
        }))),
    { value: 'easy', label: t('klEasy') },
  ]
  const lists = (
    <div className="kl-pick">
      <Icon name="folder" />
      <Select
        label={t('kwLists')}
        options={[
          { value: '', label: t('kwLists') },
          ...[...new Set([...data.lists, ...(q.list ? [q.list] : [])])].map((value) => ({
            value,
            label: value,
          })),
        ]}
        value={q.list ?? ''}
        change={(list) => update({ list: list || undefined }, state)}
      />
    </div>
  )
  const hasAdvanced = !!(
    q.market ||
    q.device ||
    q.language ||
    q.origin ||
    q.topic ||
    q.topicState ||
    q.intent ||
    q.priority ||
    q.positionBand ||
    (q.tracked && q.list)
  )
  const languages = new Intl.DisplayNames(locale, { type: 'language' })
  const topicOptions = [
    { value: '', label: t('klAllTopics') },
    { value: '__none__', label: t('klNoTopic') },
    ...[...new Set([...(data.topics ?? []), ...(q.topic ? [q.topic] : [])])].map((value) => ({
      value,
      label: value,
    })),
  ]
  const topicValue = q.topicState === 'unassigned' ? '__none__' : (q.topic ?? '')

  return (
    <>
      <div className="kl-tools">
        <Field
          label={t(q.tracked && example ? 'klRankSearch' : 'kwSearchSaved')}
          value={q.text ?? ''}
          maxLength={180}
          autoComplete="off"
          change={(text) => update({ text: text.trim() ? text : undefined }, state)}
        />
        {q.tracked && !example && (
          <Field
            label={t('klByURL')}
            value={q.url ?? ''}
            maxLength={300}
            autoComplete="off"
            change={(url) => update({ url: url.trim() ? url : undefined })}
          />
        )}
        {q.tracked ? (
          <div className="kl-chips" role="group" aria-label={t('kwFilter')}>
            {([undefined, ...rankingFilters] as const).map((key) => {
              const n = key ? (data.withSerp || example ? counts[key] : undefined) : data.total
              return (
                <Button
                  key={key ?? 'all'}
                  variant="ghost"
                  aria-pressed={q.focus === key}
                  active={q.focus === key}
                  onClick={() => update({ focus: key })}
                >
                  {t(key ? labels[key] : 'klRankAll')}
                  {n == null ? '' : ' ' + n.toLocaleString(locale)}
                </Button>
              )
            })}
          </div>
        ) : (
          <>
            {lists}
            <div className="kl-pick">
              <Icon name="filter" />
              <Select
                label={t('kwFilter')}
                value={state ?? q.focus ?? ''}
                options={focusOptions}
                change={(key) =>
                  key === 'live' || key === 'plan' || key === 'open'
                    ? update({ focus: undefined }, key)
                    : update({ focus: key || undefined })
                }
              />
            </div>
          </>
        )}
        {!example && canEdit && onManageLists && (
          <Button variant="ghost" icon="folder" onClick={onManageLists}>
            {t('klManageLists')}
          </Button>
        )}
        {!example && (
          <Button
            icon="filter"
            aria-label={t('klMore')}
            title={t('klMore')}
            aria-expanded={more}
            active={more || hasAdvanced}
            onClick={() => setMore(!more)}
          />
        )}
        {active && (
          <Button
            icon="close"
            variant="ghost"
            aria-label={t('kwReset')}
            onClick={() => {
              reset()
              setMore(false)
            }}
          />
        )}
        {!q.tracked && changeMode && (
          <Segments
            label={t('klViewSwitch')}
            value={mode}
            change={changeMode}
            options={[
              { value: 'table', label: t('klViewTable') },
              { value: 'matrix', label: t('klViewMatrix') },
            ]}
          />
        )}
        {!q.tracked && mode === 'table' && (
          <Segments
            label={t('klColumns')}
            value={preset}
            change={changePreset}
            options={[
              { value: 'standard', label: t('klStandard') },
              { value: 'potenzial', label: t('klPotential') },
              { value: 'ranking', label: t('klRanking') },
            ]}
          />
        )}
        {!example && !q.tracked && viewsControl}
      </div>
      {!example && more && (
        <div className="kl-tools kl-advanced">
          {q.tracked && lists}
          <Select
            label={t('kwTopic')}
            options={topicOptions}
            value={topicValue}
            change={(value) =>
              value === '__none__'
                ? update({ topic: undefined, topicState: 'unassigned' })
                : update({ topic: value || undefined, topicState: undefined })
            }
          />
          <Select
            label={t('klIntent')}
            options={[
              { value: '', label: t('klAllIntents') },
              { value: 'informational', label: t('klInfo') },
              { value: 'navigational', label: t('klBrand') },
              { value: 'commercial', label: t('kwIntentCommercial') },
              { value: 'transactional', label: t('kwIntentTransactional') },
              { value: 'unknown', label: t('kwMissing') },
            ]}
            value={q.intent ?? ''}
            change={(value) =>
              update({
                intent:
                  value === 'unknown'
                    ? 'unknown'
                    : Intent.optional().parse(value || undefined),
              })
            }
          />
          <Select
            label={t('klPriority')}
            options={[
              { value: '', label: t('klAllPriorities') },
              { value: 'high', label: t('klPriorityHigh') },
              { value: 'medium', label: t('klPriorityMedium') },
              { value: 'low', label: t('klPriorityLow') },
              { value: 'none', label: t('klPriorityNone') },
            ]}
            value={q.priority ?? ''}
            change={(value) =>
              update({
                priority:
                  value === 'none' ? 'none' : Priority.optional().parse(value || undefined),
              })
            }
          />
          <Select
            label={t('kwMarkets')}
            options={[{ value: '', label: t('kwMarkets') }, ...marketNames(locale)]}
            value={q.market ?? ''}
            change={(market) =>
              update({ market: Market.shape.market.optional().parse(market || undefined) })
            }
          />
          <Select
            label={t('kwLanguage')}
            options={[
              { value: '', label: t('klLanguage') },
              ...Market.shape.language.options.map((value) => ({
                value,
                label: languages.of(value) ?? value,
              })),
            ]}
            value={q.language ?? ''}
            change={(value) =>
              update({ language: Market.shape.language.optional().parse(value || undefined) })
            }
          />
          <Select
            label={t('kwDevices')}
            options={[
              { value: '', label: t('kwDevices') },
              { value: 'desktop', label: t('kwDesktop') },
              { value: 'mobile', label: t('kwMobile') },
            ]}
            value={q.device ?? ''}
            change={(value) => update({ device: Device.optional().parse(value || undefined) })}
          />
          <Select
            label={t('krOrigin')}
            options={[
              { value: '', label: t('klOrigins') },
              ...Origin.options.map((value) => ({ value, label: t(originLabel(value)) })),
            ]}
            value={q.origin ?? ''}
            change={(value) => update({ origin: Origin.optional().parse(value || undefined) })}
          />
        </div>
      )}
    </>
  )
}
