import { useState } from 'react'
import {
  Device,
  Market,
  ReadingInput,
  type KeywordRow,
  type SerpFeatures,
} from '@crawlfoundry/contracts/keywords'
import { Field, Notice, Select, StepDialog, type DialogStep } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { ImportFields } from './import-fields.tsx'
import { localTime } from './delimited.ts'
import { serpTemplate, metrics, readResults } from './keyword-input.ts'
import { useCommand } from './feature-state.tsx'
import { Paged } from './paged.tsx'
import { FeatureInputs, FeatureValues } from './rank-features-fields.tsx'

export function marketNames(locale: string) {
  const names = new Intl.DisplayNames(locale, { type: 'region' })
  return Market.shape.market.options.map((value) => ({ value, label: names.of(value) ?? value }))
}

export function MarketFields({
  value,
  change,
  both,
}: {
  value: Market
  both?: boolean
  change: (v: Market) => void
}) {
  const { locale, t } = usePage()
  const languages = new Intl.DisplayNames(locale, { type: 'language' })
  return (
    <div className="feature-form">
      <div className="stack compact">
        <span className="sub">{t('kwMarket')}</span>
        <Select
          label={t('kwMarket')}
          value={value.market}
          options={marketNames(locale)}
          change={(market) => change({ ...value, market })}
        />
      </div>
      <div className="stack compact">
        <span className="sub">{t('kwLanguage')}</span>
        <Select
          label={t('kwLanguage')}
          value={value.language}
          options={Market.shape.language.options.map((v) => ({ value: v, label: languages.of(v) ?? v }))}
          change={(language) => change({ ...value, language })}
        />
      </div>
      {!both && (
        <div className="stack compact">
          <span className="sub">{t('kwDevice')}</span>
          <Select
            label={t('kwDevice')}
            value={value.device}
            options={Device.options.map((v) => ({
              value: v,
              label: t(v === 'mobile' ? 'kwMobile' : 'kwDesktop'),
            }))}
            change={(device) => change({ ...value, device })}
          />
        </div>
      )}
      <Field
        label={t('kwPlace')}
        type="text"
        maxLength={64}
        optional
        value={value.location ?? ''}
        change={(location) => change({ ...value, location: location || null })}
      />
    </div>
  )
}

type Dismiss = { close: () => void }
export function Measure({
  entry,
  kind,
  close,
  done,
}: Dismiss & { entry: KeywordRow; kind: ReadingInput['kind']; done: () => void }) {
  const { client, t } = usePage()
  const { run, pending, problem } = useCommand()
  const [when, setWhen] = useState(() => localTime())
  const [{ text, file }, input] = useState({ text: '', file: false })
  const [features, setFeatures] = useState<SerpFeatures>({})
  const [values, set] = useState<Record<string, string>>({})
  const [currency, choose] = useState('EUR')
  const [bad, invalid] = useState(false)
  const [preview, confirm] = useState<ReadingInput | null>(null)
  const fields = [
    ['volume', 'kwVolume'],
    ['difficulty', 'kwDifficulty'],
    ['competition', 'kwCompetition'],
    ['cpc_minor', 'kwCsvPrice'],
  ] as const
  const title = t(kind === 'serp' ? 'kwAddSerp' : 'kwAddMetrics')
  function check(go: () => void) {
    try {
      const observedAt = new Date(when).getTime()
      if (!Number.isFinite(observedAt) || observedAt > Date.now()) throw new Error('date')
      const value =
        kind === 'serp'
          ? { ...readResults(text, file), ...(Object.keys(features).length && { features }) }
          : metrics({ ...values, currency: values.cpc_minor ? currency : '' })
      confirm(
        ReadingInput.parse({ kind, observedAt, source: file ? 'file' : 'manual', costCents: 0, value }),
      )
      invalid(false)
      go()
    } catch {
      invalid(true)
    }
  }
  const wrong = bad && <Notice title={t('kwInvalid')} alert tone="red" />
  const steps: DialogStep[] = [
    {
      id: 'values',
      label: t('exData'),
      next: { ...(kind === 'metrics' && { label: t('kwPreview') }), run: check },
      content: (
        <>
          <div className="feature-inset stack compact">
            <strong>{entry.phrase}</strong>
            <span>
              {entry.market} · {entry.language.toUpperCase()} ·{' '}
              {t(entry.device === 'mobile' ? 'kwMobile' : 'kwDesktop')}
              {entry.location ? ' · ' + entry.location : ''}
            </span>
            <span className="sub">{t('kwOffline')}</span>
          </div>
          <Field type="datetime-local" label={t('kwWhen')} value={when} change={setWhen} />
          {kind === 'serp' ? (
            <ImportFields
              columns={serpTemplate}
              name="serp"
              text={text}
              isFile={file}
              label={t('kwInputSerp')}
              hint={t('kwFormatSerp')}
              change={(text, file) => {
                if (!text) setFeatures({})
                input({ text, file })
              }}
            />
          ) : (
            <>
              <div className="feature-form kd-figures">
                {fields.map(([id, label]) => (
                  <div key={id}>
                    <Field
                      type="text"
                      label={t(label)}
                      optional
                      value={values[id] ?? ''}
                      maxLength={12}
                      change={(value) => set({ ...values, [id]: value })}
                    />
                    {id === 'cpc_minor' && (
                      <Select
                        label={t('kwCurrency')}
                        value={currency}
                        change={choose}
                        options={['EUR', 'USD', 'GBP', 'CHF', 'CAD', 'AUD'].map((value) => ({
                          value,
                          label: value,
                        }))}
                      />
                    )}
                  </div>
                ))}
              </div>
              <p>{t('kwFormatMetrics')}</p>
            </>
          )}
          {wrong}
        </>
      ),
    },
    ...(kind === 'serp'
      ? [
          {
            id: 'features',
            label: t('rfTitle'),
            next: { label: t('kwPreview'), run: check },
            content: (
              <>
                <FeatureInputs value={features} change={setFeatures} />
                {wrong}
              </>
            ),
          },
        ]
      : []),
    {
      id: 'check',
      label: t('kwPreview'),
      content: (
        <>
          <strong>{when.replace('T', ' ')}</strong>
          <div className="sub">
            {t('source')} · {t(file ? 'kwFromCsv' : 'kwManual')}
          </div>
          {preview?.kind === 'serp' ? (
            <>
              <p>
                {t('kwDepth')} · {preview.value.depth}
              </p>
              <FeatureValues features={preview.value.features} />
              <Paged items={preview.value.results} most={8}>
                {(shown) => (
                  <ol className="import-preview">
                    {shown.map((r) => (
                      <li key={r.absolute} title={r.url}>
                        <strong>{r.organic ?? '–'}</strong> · {r.url}
                      </li>
                    ))}
                  </ol>
                )}
              </Paged>
            </>
          ) : (
            <div>
              {fields.map(([id, label]) => (
                <p key={id}>
                  {t(label)} · {values[id] || '–'}
                  {id === 'cpc_minor' && values[id] ? ' ' + currency : ''}
                </p>
              ))}
            </div>
          )}
          <div className="sub">{t('kwSourceNotice')}</div>
          {problem}
        </>
      ),
    },
  ]
  return (
    <StepDialog
      title={title}
      closeLabel={t('close')}
      close={close}
      busy={pending}
      steps={steps}
      finish={{
        label: t('save'),
        ready: !!preview,
        run: () => preview && run(() => client.addReading({ id: entry.id, reading: preview }), done),
      }}
    />
  )
}
