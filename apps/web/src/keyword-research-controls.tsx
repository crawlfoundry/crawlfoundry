import { useState, type FormEvent } from 'react'
import { Button, Check, Field, Panel, Segments, Select } from '@crawlfoundry/ui'
import { Market, Phrase } from '@crawlfoundry/contracts/keywords'
import { usePage } from './context.ts'
import { modes, type Mode } from './keyword-research-data.ts'
import type { Selection } from './keyword-research-opportunities.ts'
import { useSiteQuery, ResultPanel } from './feature-state.tsx'
import { RequestError } from './api.ts'
import { overlaps } from './domains-data.ts'

export function useRivals(market: Market['market'], enabled: boolean) {
  const { client, site } = usePage()
  return useSiteQuery(
    ['research-rivals', market],
    async (signal) => {
      // The editor appends the market to the title. Confirm it against each document body.
      const docs = await client.browse({ kind: 'competitor', text: '· ' + market, page: 1 }, signal)
      if (docs.workspaceId !== site.workspaceId) throw new RequestError('forbidden')
      const records = await Promise.all(
        docs.items.slice(0, 4).map(async (item) => {
          if (item.kind !== 'competitor' || item.workspaceId !== site.workspaceId)
            throw new RequestError('forbidden')
          const row = await client.document('competitor', item.id, signal)
          if (
            row.workspaceId !== site.workspaceId ||
            row.kind !== 'competitor' ||
            row.id !== item.id ||
            row.version !== item.version
          )
            throw new RequestError('conflict')
          return row.body
        }),
      )
      const domains: string[] = []
      for (const row of records) {
        if (
          row.kind === 'competitor' &&
          row.market === market &&
          !overlaps(row.domain, [site.domain, ...domains])
        )
          domains.push(row.domain)
      }
      return domains
    },
    enabled && site.modules?.includes('competition') === true,
  )
}

type Props = {
  text: string
  set: (value: string) => void
  mode: Mode
  switchMode: (mode: Mode) => void
  selection: Selection
  update: (patch: Partial<Selection>) => void
  options: boolean
  toggle: () => void
  rivals: ReturnType<typeof useRivals>
  active: boolean
  global: boolean
  example: boolean
  submit: (phrase: string) => void
  browse: () => void
  check: () => void
}

export function Controls({
  text,
  set,
  mode,
  switchMode,
  selection,
  update,
  options,
  toggle,
  rivals,
  active,
  global,
  example,
  submit,
  browse,
  check,
}: Props) {
  const { t, locale, site, openSite } = usePage()
  const [invalid, warn] = useState(false)
  const countries = new Intl.DisplayNames(locale, { type: 'region' })
  const languages = new Intl.DisplayNames(locale, { type: 'language' })
  const markets = Market.shape.market.options.flatMap((market) =>
    Market.shape.language.options.map((language) => ({
      market,
      language,
      value: market + '-' + language,
      label: [countries.of(market), languages.of(language)].join(' · '),
    })),
  )
  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const parsed = Phrase.safeParse(text)
    warn(!parsed.success)
    if (parsed.success) submit(parsed.data)
    else event.currentTarget.querySelector('input')?.focus()
  }
  return (
    <div className="kwr-controls">
      <Panel className="feature-search">
        <form className={'kwr-search' + (active ? ' kwr-compact' : '')} role="search" onSubmit={search}>
          <Field
            label={t('kwSearchLabel')}
            placeholder={t('krPlaceholder')}
            value={text}
            autoComplete="off"
            maxLength={180}
            change={(value) => {
              set(value)
              warn(false)
            }}
          />
          <div className="kwr-command">
            <Segments
              label={t('krMode')}
              value={mode}
              options={modes.map((value) => ({ value, label: t(value) }))}
              change={switchMode}
            />
            <div className="kwr-command-actions">
              {!global && (
                <>
                  <Select
                    label={t('krMarket')}
                    value={selection.market + '-' + selection.language}
                    options={markets}
                    change={(value) => {
                      const next = markets.find((item) => item.value === value)
                      if (next) update({ market: next.market, language: next.language, compare: false })
                    }}
                  />
                  <Button
                    variant="ghost"
                    icon="sliders"
                    aria-expanded={options}
                    aria-controls={options ? 'kr-options' : undefined}
                    onClick={toggle}
                  >
                    {t('krOptions')}
                  </Button>
                </>
              )}
              <Button type="submit" variant={active && !example ? 'plain' : 'primary'}>
                {t('kwSearch')}
              </Button>
            </div>
          </div>
          {!global && options && (
            <div className="kwr-options" id="kr-options">
              <div>
                <strong>{t('krScope')}</strong>
                <Segments
                  label={t('krScope')}
                  value={String(selection.size)}
                  options={[100, 500, 1000].map((n) => ({
                    value: String(n),
                    label: n.toLocaleString(locale),
                  }))}
                  change={(n) => update({ size: n === '500' ? 500 : n === '1000' ? 1000 : 100 })}
                />
                <span className="sub">
                  {t('krScopeHint', { count: selection.size.toLocaleString(locale) })}
                </span>
              </div>
              <div>
                <strong>{t('kwDevice')}</strong>
                <Segments
                  label={t('kwDevice')}
                  value={selection.device}
                  change={(device) => update({ device })}
                  options={[
                    { value: 'desktop', label: t('kwDesktop') },
                    { value: 'mobile', label: t('kwMobile') },
                  ]}
                />
                <span className="sub">{t('krRegionHelp')}</span>
              </div>
              <div className="kwr-extra">
                <Check
                  label={t('krRelated')}
                  checked={selection.related}
                  change={(related) => update({ related })}
                />
                <span className="sub">{t('krRelatedHint')}</span>
                {site.modules?.includes('competition') && (
                  <ResultPanel query={rivals}>
                    {(domains) => (
                      <>
                        <Check
                          label={t('krOverlapOption')}
                          disabled={!domains.length}
                          checked={!!domains.length && selection.compare}
                          change={(compare) => update({ compare })}
                        />
                        <span className="sub">
                          {t(domains.length ? 'krCompareHint' : 'krCompareNone')}{' '}
                          <Button variant="link" onClick={() => openSite(site, '/domains')}>
                            {t('krCompareAdd')}
                          </Button>
                        </span>
                      </>
                    )}
                  </ResultPanel>
                )}
              </div>
            </div>
          )}
        </form>
      </Panel>
      <div className="kwr-note sub">
        {invalid ? (
          <span role="alert">{t('krRequired')}</span>
        ) : (
          <span>{t(example ? 'krSampleInfo' : global ? 'krOnlyHere' : 'krLocal')}</span>
        )}
        {!global && (
          <div className="actions">
            <Button variant="link" onClick={check}>
              {t('krCheckList')}
            </Button>
            {!active && (
              <Button variant="link" onClick={browse}>
                {t('kwView')}
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
