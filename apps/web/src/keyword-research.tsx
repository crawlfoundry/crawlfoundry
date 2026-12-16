import { useState } from 'react'
import { Badge, Button, Heading, Notice } from '@crawlfoundry/ui'
import { normalize, type ImportOrigin } from '@crawlfoundry/contracts/keywords'
import type { AuditSummary } from '@crawlfoundry/contracts/audit'
import { usePage } from './context.ts'
import { Controls, useRivals } from './keyword-research-controls.tsx'
import { Examples, WebsiteIdeas } from './keyword-research-entry.tsx'
import { regionParams, type Region, type Selection } from './keyword-research-opportunities.ts'
import { useSiteOptions } from './site-options.ts'
import { ResultPanel } from './feature-state.tsx'
import { AddKeywords } from './keyword-dialogs.tsx'
import { type Mode, type Source } from './keyword-research-data.ts'
import { sample, sampleRows } from './keyword-research-examples.ts'
import { SampleSummary } from './keyword-research-details.tsx'
import { ResearchResults } from './keyword-research-results.tsx'
import { Input, WebsiteResults, type StoreTerms } from './keyword-research-sources.tsx'
import { useAuditIdeas, type Observed } from './keyword-research-observed.tsx'
import { Batch } from './keyword-research-batch.tsx'

type SaveRequest = {
  terms: string[]
  tracked: boolean
  origin: ImportOrigin
  settings: Region | undefined
  topic?: string | undefined
}
export function KeywordResearch({ global = false }: { global?: boolean }) {
  return global ? <Research /> : <ForWebsite />
}

function ForWebsite() {
  const { site } = usePage()
  const summary = site.latest
  const defaults = useSiteOptions()
  return (
    <ResultPanel query={defaults}>
      {({ market, language }) => {
        const region: Region = { market, language, device: 'desktop' }
        return summary &&
          summary.workspaceId === site.workspaceId &&
          summary.domain === site.domain &&
          summary.source !== 'sample' &&
          summary.pagesChecked > 0 ? (
          <Audited summary={summary} defaults={region} />
        ) : (
          <Research defaults={region} />
        )
      }}
    </ResultPanel>
  )
}

function Audited({ summary, defaults }: { summary: AuditSummary; defaults: Region }) {
  const audit = useAuditIdeas(summary)
  return <Research defaults={defaults} audit={audit} />
}

