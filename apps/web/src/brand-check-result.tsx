import { useState } from 'react'
import { Bar, Button, Dot, Icon, ShareSplit, Table, Tap, TwoSides } from '@crawlfoundry/ui'
import type { BrandQuestion } from '@crawlfoundry/contracts/ai-tools'
import type { CheckResults } from '@crawlfoundry/contracts/domain-check-result'
import {
  brandReport,
  citedSites,
  type BrandCell,
  type BrandReport,
} from '@crawlfoundry/contracts/ai-tools-report'
import { belongsTo } from '@crawlfoundry/contracts/documents'
import { useSessionPage } from './context.ts'
import { AnswerText, Card, Emphasis, Sites, useEngineName } from './tools-parts.tsx'

type BrandAnswers = CheckResults['brand']
const questions = { known: 'tbKnown', facts: 'tbFacts', tone: 'tbTone', advice: 'tbAdvice' } as const
const verdicts = { yes: 'tbYes', confused: 'tbConfused', no: 'tbNo' } as const
const tones = {
  positive: 'tbPositive',
  mixed: 'tbMixed',
  neutral: 'tbNeutral',
  negative: 'tbNegative',
} as const

// One short verdict and one line that explains it.
function useWording(data: BrandAnswers) {
  const { t, locale } = useSessionPage()
  const list = (names: string[]) =>
    new Intl.ListFormat(locale, { type: 'unit', style: 'short' }).format(names)
  return ({ result, answer }: BrandCell): [string, string] => {
    if (!answer) return [t('tbUnasked'), data.engines && data.missingUncharged ? t('tbUnaskedHint') : '']
    if (result.kind === 'open')
      return answer.answer == null ? [t('tbNoAnswer'), ''] : [t('tbOpen'), t('tbOpenHint')]
    if (result.kind === 'known') return [t(verdicts[result.verdict]), result.note]
    if (result.kind === 'tone')
      return [
        t(tones[result.verdict]),
        result.quote ? `„${result.quote.replace(/^[„"“]|[“”"]$/gu, '')}“` : '',
      ]
    if (result.kind === 'facts')
      return [
        t('tbRight', { right: result.right, count: result.of }),
        result.wrong.length
          ? t('tbFalse', { facts: list(result.wrong.map((i) => data.facts[i]!.label)) })
          : t('tbAllRight'),
      ]
    const brands = list(result.before)
    return result.place
      ? [t('tlPlace', { place: result.place }), brands ? t('tbAfter', { brands }) : t('tbFirst')]
      : [t('tlMissing'), brands ? t('tbNames', { brands }) : t('tbNamesNone')]
  }
}

function Lead({ data, report }: { data: BrandAnswers; report: BrandReport }) {
  const { t, locale } = useSessionPage()
  const row = (question: BrandQuestion) =>
    report.matrix.find((entry) => entry.question === question)!.cells
  const judged = row('known').filter((cell) => cell.result.kind === 'known')
  const known = judged.filter((cell) => cell.rating === 'good').length
  const advice = row('advice').filter((cell) => cell.result.kind === 'advice')
  const advised = advice.filter((cell) => cell.rating !== 'bad').length
  if (!judged.length && !advice.length && !report.mistakes.length) return null
  const facts = new Intl.ListFormat(locale).format(report.mistakes.slice(0, 3).map((fact) => fact.label))
  return (
    <Card>
      <p className="tl-lead">
        {judged.length && judged.length === advice.length ? (
          <Emphasis
            text={t(report.prompted ? 'tbPrompted' : 'tbVerdict', {
              known,
              count: judged.length,
              brand: data.brand,
              advised,
            })}
          />
        ) : (
          <>
            {judged.length > 0 && (
              <Emphasis text={t('tbKnows', { known, count: judged.length, brand: data.brand })} />
            )}{' '}
            {advice.length > 0 && (
              <Emphasis
                text={t(report.prompted ? 'tbMentioned' : 'tbAdvised', {
                  advised,
                  count: advice.length,
                  brand: data.brand,
                })}
              />
            )}
          </>
        )}{' '}
        {facts && <Emphasis text={t('tbWrong', { facts })} />}
      </p>
    </Card>
  )
}

