import { useState, type ReactNode } from 'react'
import {
  Button,
  Dialog,
  Loading,
  Notice,
  Segments,
  SourcedValue,
  Table,
  UrlLink,
} from '@crawlfoundry/ui'
import type { DocumentId } from '@crawlfoundry/contracts/documents'
import { answerLinks, unknownPage } from '@crawlfoundry/contracts/visibility'
import type { MeasuredQuestion, MeasuredQuestions } from '@crawlfoundry/contracts/visibility-measured'
import type { AnswerDetail } from '@crawlfoundry/contracts/visibility-export'
import { useComparisonEntry } from './content-comparison-entry.ts'
import { displayDate, usePage } from './context.ts'
import { RemoveDocument, useDocument } from './documents.tsx'
import { LoadProblem } from './evidence.tsx'
import { ResultPanel, useCommand, useSiteQuery } from './feature-state.tsx'
import { BuyButton, measureOrder, useBuy, useRetry } from './visibility-buy.tsx'
import { EditQuestion } from './visibility-editor.tsx'
import { useAnswer, useQuestions, type Area } from './visibility-measured.ts'
import { CellValue, gaps, Rated, relatedQuestions, speakerName, toneOf } from './visibility-parts.tsx'
import { DeleteQuestions, useChangeQuestions } from './visibility-question-change.tsx'
import { Detail } from './visibility-split.tsx'
import { AnswerLink } from './provider-link.tsx'

type Props = {
  id: DocumentId
  area: Area
  // The neighbours in the list beside it.
  before: DocumentId | undefined
  after: DocumentId | undefined
  open: (id: DocumentId | undefined) => void
  say: (text: string) => void
}

// One question beside the list: what every assistant answers, the text behind it and its course.
export function QuestionDetail(props: Props) {
  const { t } = usePage()
  const { id, open } = props
  const query = useQuestions({ prompts: [id], track: true, size: 10 }, 'question-' + id)
  const row = query.data?.rows[0]
  const close = () => open(undefined)
  if (query.data && row) return <Shown {...props} data={query.data} row={row} close={close} />
  return (
    <Detail title={t('kvQuestion')} close={close}>
      {query.isError ? (
        <LoadProblem query={query} />
      ) : query.data ? (
        <Notice title={t('notAvailable')} />
      ) : (
        <Loading label={t('loading')} />
      )}
    </Detail>
  )
}

