import { useEffect, useRef, useState } from 'react'
import { Button, Dot, Icon, Segments, ShortName, Table, Tap } from '@crawlfoundry/ui'
import type { ShownAnswer } from '@crawlfoundry/contracts/ai-tools'
import { answerSources, brandTable, citedSites } from '@crawlfoundry/contracts/ai-tools-report'
import { belongsTo } from '@crawlfoundry/contracts/documents'
import { useSessionPage } from './context.ts'
import type { Label } from './messages.ts'
import { shortNames } from './model-names.ts'
import { AnswerText, Card, Emphasis, Sites, useEngineName } from './tools-parts.tsx'

function Place({ place }: { place: number }) {
  const { t } = useSessionPage()
  return (
    <span className={'tp-place ' + (place ? 'p' + Math.min(place, 4) : 'none')}>
      {place || <span className="sr">{t('tpNotNamed')}</span>}
    </span>
  )
}

export function PromptResult({
  answers,
  failures,
  brand,
  domain,
  track,
}: {
  answers: ShownAnswer[]
  // Why an answer is missing, in the order of the answers. Without one the general text applies.
  failures?: (Label | undefined)[]
  // The brand and website the visitor asked about. Both are optional.
  brand: string | null
  domain: string | null
  // Only passed for a website of the organization. 'done' means already tracked.
  track?: (() => void) | 'done'
}) {
  const { t } = useSessionPage()
  const engineName = useEngineName()
  const names = answers.map((row) => row.label ?? engineName(row.engine))
  // Assistants are called by their usual short name, only names of models are cut.
  const calls = answers.map((row) => row.label ?? engineName(row.engine, true))
  const short = shortNames(calls)
  const [at, setAt] = useState(0)
  const [name, setName] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  // Chosen in the table, an answer also comes into view in the switch, which scrolls sideways.
  const both = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const chosen = both.current?.querySelector<HTMLElement>('.segment [aria-pressed="true"]')
    const bar = chosen?.parentElement
    if (chosen && bar) bar.scrollLeft = chosen.offsetLeft - (bar.clientWidth - chosen.offsetWidth) / 2
  }, [at])
  if (!answers.length) return null
  const shown = Math.min(at, answers.length - 1)
  const table = brandTable(answers, brand)
  const sites = answerSources(answers)
  const own = (site: string) => !!domain && belongsTo(site, domain)
  const rows = open ? table.others : table.others.slice(0, 11)
  const lead = table.lead && !table.lead.row.own ? table.lead : null
  // Without another recognized brand nobody can be named first.
  const alone = table.others.length ? null : table.lead
  return (
    <div className="tl-stack">
      <Card className="tp-lead">
        <p className="tl-lead">
          <Emphasis
            text={
              alone
                ? t('tpNamed', {
                    brand: alone.row.name,
                    named: alone.row.named,
                    count: table.answered,
                  })
                : table.lead
                  ? t('tpLead', {
                      brand: table.lead.row.name,
                      first: table.lead.first,
                      count: table.answered,
                    })
                  : t(table.answered ? 'tpNobody' : 'tpUnanswered')
            }
          />{' '}
          {table.answered > 0 && table.own && (lead || !table.lead) && (
            <Emphasis
              text={
                table.own.named
                  ? t('tpOwn', { brand: table.own.name, named: table.own.named, count: table.answered })
                  : t('tpOwnNone', { brand: table.own.name })
              }
            />
          )}
        </p>
        {track === 'done' ? (
          <span className="tp-tracked tl-good">
            <Icon name="done" />
            {t('tpTracked')}
          </span>
        ) : (
          track && (
            <Button variant="primary" icon="target" onClick={track}>
              {t('tpTrack')}
            </Button>
          )
        )}
      </Card>
      <div className="tl-row" ref={both}>
        <Card title={t('tpWho')} hint={t('tpWhoHint')}>
          <div
            className={
              'tl-wide tl-table tp-table' + (short.some((name) => name.length > 12) ? ' long' : '')
            }
          >
            <Table caption={t('tpWho')}>
              <thead>
                <tr>
                  <th scope="col">{t('tpBrand')}</th>
                  {names.map((_, i) => (
                    <th key={i} scope="col">
                      <Tap on={i === shown} title={names[i]} onClick={() => setAt(i)}>
                        <ShortName name={calls[i]!} short={short[i]} />
                      </Tap>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {table.own && (
                  <tr className="own">
                    <td>
                      <Dot name={table.own.name} own />
                      <bdi>{table.own.name}</bdi>
                    </td>
                    {table.own.places.map((place, i) => (
                      <td key={i}>
                        <Place place={place} />
                      </td>
                    ))}
                  </tr>
                )}
                {rows.map((row) => (
                  <tr
                    key={row.name}
                    className={row.name === name ? 'on' : ''}
                    onClick={() => setName(row.name === name ? null : row.name)}
                  >
                    <td>
                      <Dot name={row.name} />
                      <Tap className="tl-link" on={row.name === name}>
                        <bdi>{row.name}</bdi>
                      </Tap>
                    </td>
                    {row.places.map((place, i) => (
                      <td key={i}>
                        <Place place={place} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
          {rows.length < table.others.length && (
            <Button variant="link" onClick={() => setOpen(true)}>
              {t('tlMore', { count: table.others.length - rows.length })}
            </Button>
          )}
        </Card>
        <Card
          title={t('tlAnswer')}
          tools={
            <Segments
              label={t('tlEngine')}
              value={String(shown)}
              change={(index) => setAt(Number(index))}
              options={calls.map((label, i) => ({ value: String(i), label, short: short[i] }))}
            />
          }
        >
          {/* All answers share one place, so choosing another one moves nothing below. */}
          <div className={'tp-answers' + (rows.length > 9 ? ' high' : rows.length > 6 ? ' mid' : '')}>
            {answers.map((row, i) => (
              <div key={i} className={'tp-answer' + (i === shown ? ' on' : '')}>
                <Answer
                  row={row}
                  name={names[i]!}
                  failure={failures?.[i]}
                  brand={brand}
                  mark={name}
                  own={own}
                />
              </div>
            ))}
          </div>
        </Card>
      </div>
      {sites.length > 0 && (
        <Card title={t('tpWhere')} hint={t('tpWhereHint')}>
          <ul className="tp-sites">
            {sites.slice(0, 12).map((site) => (
              <li key={site.domain} className={own(site.domain) ? 'own' : ''}>
                <Dot name={site.domain} own={own(site.domain)} />
                <bdi>{site.domain}</bdi>
                <span
                  className="tp-dots"
                  role="img"
                  aria-label={t('tpUsed', { used: site.count, count: answers.length })}
                  title={names.filter((_, i) => site.used[i]).join(', ')}
                >
                  {site.used.map((used, i) => (
                    <i key={i} className={used ? 'yes' : ''} />
                  ))}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  )
}

function Answer({
  row,
  name,
  failure,
  brand,
  mark,
  own,
}: {
  row: ShownAnswer
  name: string
  failure: Label | undefined
  brand: string | null
  // The brand chosen in the table.
  mark: string | null
  own: (site: string) => boolean
}) {
  const { t, locale } = useSessionPage()
  const cited = citedSites(row)
  return (
    <>
      <div className="tl-scroll" tabIndex={0} role="region" aria-label={name}>
        {row.answer ? (
          <AnswerText text={row.answer} own={brand ? [brand] : []} mark={mark ? [mark] : []} />
        ) : (
          <p className="sub">
            {t(
              row.failed
                ? (failure ?? 'tlFailed')
                : row.engine === 'aiOverview'
                  ? 'tlNoOverview'
                  : 'tlNoAnswer',
            )}
          </p>
        )}
      </div>
      <div className="tl-foot">
        <h3>{t('tlSources', { count: cited.length })}</h3>
        <Sites names={cited.slice(0, 8)} own={cited.find(own) ?? null} />
        {row.searches.length > 0 && (
          <>
            <h3>
              {t(
                row.engine === 'aiMode' || row.engine === 'aiOverview'
                  ? 'kvRelatedGoogle'
                  : 'tpSearched',
              )}
            </h3>
            <p className="tp-searches">
              {new Intl.ListFormat(locale, { type: 'unit' }).format(row.searches.slice(0, 5))}
            </p>
          </>
        )}
      </div>
    </>
  )
}
