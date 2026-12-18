import { useState, useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import {
  Device,
  ImportKeywords,
  Market,
  type ImportOrigin,
  ReadingInput,
  type KeywordRow,
  type MutationResult,
  type SerpFeatures,
} from '@crawlfoundry/contracts/keywords'
import { Button, Dialog, Field, Check, Select, Notice } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { workspaceApi } from './api.ts'
import { ImportError, ImportFields } from './import-fields.tsx'
import { localTime } from './delimited.ts'
import { template, serpTemplate, metrics, readEntries, readResults } from './keyword-input.ts'
import { useCommand, ResultPanel } from './feature-state.tsx'
import { originLabel } from './keyword-library-data.ts'
import { FeatureInputs, FeatureValues } from './rank-features-fields.tsx'

export function marketNames(locale: string) {
  const names = new Intl.DisplayNames(locale, { type: 'region' })
  return Market.shape.market.options.map((value) => ({ value, label: names.of(value) ?? value }))
}

export function MarketFields({ value, change }: { value: Market; change: (v: Market) => void }) {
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
type ImportOptions = Dismiss & {
  preset?:
    (Pick<Market, 'market' | 'language'> & Partial<Pick<Market, 'device' | 'location'>>) | undefined
  global?: boolean
  tracked?: boolean
  initial?: string[]
  origin?: ImportOrigin
  topic?: string | undefined
  // A list the keywords join, prefilled and changeable.
  list?: string | undefined
  done: (site: WorkspaceOverview, result: MutationResult, submitted: ImportKeywords) => void
}

export function AddKeywords(options: ImportOptions) {
  const { site, data, t, generation } = usePage()
  const [choice, choose] = useState(options.global ? '' : String(site.workspaceId))
  const sites = data.sites.filter((s) => s.modules?.includes('keywords') && s.canStart)
  const target = sites.find((s) => s.workspaceId === choice)
  const defaults = useQuery({
    enabled: !!target,
    queryKey: ['preferences', generation, target?.workspaceId, target?.accessRevision],
    queryFn: ({ signal }) => workspaceApi(data.identity.session, target ?? site).settings(signal),
    gcTime: 0,
    retry: false,
  })
  return (
    <Dialog title={t('kwAdd')} closeLabel={t('close')} close={options.close}>
      <div className="stack">
        {options.global && (
          <div className="stack compact">
            <span>{t('kwTarget')}</span>
            <Select
              label={t('kwTarget')}
              value={target?.workspaceId ?? ''}
              change={choose}
              options={[
                { value: '', label: t('kwSelectTarget') },
                ...sites.map((s) => ({
                  value: s.workspaceId,
                  label: s.organization + ' · ' + s.domain,
                })),
              ]}
            />
          </div>
        )}
        {target && (
          <ResultPanel query={defaults}>
            {(settings) => (
              <KeywordForm
                {...options}
                key={target.workspaceId}
                target={target}
                market={{
                  market: options.preset?.market ?? settings.market,
                  language: options.preset?.language ?? settings.language,
                  device: options.preset?.device ?? 'desktop',
                  location: options.preset?.location ?? null,
                  engine: 'google',
                }}
              />
            )}
          </ResultPanel>
        )}
      </div>
    </Dialog>
  )
}
function KeywordForm({
  close,
  done,
  market: initialMarket,
  initial = [],
  origin = 'manual',
  topic,
  tracked: initialTracked = false,
  list: initialList,
  target,
}: ImportOptions & { market: Market; target: WorkspaceOverview }) {
  const { data, t, locale } = usePage()
  const { run, problem, pending } = useCommand()
  const [market, setMarket] = useState(initialMarket)
  const [list, setList] = useState(initialList ?? '')
  const [tracked, setTracked] = useState(initialTracked)
  const [{ text, file }, input] = useState({ text: initial.join('\n'), file: false })
  const [confirmed, confirm] = useState(false)
  const parsed = useMemo(() => {
    try {
      const entries = readEntries(text, file)
      return {
        entries: topic && !file ? entries.map((entry) => ({ ...entry, topic })) : entries,
        error: null,
      }
    } catch (error) {
      return { entries: [], error }
    }
  }, [text, file, topic])
  const source = file ? 'csv' : origin
  const result = ImportKeywords.safeParse({
    ...market,
    location: market.location?.trim() || null,
    entries: parsed.entries,
    list: list.trim() || null,
    tracked,
    source,
    maximumCents: 0,
  })
  function submit() {
    if (!result.success) return
    const client = workspaceApi(data.identity.session, target)
    run(
      () => client.importKeywords(result.data),
      (v) => done(target, v, result.data),
    )
  }
  return (
    <form
      className="stack"
      onSubmit={(event) => {
        event.preventDefault()
        if (confirmed) submit()
        else if (result.success) confirm(true)
      }}
    >
      <div className="feature-inset stack compact">
        <strong>{t('kwDestination', { domain: target.domain })}</strong>
        <span className="sub">
          {target.organization} · {t('kwOffline')}
        </span>
      </div>
      {confirmed ? (
        <div className="stack compact">
          <strong>{t('kwRecordCount', { count: parsed.entries.length })}</strong>
          <div className="sub">
            {t('source')} · {t(originLabel(source))}
          </div>
          <div className="sub">
            {market.market} · {market.language.toUpperCase()} ·{' '}
            {t(market.device === 'desktop' ? 'kwDesktop' : 'kwMobile')}
            {market.location ? ' · ' + market.location : ''}
          </div>
          {list && (
            <span>
              {t('kwList')} · {list}
            </span>
          )}
          {topic && !file && (
            <span>
              {t('kwTopic')} · <bdi>{topic}</bdi>
            </span>
          )}
          {tracked && <span>{t('kwTracking')}</span>}
          <ol className="import-preview">
            {parsed.entries.map((e) => (
              <li key={e.phrase}>
                {e.phrase}
                {e.metrics && (
                  <span className="sub">
                    {' '}
                    ·{' '}
                    {new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(
                      e.metrics.observedAt,
                    )}
                    {e.metrics.value.volume != null &&
                      ' · ' + t('kwVolume') + ' ' + e.metrics.value.volume.toLocaleString(locale)}
                    {e.metrics.value.difficulty != null &&
                      ' · ' +
                        t('kwDifficulty') +
                        ' ' +
                        e.metrics.value.difficulty.toLocaleString(locale)}
                  </span>
                )}
              </li>
            ))}
          </ol>
          {parsed.entries.some((entry) => !!entry.metrics) && (
            <div className="sub">{t('kwPresent')}</div>
          )}
          {result.success && <ImportCheck target={target} input={result.data} />}
        </div>
      ) : (
        <>
          <ImportFields
            name="keywords"
            columns={template}
            text={text}
            isFile={file}
            change={(text, file) => input({ text, file })}
            label={t('kwInput')}
            hint={t(file ? 'kwCsvHelp' : 'klInputHelp')}
          />
          {file && <div className="sub">{t('kwCsvHint')}</div>}
          <ImportError error={parsed.error} />
          <MarketFields value={market} change={setMarket} />
          <Field
            type="text"
            label={t('kwListHelp')}
            value={list}
            change={setList}
            optional
            maxLength={64}
          />
          <Check label={t('kwTracking')} checked={tracked} change={setTracked} />
          {file && <div className="sub">{t('klRecorded')}</div>}
        </>
      )}
      {problem}
      <div className="actions end">
        <Button disabled={pending} onClick={() => (confirmed ? confirm(false) : close())}>
          {t(confirmed ? 'back' : 'cancel')}
        </Button>
        <Button variant="primary" type="submit" disabled={!result.success || pending}>
          {t(confirmed ? 'kwImportConfirm' : 'kwPreview')}
        </Button>
      </div>
    </form>
  )
}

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
  function submit() {
    if (preview) {
      run(() => client.addReading({ id: entry.id, reading: preview }), done)
      return
    }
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
    } catch {
      invalid(true)
    }
  }
  return (
    <Dialog title={title} close={close} closeLabel={t('close')}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <div className="feature-inset stack compact">
          <strong>{entry.phrase}</strong>
          <span>
            {entry.market} · {entry.language.toUpperCase()} ·{' '}
            {t(entry.device === 'mobile' ? 'kwMobile' : 'kwDesktop')}
            {entry.location ? ' · ' + entry.location : ''}
          </span>
          <span className="sub">{t('kwOffline')}</span>
        </div>
        {preview ? (
          <div className="stack compact">
            <strong>{when.replace('T', ' ')}</strong>
            <div className="sub">
              {t('source')} · {t(preview.source === 'file' ? 'kwFromCsv' : 'kwManual')}
            </div>
            {preview.kind === 'serp' ? (
              <>
                <p>
                  {t('kwDepth')} · {preview.value.depth}
                </p>
                <FeatureValues features={preview.value.features} />
                <ol className="import-preview">
                  {preview.value.results.map((r) => (
                    <li key={r.absolute}>
                      <strong>{r.organic ?? '–'}</strong> · {r.url}
                    </li>
                  ))}
                </ol>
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
          </div>
        ) : (
          <>
            <Field type="datetime-local" label={t('kwWhen')} value={when} change={setWhen} />
            {kind === 'serp' ? (
              <>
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
                <FeatureInputs value={features} change={setFeatures} />
              </>
            ) : (
              <>
                <div className="feature-form">
                  {fields.map(([id, label]) => (
                    <Field
                      key={id}
                      type="text"
                      label={t(label)}
                      optional
                      value={values[id] ?? ''}
                      maxLength={12}
                      change={(value) => set({ ...values, [id]: value })}
                    />
                  ))}
                  <Select
                    label={t('kwCurrency')}
                    value={currency}
                    change={choose}
                    options={['EUR', 'USD', 'GBP', 'CHF', 'CAD', 'AUD'].map((value) => ({
                      value,
                      label: value,
                    }))}
                  />
                </div>
                <p>{t('kwFormatMetrics')}</p>
              </>
            )}
          </>
        )}
        <div className="sub">{t('kwSourceNotice')}</div>
        {bad && <Notice title={t('kwInvalid')} alert tone="red" />}
        {problem}
        <div className="actions end">
          <Button onClick={() => (preview ? confirm(null) : close())} disabled={pending}>
            {t(preview ? 'back' : 'cancel')}
          </Button>
          <Button variant="primary" type="submit" disabled={pending}>
            {t(preview ? 'save' : 'kwPreview')}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}

// Before an import: how many phrases are new and how many the database already
// holds. Importing is free, figures are bought afterwards with a quoted price.
function ImportCheck({ target, input }: { target: WorkspaceOverview; input: ImportKeywords }) {
  const { data, t, locale, generation } = usePage()
  const phrases = input.entries.map((entry) => entry.phrase)
  const check = useQuery({
    queryKey: [
      'import-check',
      generation,
      target.workspaceId,
      target.accessRevision,
      input.market,
      input.language,
      input.device,
      input.location,
      phrases,
    ],
    queryFn: async ({ signal }) => {
      const client = workspaceApi(data.identity.session, target)
      const batches = []
      for (let i = 0; i < phrases.length; i += 20) batches.push(phrases.slice(i, i + 20))
      const found = await Promise.all(
        batches.map((batch) =>
          client.lookupKeywords(
            {
              market: input.market,
              language: input.language,
              device: input.device,
              location: input.location,
              engine: 'google',
              phrases: batch,
            },
            signal,
          ),
        ),
      )
      return found.flatMap((r) => r.ids).filter((id) => id !== null).length
    },
    retry: false,
  })
  const n = (v: number) => v.toLocaleString(locale)
  return (
    <div className="feature-inset stack compact" role="status">
      <strong>
        {check.data === undefined
          ? t('klCheckRunning')
          : t('klCheckResult', { fresh: n(phrases.length - check.data), known: n(check.data) })}
      </strong>
      <span className="sub">{t('klImportFree')}</span>
    </div>
  )
}