function Shown({
  id,
  area,
  before,
  after,
  open,
  say,
  data,
  row,
  close,
}: Props & { data: MeasuredQuestions; row: MeasuredQuestion; close: () => void }) {
  const { t, locale, site, href, openSite } = usePage()
  const names = new Intl.ListFormat(locale)
  const compareQuestion = useComparisonEntry()
  const { page, providers } = area
  const watched = page.questions.some((question) => question.prompt === id)
  const [dialog, show] = useState<'edit' | 'delete'>()
  const [wanted, choose] = useState<string>()
  const { change, pending, problem } = useChangeQuestions(say)
  const underway = row.cells.some(({ state }) => state === 'waiting' || state === 'asking')
  const buying = useBuy(
    page,
    [measureOrder(page, providers, [row])],
    () => undefined,
    watched && !underway,
  )
  const place = [
    row.brand,
    new Intl.DisplayNames(locale, { type: 'region' }).of(row.market),
    row.topic,
  ].filter(Boolean)
  const answered = row.cells.filter((cell) => cell.answer)
  const cell = row.cells.find((one) => one.assistant === wanted) ?? answered[0] ?? row.cells[0]
  const speaker = data.assistants.find((one) => one.id === cell?.assistant)
  return (
    <Detail
      title={<bdi>{row.question}</bdi>}
      sub={place.join(' · ')}
      close={close}
      tools={
        <>
          <Step icon="left" label={t('kvPrevious')} to={before} open={open} />
          <Step icon="right" label={t('kvNext')} to={after} open={open} />
          {site.canStart && (
            <>
              {compareQuestion && (
                <Button
                  variant="ghost"
                  icon="compare"
                  className="icon-only"
                  aria-label={t('cvOpen')}
                  title={t('cvOpen')}
                  onClick={() => compareQuestion({ phrase: row.question })}
                />
              )}
              <Button
                variant="ghost"
                icon="edit"
                className="icon-only"
                aria-label={t('kvEdit')}
                title={t(answered.length ? 'kvEditFixed' : 'kvEdit')}
                disabled={answered.length > 0}
                onClick={() => show('edit')}
              />
              <Button
                variant="ghost"
                icon={pending ? 'loading' : watched ? 'pause' : 'play'}
                className="icon-only"
                aria-label={t(watched ? 'kvPause' : 'kvResume')}
                title={t(watched ? 'kvPauseNote' : 'kvResume')}
                disabled={pending}
                onClick={() =>
                  change({ action: 'track', prompts: [id], tracked: !watched }, (count) =>
                    t(watched ? 'kvPausedNow' : 'kvResumed', { count }),
                  )
                }
              />
            </>
          )}
          {page.canManage && (
            <Button
              variant="ghost"
              icon="trash"
              className="icon-only"
              aria-label={t('kvDelete')}
              title={t('kvDelete')}
              onClick={() => show('delete')}
            />
          )}
        </>
      }
    >
      {problem}
      <section className="kv-part" aria-label={t('kvAssistants')}>
        {row.cells.length ? (
          <ul className="kv-voices">
            {row.cells.map((one) => {
              const assistant = data.assistants.find(({ id: key }) => key === one.assistant)
              if (!assistant) return null
              const active = one.assistant === cell?.assistant
              return (
                <li key={one.assistant} className={active ? 'active' : undefined}>
                  <Button variant="link" aria-pressed={active} onClick={() => choose(one.assistant)}>
                    {speakerName(assistant)}
                  </Button>
                  <Dots track={data.track} assistant={one.assistant} />
                  <CellValue cell={one} name={speakerName(assistant)} words />
                </li>
              )
            })}
          </ul>
        ) : (
          <p className="sub">{t(watched ? 'kvNotMeasured' : 'kvIsPaused')}</p>
        )}
        {watched && page.canBuy && !underway && (
          <div className="kv-part-foot">
            <Missing area={area} id={id} />
            <BuyButton buying={buying} label={t('kvMeasure')} variant="plain" />
          </div>
        )}
        {buying.trouble}
        {row.cells.some((one) => one.state === 'unresolved') && <Unclear id={id} />}
      </section>
      {cell && speaker && (
        <section className="kv-part" aria-label={t('kvAnswer')}>
          {cell.answer ? (
            <Reader key={cell.answer.id} id={cell.answer.id} name={speakerName(speaker)} />
          ) : (
            <p className="sub">
              {cell.state === 'failed'
                ? t(gaps[cell.reason ?? 'unavailable'])
                : t(cell.state === 'unresolved' ? 'kvUnresolved' : 'kvWaiting')}{' '}
              {cell.state === 'failed' && (
                <AnswerLink providers={[speaker.provider]} reason={cell.reason} />
              )}
            </p>
          )}
        </section>
      )}
      <History data={data} />
      {row.keyword && (
        <section className="kv-part kf-counterpart" aria-label={t('kfKeyword')}>
          <span>
            {row.keyword.lists.length > 0
              ? t('kfInLists', {
                  count: row.keyword.lists.length,
                  lists: names.format(row.keyword.lists),
                })
              : t('kfIsSaved')}
          </span>
          <Button
            variant="link"
            icon="right"
            href={href('/keyword', { site: site.workspaceId, term: row.keyword.id })}
            onClick={() => openSite(site, '/keyword', { term: row.keyword?.id })}
          >
            {t('kfToKeyword')}
          </Button>
        </section>
      )}
      {dialog === 'delete' && (
        <DeleteQuestions ids={[id]} close={() => show(undefined)} done={close} say={say} />
      )}
      {dialog === 'edit' && <Edit id={id} close={() => show(undefined)} />}
    </Detail>
  )
}

function Step({
  icon,
  label,
  to,
  open,
}: {
  icon: 'left' | 'right'
  label: string
  to: DocumentId | undefined
  open: Props['open']
}) {
  return (
    <Button
      variant="ghost"
      icon={icon}
      className="icon-only"
      aria-label={label}
      title={label}
      disabled={!to}
      onClick={() => open(to)}
    />
  )
}

