import { useState } from 'react'
import { Button, Dot, Icon, Segments, Table, Tap } from '@crawlfoundry/ui'
import type { ShownAnswer } from '@crawlfoundry/contracts/ai-tools'
import { answerSources, brandTable, citedSites } from '@crawlfoundry/contracts/ai-tools-report'
import { belongsTo } from '@crawlfoundry/contracts/documents'
import { useSessionPage } from './context.ts'
import type { Label } from './messages.ts'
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
  const { t, locale } = useSessionPage()
  const engineName = useEngineName()
  const title = (row: ShownAnswer, short = false) =>
    row.label === undefined ? engineName(row.engine, short) : row.label
  const [at, setAt] = useState(0)
  const [name, setName] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  if (!answers.length) return null
  const answer = answers[Math.min(at, answers.length - 1)]!
  const table = brandTable(answers, brand)
  const sites = answerSources(answers)
  const own = (site: string) => !!domain && belongsTo(site, domain)
  const cited = citedSites(answer)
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
      <div className="tl-row">
        <Card title={t('tpWho')} hint={t('tpWhoHint')}>
          <div className="tl-wide tl-table tp-table">
            <Table caption={t('tpWho')}>
              <thead>
                <tr>
                  <th scope="col">{t('tpBrand')}</th>
                  {answers.map((row, i) => (
                    <th key={row.engine} scope="col">
                      <Tap on={row === answer} title={title(row)} onClick={() => setAt(i)}>
                        {title(row, true)}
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
              value={answer.engine}
              change={(engine) => setAt(answers.findIndex((row) => row.engine === engine))}
              options={answers.map((row) => ({
                value: row.engine,
                label: title(row, true),
              }))}
            />
          }
        >
          <div
            key={answer.engine}
            className="tl-scroll fill low"
            tabIndex={0}
            role="region"
            aria-label={title(answer)}
          >
            {answer.answer ? (
              <AnswerText text={answer.answer} own={brand ? [brand] : []} mark={name ? [name] : []} />
            ) : (
              <p className="sub">
                {t(
                  answer.failed
                    ? (failures?.[answers.indexOf(answer)] ?? 'tlFailed')
                    : answer.engine === 'aiOverview'
                      ? 'tlNoOverview'
                      : 'tlNoAnswer',
                )}
              </p>
            )}
          </div>
          <div className="tl-foot">
            <h3>{t('tlSources', { count: cited.length })}</h3>
            <Sites names={cited.slice(0, 8)} own={cited.find(own) ?? null} />
            {answer.searches.length > 0 && (
              <>
                <h3>
                  {t(
                    answer.engine === 'aiMode' || answer.engine === 'aiOverview'
                      ? 'kvRelatedGoogle'
                      : 'tpSearched',
                  )}
                </h3>
                <p className="tp-searches">
                  {new Intl.ListFormat(locale, { type: 'unit' }).format(answer.searches.slice(0, 5))}
                </p>
              </>
            )}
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
                  title={answers
                    .filter((_, i) => site.used[i])
                    .map((row) => title(row))
                    .join(', ')}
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