function Research({ defaults, audit }: { defaults?: Region; audit?: Observed }) {
  const { t, path, go, search, data, site, openSite, setFilterText, filterText } = usePage()
  const global = !defaults
  const initial = global ? '' : filterText
  const [text, set] = useState(initial)
  const [active, activate] = useState<{ phrase: string; example: boolean } | undefined>(
    initial ? { phrase: initial, example: false } : undefined,
  )
  const [opened, tabs] = useState<string[]>(initial ? [initial] : [])
  const [batch, check] = useState<string[]>()
  const [imported, add] = useState<SaveRequest>()
  const [saved, notice] = useState('')
  const [options, toggle] = useState(false)
  const [settings, configure] = useState<Pick<Selection, 'size' | 'related' | 'compare'>>({
    size: 100,
    related: true,
    compare: false,
  })
  const selection: Selection = {
    ...settings,
    market: search.kwMarket ?? defaults?.market ?? 'DE',
    language: search.kwLanguage ?? defaults?.language ?? 'de',
    device: search.kwDevice ?? 'desktop',
  }
  const rivals = useRivals(selection.market, !global && (options || settings.compare))
  const competitors = !global && settings.compare && !rivals.isError ? (rivals.data ?? []) : []
  const mode = search.kwMode ?? 'kwSimilar'
  const save: StoreTerms = (terms, tracked, origin, preset, topic) =>
    add({
      terms,
      tracked,
      origin,
      topic,
      settings: global
        ? undefined
        : {
            market: preset?.market ?? selection.market,
            language: preset?.language ?? selection.language,
            device: selection.device,
          },
    })
  function browse(text = '') {
    setFilterText(text, '/datenbank')
    openSite(site, '/datenbank', { ...regionParams(selection), origin: 'research' })
  }
  function update(patch: Partial<Selection>) {
    const value = { ...selection, ...patch }
    configure({ size: value.size, related: value.related, compare: value.compare })
    navigate(mode, search.kwSource, value)
  }
  function navigate(kwMode: Mode, kwSource?: Source, scope?: Region) {
    go(
      path,
      {
        ...search,
        ...(scope && regionParams(scope)),
        kwMode,
        kwSource,
        kwPage: undefined,
        direction: undefined,
        filter: undefined,
        status: undefined,
      },
      true,
    )
  }
  function show(phrase: string, example: boolean, source?: Source) {
    set(phrase)
    notice('')
    activate(phrase || source ? { phrase, example } : undefined)
    if (!example && phrase)
      tabs((items) => [phrase, ...items.filter((p) => normalize(p) !== normalize(phrase))].slice(0, 6))
    navigate(mode, source)
  }
  function research(terms: string[]) {
    const first = terms[0]
    if (!first) return
    show(first, false, search.url ? 'landing' : 'search')
    const keys = new Set(terms.map(normalize))
    tabs((items) => [...terms, ...items.filter((term) => !keys.has(normalize(term)))].slice(0, 6))
  }
  const typed = (terms: string[], tracked: boolean) => save(terms, tracked, 'manual')
  const choose = (phrase: string, source?: Source) => show(phrase, false, source)
  const globalWrite =
    global && data.sites.some((item) => item.modules?.includes('keywords') && item.canStart)
  return (
    <div className="stack kwr-area">
      {saved && <Notice tone="teal" icon="done" title={saved} />}
      {batch && !global ? (
        <Batch
          selection={selection}
          initial={batch}
          close={() => check(undefined)}
          save={typed}
          audit={audit?.rows ?? []}
        />
      ) : (
        <>
          {(!global || active || opened.length > 0) && (
            <div className="kwr-top">
              {!global && (
                <Heading title={t('keywordResearch')} subtitle={!active ? t('krStart') : null} />
              )}
              {(active || opened.length > 0) && (
                <div className="kwr-history" role="group" aria-label={t('krOpen')}>
                  {active?.example ? (
                    <Badge tone="teal">{t('krExample')}</Badge>
                  ) : (
                    opened.map((term) => (
                      <div key={term} className="kwr-chip">
                        <Button
                          variant="ghost"
                          aria-current={term === active?.phrase ? 'true' : undefined}
                          onClick={() => choose(term)}
                        >
                          <span className="truncate">{term}</span>
                        </Button>
                        <Button
                          variant="ghost"
                          icon="close"
                          aria-label={t('krClose', { term })}
                          onClick={() => {
                            const remaining = opened.filter((item) => item !== term)
                            tabs(remaining)
                            if (active?.phrase === term) choose(remaining[0] ?? '')
                          }}
                        />
                      </div>
                    ))
                  )}
                  {active && (
                    <Button variant="ghost" icon="plus" onClick={() => choose('')}>
                      {t('krFresh')}
                    </Button>
                  )}
                </div>
              )}
            </div>
          )}
          <Controls
            text={text}
            set={set}
            mode={mode}
            switchMode={(mode) => navigate(mode, search.kwSource)}
            selection={selection}
            update={update}
            options={options}
            toggle={() => toggle(!options)}
            rivals={rivals}
            active={!!active}
            example={!!active?.example}
            global={global}
            submit={choose}
            browse={() => browse()}
            check={() => check([])}
          />
          {!active ? (
            global ? (
              <Examples global preview={(phrase) => show(phrase, true)} />
            ) : (
              <WebsiteIdeas
                audit={audit}
                research={research}
                save={save}
                choose={choose}
                preview={(phrase) => show(phrase, true)}
                selection={selection}
                rivals={competitors}
              />
            )
          ) : active.example ? (
            <>
              {active.phrase === sample && mode !== 'kwTopics' && (
                <SampleSummary show={() => navigate('kwTopics')} />
              )}
              <ResearchResults
                example
                key={'sample/' + active.phrase + mode}
                rows={sampleRows(active.phrase, mode === 'kwQuestions', t)}
                mode={mode}
                choose={choose}
                writable={false}
                save={typed}
              />
            </>
          ) : global ? (
            <Input key={active.phrase} phrase={active.phrase} writable={globalWrite} save={typed} />
          ) : (
            <WebsiteResults
              audit={audit}
              check={check}
              selection={selection}
              rivals={competitors}
              browse={() => browse(active.phrase)}
              key={active.phrase}
              phrase={active.phrase}
              mode={mode}
              choose={choose}
              save={save}
            />
          )}
        </>
      )}
      {imported && (
        <AddKeywords
          global={global}
          preset={imported.settings}
          initial={imported.terms}
          origin={imported.origin}
          topic={imported.topic}
          tracked={imported.tracked}
          close={() => add(undefined)}
          done={(website, result) => {
            add(undefined)
            notice(t('kwSaved', { count: result.changed }))
            if (global) openSite(website, '/datenbank')
          }}
        />
      )}
    </div>
  )
}