function Edit({ id, close }: { id: DocumentId; close: () => void }) {
  const { t } = usePage()
  const query = useDocument('prompt', id)
  const body = query.data?.body
  if (query.data && body?.kind === 'prompt')
    return <EditQuestion question={{ ...query.data, kind: 'prompt', body }} close={close} />
  return (
    <Dialog title={t('kvEdit')} closeLabel={t('close')} close={close} settled>
      {query.isError ? <LoadProblem query={query} /> : <Loading label={t('loading')} />}
    </Dialog>
  )
}

function Missing({ area, id }: { area: Area; id: DocumentId }) {
  const { t } = usePage()
  const retry = useRetry(area, { prompt: id })
  if (!retry.count) return <span />
  return (
    <>
      <span className="sub">{t('kvMissing', { count: retry.count })}</span>
      {retry.button}
      {retry.trouble}
    </>
  )
}

// A request whose answer never came back. Looking it up costs nothing and is never a second order.
function Unclear({ id }: { id: DocumentId }) {
  const { t, client } = usePage()
  const command = useCommand('visibility-reconcile')
  const query = useSiteQuery(['visibility-runs', id], (signal) =>
    client.visibilityRuns({ action: 'status', prompt: id }, signal),
  )
  const open = query.data?.runs.filter((run) => run.reconcilable) ?? []
  if (!open.length) return null
  return (
    <>
      <div className="kv-part-foot">
        <span className="sub">{t('kvUnclear', { count: open.length })}</span>
        <Button
          icon={command.pending ? 'loading' : 'search'}
          disabled={command.pending}
          onClick={() =>
            command.run(
              async () => {
                for (const run of open)
                  await client.visibilityRuns({ action: 'reconcile', prompt: id, runId: run.id })
              },
              () => undefined,
            )
          }
        >
          {t('kvLookUp')}
        </Button>
      </div>
      {command.problem}
    </>
  )
}

// The last measurements of one assistant, oldest first.
function Dots({ track, assistant }: { track: MeasuredQuestions['track']; assistant: string }) {
  const { t, locale } = usePage()
  const found = (track ?? []).slice(-8).map(({ id, at, answers }) => ({
    ...{ id, at },
    answer: answers.find((row) => row.assistant === assistant),
  }))
  if (found.length < 2) return <span />
  return (
    <SourcedValue
      tip={{
        title: t('kvLastMeasurements'),
        rows: found
          .filter((row) => row.answer)
          .toReversed()
          .map(({ at, answer }) => ({
            name: displayDate(at, locale),
            value: !answer?.mentioned
              ? t('kvNotNamed')
              : answer.rank === null
                ? t('kvNamedPlain')
                : t('kvPlace', { rank: answer.rank }),
          })),
      }}
    >
      <span className="kv-dots" aria-hidden="true">
        {found.map(({ id, answer }) => (
          <i key={id} className={answer ? (answer.mentioned ? 'kv-good' : 'kv-bad') : undefined} />
        ))}
      </span>
    </SourcedValue>
  )
}

function Reader({ id, name }: { id: DocumentId; name: string }) {
  const query = useAnswer(id)
  return <ResultPanel query={query}>{(detail) => <Read detail={detail} name={name} />}</ResultPanel>
}

