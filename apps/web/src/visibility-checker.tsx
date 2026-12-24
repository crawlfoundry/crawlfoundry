import { createContext, useContext, useState } from 'react'
import { Button, Field, Notice, PageHeader, Segments, Select } from '@crawlfoundry/ui'
import { DomainAnswer } from './domain-field.tsx'
import { foundDomain } from './domain-input.ts'
import { promptLimit, type Visibility } from '@crawlfoundry/contracts/visibility'
import { usePage } from './context.ts'
import { Pages } from './documents.tsx'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import { RequestError } from './api.ts'
import { campaignKey, latestAnswers } from './visibility-data.ts'
import { useVisibility } from './visibility-query.ts'
import { checkerCopy } from './visibility-checker-copy.ts'
import { CheckerReport, type Entry } from './visibility-checker-report.tsx'
import './visibility-checker-style.css'

const Comparison = createContext(false)

function Reports({ entries }: { entries: Entry[] }) {
  const { site, locale, t } = usePage()
  const c = checkerCopy[locale]
  const compare = useContext(Comparison)
  const [domains, setDomains] = useState<string[]>([])
  const [input, setInput] = useState('')
  const [invalid, warn] = useState(false)

  const found = foundDomain(input)
  const known = found === site.domain || domains.includes(found ?? '')
  const add = () => {
    if (!found || known) return warn(true)
    setDomains([...domains, found])
    setInput('')
    warn(false)
  }
  return (
    <>
      {compare && (
        <>
          <div className="feature-row">
            <Field
              label={c.domain}
              value={input}
              change={(value) => {
                setInput(value)
                warn(false)
              }}
              maxLength={2048}
            />
            <Button icon="plus" onClick={add}>
              {c.add}
            </Button>
            <small>{c.same}</small>
          </div>
          <DomainAnswer t={t} value={input} change={setInput} row tried={invalid} />
          {invalid && known && <Notice tone="amber" title={c.known} />}
          {domains.length > 0 && (
            <div className="feature-row">
              {domains.map((domain) => (
                <Button
                  key={domain}
                  onClick={() => setDomains(domains.filter((item) => item !== domain))}
                >
                  {domain} · {c.remove}
                </Button>
              ))}
            </div>
          )}
        </>
      )}
      {!entries.length && <Notice title={c.empty} />}
      <CheckerReport
        entries={entries}
        domain={site.domain}
        locale={locale}
        peers={compare ? domains : []}
      />
    </>
  )
}

function Saved({ data }: { data: Visibility }) {
  const { locale, t } = usePage()
  const c = checkerCopy[locale]
  const [key, choose] = useState('')
  const choices = new Map(
    data.questions.map((q) => [
      campaignKey(q.body),
      [q.body.brand, q.body.market, q.body.language].join(' · '),
    ]),
  )
  const value = choices.has(key) ? key : choices.keys().next().value
  const questions = new Map(
    data.questions.filter((q) => campaignKey(q.body) === value).map((q) => [q.id, q.body.text]),
  )
  const entries = latestAnswers(data.observations).flatMap((o) => {
    const text = questions.get(o.prompt)
    return text
      ? [
          {
            id: o.id,
            question: o.prompt,
            text,
            model: o.model,
            time: o.observedAt,
            urls:
              o.citations === 0
                ? []
                : o.citationUrls?.length === o.citations
                  ? o.citationUrls
                  : undefined,
          },
        ]
      : []
  })
  return (
    <>
      {value && (
        <Select
          label={c.campaign}
          value={value}
          options={Array.from(choices, ([value, label]) => ({ value, label }))}
          change={choose}
        />
      )}
      {data.observationsTotal > data.observations.length && (
        <Notice
          tone="amber"
          title={t('visLimited', { shown: data.observations.length, total: data.observationsTotal })}
        />
      )}

      <Reports entries={entries} />
    </>
  )
}

function ExplorerResults() {
  const { client, site, locale } = usePage()
  const [id, choose] = useState('')
  const [page, go] = useState(1)
  const query = useSiteQuery(['visibility-checker', 'explorer', page], async (signal) => {
    const data = await client.visibilityRuns({ action: 'explorer-status', page }, signal)
    const runs = data.explorations ?? []
    if (
      data.workspaceId !== site.workspaceId ||
      runs.some((run) => run.workspaceId !== site.workspaceId)
    )
      throw new RequestError('proxy')
    return { runs, total: data.explorationTotal ?? runs.length }
  })
  return (
    <ResultPanel query={{ ...query, data: query.isPlaceholderData ? undefined : query.data }}>
      {({ runs, total }) => {
        const run = runs.find((item) => item.id === id) ?? runs[0]
        return (
          <>
            <Pages
              page={page}
              total={total}
              change={(next) => {
                choose('')
                go(next)
              }}
            />
            {run && (
              <Select
                label={checkerCopy[locale].run}
                value={run.id}
                change={choose}
                options={runs.map((item) => ({
                  value: item.id,
                  label: [
                    new Date(item.createdAt).toLocaleString(locale),
                    item.market,
                    item.language,
                    item.text,
                  ].join(' · '),
                }))}
              />
            )}
            <Reports
              entries={
                run?.results.map((result) => ({
                  id: result.provider,
                  question: run.id,
                  text: run.text,
                  model: result.label,
                  time: run.createdAt,
                  urls: result.state === 'completed' ? result.citations : undefined,
                })) ?? []
              }
            />
          </>
        )
      }}
    </ResultPanel>
  )
}

function Checker() {
  const { site, locale, openSite } = usePage()
  const c = checkerCopy[locale]
  const [mode, setMode] = useState('single')
  const [source, select] = useState('saved')
  const [page, go] = useState(1)
  const saved = source === 'saved' || !site.canStart
  const query = useVisibility({ page, includeSources: true }, saved)
  return (
    <Comparison.Provider value={mode === 'compare'}>
      <div className="visibility-checker">
        <PageHeader
          title={c.title}
          tabs={{
            label: c.title,
            selected: mode,
            change: setMode,
            items: [
              { id: 'single', label: c.single },
              { id: 'compare', label: c.compare },
            ],
          }}
          actions={
            site.canStart && (
              <Button variant="primary" icon="plus" onClick={() => openSite(site, '/ki/explorer')}>
                {c.new}
              </Button>
            )
          }
        />
        <div className="vc-body">
          <b className="vc-site">{site.domain}</b>
          {site.canStart && (
            <Segments
              label={c.source}
              value={source}
              change={select}
              options={[
                { value: 'saved', label: c.saved },
                { value: 'explorer', label: c.explorer },
              ]}
            />
          )}
          {saved ? (
            <ResultPanel query={query}>
              {(data) => (
                <>
                  <Saved data={data} />
                  <Pages page={page} change={go} limit={promptLimit} total={data.total} />
                </>
              )}
            </ResultPanel>
          ) : (
            <ExplorerResults />
          )}
          <details className="vc-method">
            <summary>{c.method}</summary>
            {saved && c.scope} {c.hint} {c.other}
          </details>
        </div>
      </div>
    </Comparison.Provider>
  )
}

export function VisibilityChecker() {
  const { site, t } = usePage()
  return site.modules?.includes('visibility') ? (
    <Checker key={site.workspaceId} />
  ) : (
    <Notice title={t('notAvailable')} />
  )
}
