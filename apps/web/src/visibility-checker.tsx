import { useState } from 'react'
import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import { Button, Field, Icon, Notice, Panel, Segments, Select } from '@crawlfoundry/ui'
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

type Peers = { domains: string[]; change: (domains: string[]) => void }

// Further domains beside the own one, judged by the same answers.
function Compare({ domains, change }: Peers) {
  const { site, locale, t } = usePage()
  const c = checkerCopy[locale]
  const [input, setInput] = useState('')
  const [invalid, warn] = useState(false)
  const found = foundDomain(input)
  const known = found === site.domain || domains.includes(found ?? '')
  return (
    <form
      className="vc-compare"
      onSubmit={(event) => {
        event.preventDefault()
        if (!found || known) return warn(true)
        change([...domains, found])
        setInput('')
        warn(false)
      }}
    >
      <Field
        type="text"
        label={c.compare}
        placeholder={c.example}
        value={input}
        change={(value) => {
          setInput(value)
          warn(false)
        }}
        maxLength={2048}
      />
      <Button type="submit" icon="plus" className="icon-only" aria-label={c.add} title={c.add} />
      <DomainAnswer t={t} value={input} change={setInput} row tried={invalid} />
      {invalid && known && <Notice tone="amber" title={c.known} />}
      {domains.map((domain) => (
        <Button
          key={domain}
          icon="close"
          title={c.remove}
          onClick={() => change(domains.filter((item) => item !== domain))}
        >
          {domain}
        </Button>
      ))}
    </form>
  )
}

function Report({ entries, peers }: { entries: Entry[]; peers: Peers }) {
  const { site, locale } = usePage()
  return (
    <>
      <Compare {...peers} />
      <CheckerReport entries={entries} domain={site.domain} locale={locale} peers={peers.domains} />
    </>
  )
}

function Saved({ data, peers }: { data: Visibility; peers: Peers }) {
  const { site, locale, t, openSite } = usePage()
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
      {value && choices.size > 1 && (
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
      {entries.length ? (
        <Report entries={entries} peers={peers} />
      ) : (
        <Notice
          icon="bot"
          title={c.empty}
          action={
            <Button variant="link" onClick={() => openSite(site, '/ki/tracking')}>
              {t('aiTracking')}
            </Button>
          }
        />
      )}
    </>
  )
}

// Questions from before the shared explorer keep their answers here.
function useEarlier(page: number) {
  const { client, site } = usePage()
  return useSiteQuery(
    ['visibility-checker', 'explorer', page],
    async (signal) => {
      const data = await client.visibilityRuns({ action: 'explorer-status', page }, signal)
      const runs = data.explorations ?? []
      if (
        data.workspaceId !== site.workspaceId ||
        runs.some((run) => run.workspaceId !== site.workspaceId)
      )
        throw new RequestError('proxy')
      return { runs, total: data.explorationTotal ?? runs.length }
    },
    site.canStart,
  )
}

function Earlier({
  query,
  page,
  go,
  peers,
}: {
  query: ReturnType<typeof useEarlier>
  page: number
  go: (page: number) => void
  peers: Peers
}) {
  const { locale } = usePage()
  const [id, choose] = useState('')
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
            <Report
              peers={peers}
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

// Free of charge: the answers a website has already stored, read for the links to its domain.
export function SavedCitations({ sites }: { sites: WorkspaceOverview[] }) {
  const { site, locale, t, go } = usePage()
  const c = checkerCopy[locale]
  const [source, select] = useState<'saved' | 'explorer'>('saved')
  const [page, turn] = useState(1)
  const [domains, change] = useState<string[]>([])
  const peers = { domains, change }
  const query = useVisibility({ page, includeSources: true })
  const [past, turnPast] = useState(1)
  const earlier = useEarlier(past)
  return (
    <Panel
      className="visibility-checker"
      title={
        <>
          {t('bcOwn')}
          <span className="vc-method" title={[c.scope, c.hint, c.other].join(' ')}>
            <Icon name="info" />
          </span>
        </>
      }
      tools={
        <>
          {(source === 'explorer' || !!earlier.data?.total) && (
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
          <Select
            label={t('site')}
            value={site.workspaceId}
            options={sites.map((own) => ({ value: own.workspaceId, label: own.domain }))}
            change={(own) => go('/tools', { tool: 'checker', site: own }, true)}
          />
        </>
      }
    >
      <div className="vc-body">
        {source === 'explorer' ? (
          <Earlier query={earlier} page={past} go={turnPast} peers={peers} />
        ) : (
          <ResultPanel query={query}>
            {(data) => (
              <>
                <Saved data={data} peers={peers} />
                <Pages page={page} change={turn} limit={promptLimit} total={data.total} />
              </>
            )}
          </ResultPanel>
        )}
      </div>
    </Panel>
  )
}