function Read({ detail, name }: { detail: AnswerDetail; name: string }) {
  const { t, locale } = usePage()
  const [view, look] = useState<'text' | 'links' | 'words'>('text')
  const answer = detail.record.body
  const { citationUrls, sourceUrls } = answerLinks(answer)
  const google = relatedQuestions(detail.provider)
  const words = [...new Set(answer.followUps)]
  const { marks } = detail
  return (
    <>
      <div className="kv-reader-head">
        <Segments
          label={t('kvAnswer')}
          value={view}
          options={[
            { value: 'text', label: t('kvAnswer') },
            {
              value: 'links',
              label: t('kvTabSources') + ' ' + (citationUrls.length + sourceUrls.length),
            },
            { value: 'words', label: t(google ? 'kvRelatedGoogle' : 'kvSearches') + ' ' + words.length },
          ]}
          change={look}
        />
        {view === 'text' && marks.length > 0 && (
          <span className="kv-legend sub">
            {marks.some((mark) => mark.own) && <span className="own">{t('kvYou')}</span>}
            {marks.some((mark) => !mark.own) && <span className="rival">{t('kvRivals')}</span>}
          </span>
        )}
      </div>
      {view === 'text' && (
        <blockquote className="kv-text" lang="">
          <Marked text={answer.response} marks={marks} />
        </blockquote>
      )}
      {view === 'links' &&
        (citationUrls.length + sourceUrls.length ? (
          <div className="kv-links">
            <Links title={t('kvLinkedPages')} urls={citationUrls} />
            <Links title={t('kvReadPages')} urls={sourceUrls} />
          </div>
        ) : (
          <p className="sub">{t('kvNoSources')}</p>
        ))}
      {view === 'words' &&
        (words.length ? (
          <ul
            className="kv-words plain"
            aria-label={google ? t('kvRelatedGoogle') : t('kvSearchedBy', { name })}
          >
            {words.map((word) => (
              <li key={word}>
                <bdi>{word}</bdi>
              </li>
            ))}
          </ul>
        ) : (
          <p className="sub">{t(google ? 'kvNoRelated' : 'kvNoSearches')}</p>
        ))}
      <div className="sub kv-stamp">
        <span title={t(detail.localRun ? 'visLocalSources' : 'visLogic')}>
          {displayDate(answer.observedAt, locale)} · <bdi>{answer.model}</bdi>
          {!detail.localRun && ' · ' + t('visManual')}
        </span>
        <RemoveDocument record={detail.record} done={() => undefined} />
      </div>
    </>
  )
}

function Links({ title, urls }: { title: string; urls: string[] }) {
  const { t } = usePage()
  if (!urls.length) return null
  return (
    <div>
      <h3>
        {title} <span className="sub">{urls.length}</span>
      </h3>
      <ul>
        {urls.map((url) => (
          <li key={url}>
            {unknownPage(url) ? (
              <bdi>
                {new URL(url).hostname} · {t('tcUnknownPage')}
              </bdi>
            ) : (
              <UrlLink url={url} host />
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}

function Marked({ text, marks }: { text: string; marks: AnswerDetail['marks'] }) {
  const parts: ReactNode[] = []
  let from = 0
  for (const { start, end, own } of marks) {
    parts.push(
      text.slice(from, start),
      <mark key={start} className={own ? 'own' : 'rival'}>
        {text.slice(start, end)}
      </mark>,
    )
    from = end
  }
  return [...parts, text.slice(from)]
}

function History({ data: { track, assistants } }: { data: MeasuredQuestions }) {
  const { t, locale } = usePage()
  const rows = (track ?? []).filter((point) => point.answers.length).toReversed()
  if (rows.length < 2) return null
  const shown = assistants.filter((one) =>
    rows.some((point) => point.answers.some((answer) => answer.assistant === one.id)),
  )
  return (
    <section className="kv-part kv-history" aria-label={t('kvHistory')}>
      <h3>{t('kvHistory')}</h3>
      <Table caption={t('kvHistory')}>
        <thead>
          <tr>
            <th scope="col">{t('kvMeasurement')}</th>
            <th scope="col" className="number">
              {t('kvNamed')}
            </th>
            <th scope="col">{t('kvNamedBy')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, 10).map((point) => {
            const named = point.answers.filter((answer) => answer.mentioned)
            return (
              <tr key={point.id}>
                <th scope="row">{displayDate(point.at, locale)}</th>
                <td className="number">
                  <Rated tone={toneOf((100 * named.length) / point.answers.length)}>
                    {t('kvOf', { part: named.length, whole: point.answers.length })}
                  </Rated>
                </td>
                <td>
                  {named
                    .flatMap((answer) => {
                      const one = shown.find((row) => row.id === answer.assistant)
                      return one ? [speakerName(one)] : []
                    })
                    .join(', ') || '–'}
                </td>
              </tr>
            )
          })}
        </tbody>
      </Table>
    </section>
  )
}
