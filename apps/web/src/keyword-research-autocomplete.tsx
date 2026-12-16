import { useState } from 'react'
import { Button, Dialog, Notice, Select } from '@crawlfoundry/ui'
import { SuggestionQuery, type Suggestions } from '@crawlfoundry/contracts/keywords'
import { displayDate, usePage } from './context.ts'
import { errorLabel, RequestError } from './api.ts'
import { useCommand } from './evidence.tsx'

import { marketNames } from './keyword-dialogs.tsx'

export type Fetched = { query: SuggestionQuery; result: Suggestions }
const verticalLabels = {
  web: 'msWeb',
  youtube: 'krYoutube',
  shopping: 'krShopping',
  news: 'msNews',
  images: 'msImage',
} as const

export function Scope({ query, result }: Fetched) {
  const { t, locale } = usePage()
  const country = new Intl.DisplayNames(locale, { type: 'region' })
  const language = new Intl.DisplayNames(locale, { type: 'language' })
  return (
    <span className="sub">
      {country.of(query.market)} · {language.of(query.language)} · {t(verticalLabels[query.vertical])}
      {result.cached && ' · ' + t('krCached')}
      {result.fetchedAt && ' · ' + t('krFetched', { at: displayDate(result.fetchedAt, locale) })}
    </span>
  )
}

type Options = {
  initial: SuggestionQuery
  close: () => void
  accept: (output: Fetched) => void
}
function Request({ initial, close, accept, refresh }: Options & { refresh: boolean }) {
  const { t, locale, site, client } = usePage()
  const [values, set] = useState(initial)
  const { run, error, dismiss, busy } = useCommand()
  const fresh =
    refresh &&
    values.market === initial.market &&
    values.language === initial.language &&
    values.vertical === initial.vertical
  const languages = new Intl.DisplayNames(locale, { type: 'language' })
  const update = (patch: Partial<SuggestionQuery>) => {
    set({ ...values, ...patch })
    dismiss()
  }
  return (
    <div className="stack">
      <strong className="feature-wrap">{values.phrase}</strong>
      <div className="feature-form">
        <div className="stack compact">
          <span className="sub">{t('kwMarket')}</span>
          <Select
            label={t('kwMarket')}
            disabled={busy}
            value={values.market}
            options={marketNames(locale)}
            change={(market) => update({ market })}
          />
        </div>
        <div className="stack compact">
          <span className="sub">{t('kwLanguage')}</span>
          <Select
            label={t('kwLanguage')}
            disabled={busy}
            value={values.language}
            options={SuggestionQuery.shape.language.options.map((value) => ({
              value,
              label: languages.of(value) ?? value,
            }))}
            change={(language) => update({ language })}
          />
        </div>
        <div className="stack compact">
          <span className="sub">{t('krVertical')}</span>
          {values.direct ? (
            <span>{t('msWeb')}</span>
          ) : (
            <Select
              label={t('krVertical')}
              disabled={busy}
              value={values.vertical}
              options={SuggestionQuery.shape.vertical.options.map((value) => ({
                value,
                label: t(verticalLabels[value]),
              }))}
              change={(vertical) => update({ vertical })}
            />
          )}
        </div>
      </div>
      <Notice
        title={site.domain}
        icon="globe"
        description={t(values.direct ? 'krDirectQuerySent' : 'krQuerySent')}
      />
      {busy && (
        <p className="sub" role="status">
          {t('krRemoteWait')}
        </p>
      )}
      {!!error && (
        <Notice
          tone="red"
          alert
          title={t(
            error instanceof RequestError && error.code === 'unavailable'
              ? 'krRemoteFailed'
              : errorLabel(error),
          )}
        />
      )}
      <div className="actions end">
        <Button onClick={close}>{t('cancel')}</Button>
        <Button
          disabled={busy}
          icon={busy ? 'loading' : 'search'}
          variant="primary"
          onClick={() =>
            run(
              () => client.suggest(fresh ? { ...values, fresh: true } : values),
              (result) => accept({ result, query: values }),
            )
          }
        >
          {t(busy ? 'loading' : fresh ? 'krAgain' : 'krRequest')}
        </Button>
      </div>
    </div>
  )
}

export function Autocomplete({
  direct,
  phrase,
  previous,
  preset,
  close,
  accept,
}: Omit<Options, 'initial'> & {
  direct: SuggestionQuery['direct']
  phrase: string
  previous: SuggestionQuery | undefined
  preset: Pick<SuggestionQuery, 'market' | 'language'>
}) {
  const { t } = usePage()
  return (
    <Dialog title={t('krAutocomplete')} closeLabel={t('close')} close={close}>
      <Request
        refresh={!!previous}
        close={close}
        accept={accept}
        initial={
          previous ?? {
            phrase,
            language: preset.language,
            market: preset.market,
            vertical: 'web',
            direct,
          }
        }
      />
    </Dialog>
  )
}
