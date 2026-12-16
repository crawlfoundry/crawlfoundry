import { useState } from 'react'
import { Button, Field, Icon, Segments, Select } from '@crawlfoundry/ui'
import { Device, Market, Origin, type Filter } from '@crawlfoundry/contracts/keywords'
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
  data: Summary
  example: boolean
  update: (patch: Partial<Filter>, state?: ExampleState) => void
  reset: () => void
}
export function FilterBar({
  filter: q,
  state,
  preset,
  changePreset,
  data,
  example,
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
  const active =
    q.text || q.device || q.url || q.list || q.market || q.language || q.origin || q.focus || state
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
  const hasAdvanced = !!q.market || !!q.device || !!q.language || !!q.origin || !!(q.tracked && q.list)
  const languages = new Intl.DisplayNames(locale, { type: 'language' })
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
        {!q.tracked && (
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
      </div>
      {!example && more && (
        <div className="kl-tools kl-advanced">
          {q.tracked && lists}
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