function ReportCard({
  data,
  report,
  at,
  go,
}: {
  data: BrandAnswers
  report: BrandReport
  at: readonly [number, number]
  go: (at: readonly [number, number]) => void
}) {
  const { t } = useSessionPage()
  const engineName = useEngineName()
  const wording = useWording(data)
  return (
    <Card title={t('tbCard')}>
      <div className="tl-wide tb-card">
        <Table caption={t('tbCard')}>
          <thead>
            <tr>
              <th scope="col">
                <span className="sr">{t('tlQuestion')}</span>
              </th>
              {report.engines.map((engine) => (
                <th key={engine} scope="col">
                  {engineName(engine)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {report.matrix.map(({ question, cells }, row) => (
              <tr key={question}>
                <th scope="row">{t(questions[question])}</th>
                {cells.map((cell, column) => {
                  const [verdict, note] = wording(cell)
                  const on = row === at[0] && column === at[1]
                  return (
                    <td key={cell.engine}>
                      <Tap className={'tl-' + cell.rating} on={on} onClick={() => go([row, column])}>
                        <strong>{verdict}</strong>
                        {note && <span>{note}</span>}
                      </Tap>
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </Table>
      </div>
    </Card>
  )
}

function Proof({
  data,
  report,
  at,
}: {
  data: BrandAnswers
  report: BrandReport
  at: readonly [number, number]
}) {
  const { t } = useSessionPage()
  const engineName = useEngineName()
  const wording = useWording(data)
  const { prompt, question, cells } = report.matrix[at[0]]!
  const cell = cells[at[1]]!
  const [verdict, note] = wording(cell)
  const answer = cell.answer
  const sites = answer ? citedSites(answer) : []
  const own = sites.find((site) => data.domain && belongsTo(site, data.domain)) ?? null
  const wrong = cell.result.kind === 'facts' ? cell.result.wrong : []
  const checked = data.judgement?.facts.filter(
    (row) => question === 'facts' && row.engine === cell.engine && row.verdict !== 'missing',
  )
  return (
    <Card title={engineName(cell.engine)} className="tb-proof">
      <p className="tb-prompt">
        <Icon name="search" />
        {prompt}
      </p>
      <div className="tb-verdict">
        <strong className={'tl-' + cell.rating}>{verdict}</strong>
        {note && <span>{note}</span>}
      </div>
      <div className="tl-scroll fill" tabIndex={0} role="region" aria-label={t('tlAnswer')}>
        {answer?.answer ? (
          <AnswerText text={answer.answer} own={[data.brand]} />
        ) : answer ? (
          <p className="sub">{t(cell.engine === 'aiOverview' ? 'tlNoOverview' : 'tlNoAnswer')}</p>
        ) : null}
      </div>
      {cell.result.kind === 'facts' && !!checked?.length && (
        <ul className="tb-facts">
          {data.facts.map((fact, i) =>
            checked.some((row) => row.fact === i) ? (
              <li key={i}>
                <span>{fact.label}</span>
                <strong className={wrong.includes(i) ? 'tl-bad' : 'tl-good'}>
                  {t(wrong.includes(i) ? 'tbIncorrect' : 'tbCorrect')}
                </strong>
              </li>
            ) : null,
          )}
        </ul>
      )}
      <div className="tl-foot">
        <h3>{t(sites.length ? 'tbBased' : 'tlSources', { count: 0 })}</h3>
        {sites.length > 0 && <Sites names={sites.slice(0, 8)} own={own} />}
      </div>
    </Card>
  )
}

function Themes({ data, report }: { data: BrandAnswers; report: BrandReport }) {
  const { t } = useSessionPage()
  const engineName = useEngineName()
  // The strongest criticism is what a reader can act on first.
  const [name, setName] = useState(
    () => [...report.themes].sort((a, b) => b.criticism.length - a.criticism.length)[0]!.name,
  )
  const theme = report.themes.find((row) => row.name === name) ?? report.themes[0]!
  const voices = [...theme.criticism, ...theme.praise]
  return (
    <div className="tl-row left">
      <Card title={t('tbThemes')} hint={t('tbThemesHint')}>
        <TwoSides
          left={t('tbCriticism')}
          right={t('tbPraise')}
          rows={report.themes.slice(0, 8).map((row) => ({
            name: row.name,
            left: row.criticism.length,
            right: row.praise.length,
          }))}
          value={theme.name}
          change={setName}
        />
      </Card>
      <Card title={theme.name} className="tb-quotes">
        <ul>
          {voices.slice(0, 3).map((voice, i) => (
            <li key={i}>
              <blockquote>„{voice.quote.replace(/^[„"“]|[“”"]$/gu, '')}“</blockquote>
              <span className="sub">
                {engineName(voice.engine)},{' '}
                <span className={voice.praise ? 'tl-good' : 'tl-bad'}>
                  {t(voice.praise ? 'tbPraise' : 'tbCriticism')}
                </span>
              </span>
            </li>
          ))}
        </ul>
        {theme.sources.length > 0 && (
          <div className="tl-foot">
            <h3>{t('tbOrigin')}</h3>
            <ul className="tl-rank">
              {theme.sources.slice(0, 4).map((site) => (
                <li key={site.domain}>
                  <Dot name={site.domain} own={!!data.domain && belongsTo(site.domain, data.domain)} />
                  <bdi>{site.domain}</bdi>
                  <Bar value={site.count} max={theme.sources[0]!.count} />
                  <strong>{site.count}</strong>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Card>
    </div>
  )
}

const moods = [
  ['positive', 'tbPositive', 'good'],
  ['neutral', 'tbNeutral', 'neutral'],
  ['negative', 'tbNegative', 'bad'],
] as const
function Mood({ mood }: { mood: NonNullable<BrandReport['mood']> }) {
  const { t, locale } = useSessionPage()
  const sum = mood.positive + mood.neutral + mood.negative
  const share = (value: number) =>
    (value / sum).toLocaleString(locale, { style: 'percent', maximumFractionDigits: 0 })
  return (
    <Card
      title={t('tbMood')}
      hint={t('tbMoodHint')}
      tools={<span className="sub">{t('tbMentions', { count: mood.total })}</span>}
    >
      {sum ? (
        <>
          <ShareSplit
            parts={moods.map(([key, label, tone]) => ({
              tone,
              label: t(label),
              value: mood[key],
              share: share(mood[key]),
            }))}
          />
          <ul className="tl-rank">
            {mood.sites.slice(0, 5).map((site) => (
              <li key={site.domain}>
                <Dot name={site.domain} />
                <bdi>{site.domain}</bdi>
                <Bar value={site.count} max={mood.sites[0]!.count} tone="rival" />
                <strong>{site.count.toLocaleString(locale)}</strong>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="sub">{t('tbMoodNone')}</p>
      )}
    </Card>
  )
}

function Mistakes({
  data,
  report,
  task,
}: {
  data: BrandAnswers
  report: BrandReport
  task: (() => void) | undefined
}) {
  const { t, locale } = useSessionPage()
  const checked = report.matrix.some(({ cells }) => cells.some((cell) => cell.result.kind === 'facts'))
  const engineName = useEngineName()
  const list = (values: string[]) => new Intl.ListFormat(locale).format([...new Set(values)])
  return (
    <Card
      title={t('tbMistakes')}
      hint={t('tbMistakesHint')}
      tools={
        task &&
        report.mistakes.length > 0 && (
          <Button icon="jobs" onClick={task}>
            {t('tbTask')}
          </Button>
        )
      }
    >
      {report.mistakes.length ? (
        <div className="tl-wide tl-table wrap">
          <Table caption={t('tbMistakes')}>
            <thead>
              <tr>
                <th>{t('tbFact')}</th>
                <th>{t('tbTruth')}</th>
                <th>{t('tbSaid')}</th>
                <th>{t('tbWho')}</th>
              </tr>
            </thead>
            <tbody>
              {report.mistakes.map((fact) => (
                <tr key={fact.label}>
                  <td>{fact.label}</td>
                  <td>
                    <strong className="tl-good">{fact.value}</strong>
                  </td>
                  <td>
                    <strong className="tl-bad">{list(fact.said.map((row) => row.text))}</strong>
                  </td>
                  <td>{list(fact.said.map((row) => engineName(row.engine)))}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      ) : (
        <p className="sub">
          {t(!data.facts.length ? 'tbFactsNone' : checked ? 'tbMistakesNone' : 'tbFactsOpen')}
        </p>
      )}
    </Card>
  )
}

export function BrandCheckResult({ data, task }: { data: BrandAnswers; task?: () => void }) {
  const report = brandReport(data)
  // Start with the first answer that needs a look.
  const [at, setAt] = useState<readonly [number, number]>(() => {
    for (const rating of ['bad', 'medium'] as const)
      for (const [row, { cells }] of report.matrix.entries()) {
        const column = cells.findIndex((cell) => cell.rating === rating)
        if (column >= 0) return [row, column]
      }
    return [0, 0]
  })
  // The mood of the web is bought on its own and may be all there is.
  if (!report.engines.length)
    return (
      report.mood && (
        <div className="tl-stack">
          <Mood mood={report.mood} />
        </div>
      )
    )
  return (
    <div className="tl-stack">
      <Lead data={data} report={report} />
      <div className="tl-row wide-left">
        <ReportCard data={data} report={report} at={at} go={setAt} />
        <Proof data={data} report={report} at={at} />
      </div>
      {report.themes.length > 0 && <Themes data={data} report={report} />}
      <div className={'tl-row' + (report.mood ? '' : ' one')}>
        {report.mood && <Mood mood={report.mood} />}
        <Mistakes data={data} report={report} task={task} />
      </div>
    </div>
  )
}
