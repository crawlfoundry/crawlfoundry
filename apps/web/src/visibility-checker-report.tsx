import type { Locale } from './messages.ts'
import { checkerCopy } from './visibility-checker-copy.ts'

export type Entry = {
  id: string
  question: string
  text: string
  model: string
  urls: string[] | undefined
  time: number
}

function citations(row: Entry, domain: string) {
  return row.urls?.filter((url) => {
    const host = new URL(url).hostname
    return host === domain || host.endsWith('.' + domain)
  })
}

function Bar({ hits, total }: { hits: number; total: number }) {
  return (
    <svg className="vc-bar" aria-hidden="true" viewBox="0 0 100 8" preserveAspectRatio="none">
      <rect width={(100 * hits) / total} height="8" rx="3" />
    </svg>
  )
}

export function CheckerReport({
  entries,
  domain,
  locale,
  peers = [],
}: {
  entries: Entry[]
  domain: string
  locale: Locale
  peers?: string[]
}) {
  const c = checkerCopy[locale]
  const fraction = (a: number, b: number) => [a, c.of, b].join(' ')
  const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 })
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' })
  const valid = entries.filter((row) => row.urls !== undefined)
  const total = valid.length
  const domains = [domain, ...peers]
  const hits = new Map(
    domains.map((host) => [host, new Set(valid.filter((row) => citations(row, host)?.length))]),
  )
  const count = (rows: Entry[], host = domain) => rows.filter((row) => hits.get(host)?.has(row)).length
  const n = count(valid)
  const models = Map.groupBy(valid, (row) => row.model)
  const questions = Map.groupBy(entries, (row) => row.question)
  const cited = new Set([...(hits.get(domain) ?? [])].map((row) => row.question)).size
  const eligible = new Set(valid.map((row) => row.question)).size
  const rate = total ? n / total : 0
  const score = (rows: Entry[], host: string) => {
    const h = count(rows, host)
    return (
      <span className="vc-score">
        <b>{fraction(h, rows.length)}</b>
        <Bar hits={h} total={rows.length} />
        <small>{percent.format(h / rows.length)}</small>
      </span>
    )
  }
  return (
    <article className="vc-report">
      {!total ? (
        <h3>{c.none}</h3>
      ) : peers.length ? (
        peers.map((peer) => (
          <section className="panel vc-pair" key={peer}>
            <h2>
              <bdi>{domain}</bdi>
              <small>{c.verdict}</small>
              <bdi>{peer}</bdi>
            </h2>
            <div>
              {score(valid, domain)}
              <b>{c.links}</b>
              {score(valid, peer)}
            </div>
            {Array.from(models, ([model, rows]) => (
              <div key={model}>
                {score(rows, domain)}
                <span>{model}</span>
                {score(rows, peer)}
              </div>
            ))}
          </section>
        ))
      ) : (
        <div className="vc-overview">
          <section className="panel vc-verdict">
            <div className="vc-hero">
              <div className="vc-ring">
                <svg aria-hidden="true" viewBox="0 0 108 108">
                  <circle
                    cx="54"
                    cy="54"
                    r="49"
                    pathLength="100"
                    strokeDasharray={rate * 100 + ' 100'}
                  />
                </svg>
                <div>
                  <strong>{percent.format(rate)}</strong>
                  <small>{fraction(n, total)}</small>
                </div>
              </div>
              <div>
                <small>{c.rate}</small>
                <h2>
                  {c.questions} · {fraction(cited, eligible)}
                </h2>
                <p>
                  {c.links} · {fraction(n, total)}
                </p>
              </div>
            </div>
            <footer>
              <b>{c.verdict}</b> · {n === 0 ? c.zero : n === total ? c.all : c.some}
            </footer>
          </section>
          <section className="panel vc-models">
            <h2>
              {c.models}
              <small>{c.links}</small>
            </h2>
            {Array.from(models, ([model, rows]) => (
              <div key={model}>
                <b>{model}</b>
                {score(rows, domain)}
              </div>
            ))}
          </section>
        </div>
      )}
      {entries.length > total && (
        <p>
          {c.missing} · {entries.length - total}
        </p>
      )}
      {entries.length > 0 && (
        <section className="panel vc-questions">
          <h2>
            {c.proof}
            <small>{c.open}</small>
          </h2>
          {Array.from(questions, ([id, rows]) => {
            const answered = rows.filter((row) => row.urls !== undefined)
            const linked = answered.filter((row) => hits.get(domain)?.has(row))
            return (
              <details key={id}>
                <summary>
                  <span>
                    <bdi>{rows[0]?.text}</bdi>
                  </span>
                  {answered.length ? (
                    <div>
                      {domains.map((host) => (
                        <span key={host}>
                          {peers.length > 0 && <small>{host} </small>}
                          <b>{fraction(count(answered, host), answered.length)}</b>
                        </span>
                      ))}
                      {!peers.length && (
                        <small>{linked.map((row) => row.model).join(' · ') || c.miss}</small>
                      )}
                    </div>
                  ) : (
                    <small>{c.unknown}</small>
                  )}
                </summary>
                {rows.map((row) => (
                  <div key={row.id} className="vc-row">
                    <div>
                      <b>{row.model}</b>
                      <small>{date.format(row.time)}</small>
                    </div>
                    <div>
                      {domains.map((host) => {
                        const links = citations(row, host)
                        return (
                          <div key={host}>
                            {peers.length > 0 && <bdi>{host} · </bdi>}
                            {links?.length
                              ? links.map((url) => (
                                  <a key={url} href={url} target="_blank" rel="noopener noreferrer">
                                    {url}
                                  </a>
                                ))
                              : links
                                ? c.miss
                                : c.unknown}
                          </div>
                        )
                      })}
                    </div>
                  </div>
                ))}
              </details>
            )
          })}
        </section>
      )}
    </article>
  )
}
