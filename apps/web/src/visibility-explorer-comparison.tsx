import { useState } from 'react'
import { Badge, Button, Panel } from '@crawlfoundry/ui'
import type { Exploration } from '@crawlfoundry/contracts/visibility'
import { useSessionPage } from './context.ts'
import { euro, usd } from './order-money.tsx'
import { ranking } from './visibility-explorer-ranking.ts'

export function modelTitle({ label, model }: { label: string; model: string }) {
  return label.trim().toLowerCase() === model.trim().toLowerCase() ? label : label + ' · ' + model
}

export const copy = {
  de: {
    history: 'Verlauf',
    track: 'Ins Tracking übernehmen',
    newQuestion: 'Neue Frage',
    back: 'Zurück',
    answer: 'Antwort',
    sources: 'Quellen',
    search: 'Fragen suchen',
    empty: 'Keine passenden Fragen',
    domains: 'Zitierte Domains',
    queries: 'Suchanfragen',
    missing: 'Keine Suchanfragen übermittelt. Ob gesucht wurde, bleibt offen.',
    hint: 'Modellabfragen starten erst nach deiner Bestätigung.',
    fee: 'Gebühr',
    edit: 'Frage ändern',
    running: 'Abfrage läuft',
    operator: 'Betreiber zahlt direkt',
    payer: 'Abrechnung über das Organisationsguthaben',
    unknown: 'Keine Angaben',
    failed: 'Abfrage fehlgeschlagen',
    invalid: 'Antwort ungültig',
    limit: 'Anbieterlimit erreicht · Kontingent prüfen',
    access: 'Zugriff abgelehnt · Verbindung prüfen',
    request: 'Anfrage abgelehnt · Modell und Einstellungen prüfen',
    searchFailure: 'Fehler der Suchmaschine',
  },
  en: {
    history: 'History',
    track: 'Add to tracking',
    newQuestion: 'New question',
    back: 'Back',
    answer: 'Answer',
    sources: 'Sources',
    search: 'Search questions',
    empty: 'No matching questions',
    domains: 'Cited domains',
    queries: 'Search queries',
    missing: 'No search queries reported. Search activity is unknown.',
    hint: 'Model requests start only after you confirm.',
    fee: 'Fee',
    edit: 'Edit question',
    running: 'Request in progress',
    operator: 'Operator pays directly',
    payer: 'Billed to the organization balance',
    unknown: 'No data',
    failed: 'Request failed',
    invalid: 'Invalid response',
    limit: 'Provider limit reached · Check quota',
    access: 'Access denied · Check connection',
    request: 'Request rejected · Check model and settings',
    searchFailure: 'Search engine error',
  },
}
type View = 'answer' | 'sources' | 'queries'
export function Comparison({ exploration }: { exploration: Exploration }) {
  const { t, locale } = useSessionPage()
  const c = copy[locale]
  const { results } = exploration
  const [views, setViews] = useState<Record<number, View>>({})
  const [focus, select] = useState<{ index: number; name: string; view: View }>()
  function show(index: number, view: View, name?: string) {
    setViews((old) => ({ ...old, [index]: view }))
    select(name ? { index, name, view } : undefined)
  }
  const completed = results.filter((r) => r.state === 'completed')
  return (
    <>
      <div className="vx-legend">
        {results.map((r) => (
          <span key={r.provider}>{r.label}</span>
        ))}
      </div>
      <div className="vx-bars">
        {(['brands', 'citations'] as const).map((field) => {
          const rows = ranking(results, field)
          const view = field === 'brands' ? 'answer' : 'sources'
          return (
            <Panel key={field} title={field === 'brands' ? t('visBrandsDetected') : c.domains}>
              <div className="feature-pad stack compact vx-series">
                {!rows.length && <span className="sub">{c.unknown}</span>}
                {rows.map(({ name, hits }) => (
                  <div key={name} className="vx-row">
                    <bdi title={name}>{name}</bdi>
                    <div>
                      {results.map((r, i) => {
                        if (r.state !== 'completed') return <span hidden key={r.provider} />
                        const label = [
                          r.label,
                          name,
                          t(
                            field === 'brands'
                              ? hits.has(i)
                                ? 'visYes'
                                : 'visNo'
                              : hits.has(i)
                                ? 'visCited'
                                : 'visNotCited',
                          ),
                        ].join(' · ')
                        return (
                          <Button
                            variant="ghost"
                            key={r.provider}
                            className="vx-segment"
                            data-hit={hits.has(i)}
                            title={label}
                            aria-label={label}
                            aria-pressed={
                              focus?.index === i && focus.name === name && focus.view === view
                            }
                            onClick={() => show(i, view, name)}
                          />
                        )
                      })}
                    </div>
                    <strong>
                      {hits.size}/{completed.length}
                    </strong>
                  </div>
                ))}
              </div>
            </Panel>
          )
        })}
      </div>
      <div className="vx-columns">
        {results.map((item, i) => {
          const view = views[i] ?? 'answer'
          const active = focus?.index === i ? focus.name : undefined
          const done = item.state === 'completed'
          const queries = ['openai', 'gemini', 'anthropic'].includes(item.provider)
          return (
            <Panel key={item.provider} title={modelTitle(item)}>
              <div className="feature-pad stack compact">
                {done && (
                  <>
                    <div className="vx-tabs">
                      {(['answer', 'sources', 'queries'] as const).map((key) => (
                        <Button
                          key={key}
                          variant="plain"
                          aria-pressed={view === key}
                          onClick={() => show(i, key)}
                        >
                          {key === 'answer' ? c.answer : key === 'sources' ? c.sources : c.queries}
                        </Button>
                      ))}
                    </div>
                    <div
                      className="vx-body stack compact"
                      tabIndex={0}
                      role="group"
                      aria-label={item.label}
                    >
                      {view === 'answer' ? (
                        <>
                          <p>
                            <bdi>
                              {(item.response ?? '')
                                .split(/(\*\*[^*]+\*\*)/gu)
                                .map((part, k) =>
                                  k % 2 ? (
                                    <strong key={k}>
                                      {part.slice(2, -2).toLowerCase() ===
                                      (active ?? exploration.brand).toLowerCase() ? (
                                        <mark>{part.slice(2, -2)}</mark>
                                      ) : (
                                        part.slice(2, -2)
                                      )}
                                    </strong>
                                  ) : (
                                    part
                                  ),
                                )}
                            </bdi>
                          </p>
                          {!queries && item.followUps.length > 0 && (
                            <>
                              <strong>{t('visFollow')}</strong>
                              {item.followUps.map((f) => (
                                <bdi key={f}>{f}</bdi>
                              ))}
                            </>
                          )}
                        </>
                      ) : view === 'queries' ? (
                        queries && item.followUps.length ? (
                          item.followUps.map((q) => <bdi key={q}>{q}</bdi>)
                        ) : (
                          <span className="sub">{c.missing}</span>
                        )
                      ) : !item.sources.length && !item.citations.length ? (
                        c.unknown
                      ) : null}
                      {view !== 'queries' &&
                        [
                          ...new Set([...item.citations, ...(view === 'sources' ? item.sources : [])]),
                        ].map((url) => (
                          <div key={url}>
                            {item.citations.includes(url) && (
                              <span className="sub">{t('visCited')} </span>
                            )}
                            <a href={url} target="_blank" rel="noreferrer">
                              {active === new URL(url).hostname ? <mark>{url}</mark> : url}
                            </a>
                          </div>
                        ))}
                    </div>
                  </>
                )}
                <div className="feature-row">
                  {done ? (
                    <>
                      <Badge tone={item.mentioned ? 'teal' : 'blue'}>
                        {t(item.mentioned ? 'visYes' : 'visNo')}
                      </Badge>
                      <Badge tone={item.cited ? 'teal' : 'amber'}>
                        {t(item.cited ? 'visCited' : 'visNotCited')}
                      </Badge>
                    </>
                  ) : (
                    <Badge tone="amber">
                      {exploration.state === 'running'
                        ? c.running
                        : item.state === 'unresolved'
                          ? t('visRunUnresolved')
                          : item.refusal
                            ? c[item.refusal]
                            : item.state === 'failed' || item.state === 'invalid'
                              ? c[item.state]
                              : t('visRunUnavailable')}
                    </Badge>
                  )}
                  <span className="sub">
                    {item.maximumCents === 0 && item.provider !== 'local'
                      ? item.actualUsd === null
                        ? t('odNoAmount')
                        : usd(item.actualUsd, locale)
                      : item.chargedCents !== null
                        ? euro(item.chargedCents, locale)
                        : t('visPendingAmount', { amount: euro(item.maximumCents, locale) })}
                  </span>
                </div>
              </div>
            </Panel>
          )
        })}
      </div>
    </>
  )
}
