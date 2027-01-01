import { useRef, useState } from 'react'
import { Button, Dialog, Icon, Pager, Panel, Stars, Steady, TextArea } from '@crawlfoundry/ui'
import {
  longestAnswer,
  type BusinessReviewRow,
  type ReviewShow,
} from '@crawlfoundry/contracts/evaluations'
import { collectPages } from './collect-pages.ts'
import { atGoogle, starsText, textPages, type Chosen } from './business-profiles-data.ts'
import { usePage, type Search } from './context.ts'
import { dayText, useEvaluations } from './evaluations-api.ts'
import { LoadProblem } from './evidence.tsx'
import { ExportDialog } from './export-dialog.tsx'
import { reviewArea } from './export-reviews.ts'
import { useSiteQuery } from './feature-state.tsx'
import { pagerText } from './keyword-discovery-table.tsx'
import type { Label } from './messages.ts'
import { Paged } from './paged.tsx'
import { Suggestion, type Draft } from './review-suggestion.tsx'
import { useNarrow } from './window-frame.tsx'

const perPage = 10
const filters = { open: 'lpOpen', low: 'lpLow', all: 'lpAll' } as const satisfies Record<
  ReviewShow,
  Label
>

export function Reviews({
  chosen,
  change,
  load,
}: {
  chosen: Chosen
  change: (patch: Partial<Search>) => void
  load: (() => void) | undefined
}) {
  const { t, locale, search } = usePage()
  const api = useEvaluations()
  const counts = chosen.reviews
  const word = search.lpText
  const show: ReviewShow = search.lpShow ?? 'open'
  const page = Math.max(1, search.page ?? 1)
  const pageSize = search.kwSize ?? perPage
  const filter = { businessId: chosen.id, show, ...(word && { text: word }) }
  const query = useSiteQuery(
    ['business-reviews', { part: chosen.id, ...filter, page, pageSize }],
    (signal) => api.reviews({ ...filter, page, pageSize }, signal),
    !!counts,
  )
  const [open, setOpen] = useState<BusinessReviewRow>()
  // Kept while the page is open, so closing the window loses nothing.
  const [drafts, setDrafts] = useState<ReadonlyMap<string, Draft>>(new Map())
  const draftOf = ({ id, answer }: BusinessReviewRow, all = drafts): Draft =>
    all.get(id) ?? { text: answer ?? '', before: [] }
  const [exporting, setExporting] = useState(false)
  const n = (value: number) => value.toLocaleString(locale)
  const { data } = query
  if (!counts)
    return (
      <Panel className="lp-reviews" title={t('lpReviews')}>
        <div className="lp-reviews-none">
          <strong>{t('lpReviewsNone')}</strong>
          {load && (
            <Button icon="download" onClick={load}>
              {t('lpReviewsLoad')}
            </Button>
          )}
        </div>
      </Panel>
    )
  const amounts = { open: counts.unanswered, low: counts.low, all: counts.stored }
  const none = !counts.stored
    ? t('lpNoneAtAll')
    : word
      ? t('lpNoneWord', { word })
      : t(show === 'low' ? 'lpNoneLow' : 'lpAllAnswered')
  const everything = async (signal: AbortSignal, progress: (done: number) => void) => {
    return collectPages<BusinessReviewRow>(
      (page) => api.reviews({ ...filter, file: true, page, pageSize: 200 }, signal),
      (row) => row.id,
      progress,
    )
  }
  return (
    <Panel
      className="lp-reviews"
      title={t('lpReviews')}
      tools={
        <Button
          icon="download"
          className="icon-only"
          disabled={!data?.total}
          aria-label={t('klExport')}
          title={t('klExport')}
          onClick={() => setExporting(true)}
        />
      }
    >
      <div className="table-quick lp-filters" role="group" aria-label={t('lpReviews')}>
        {(['open', 'low', 'all'] as const).map((id) => (
          <Button
            key={id}
            variant="ghost"
            className="table-chip"
            aria-pressed={show === id}
            onClick={() => change({ lpShow: id === 'open' ? undefined : id, lpText: undefined })}
          >
            {t(filters[id])} <b>{n(amounts[id])}</b>
          </Button>
        ))}
        {word && (
          <Button
            variant="ghost"
            className="table-chip lp-word"
            title={t('lpWordOff')}
            onClick={() => change({ lpText: undefined })}
          >
            <bdi>{t('lpWord', { word })}</bdi> <span className="sr">{t('lpWordOff')}</span>
            <span aria-hidden="true">×</span>
          </Button>
        )}
      </div>
      {query.isError ? (
        <LoadProblem query={query} />
      ) : (
        <Steady id={chosen.id}>
          {data?.rows.length ? (
            <ul className="lp-list" aria-busy={query.isPlaceholderData}>
              {data.rows.map((row) => (
                <li key={row.id}>
                  <span className="lp-when">
                    {row.rating === null ? (
                      '–'
                    ) : (
                      <Stars value={row.rating} label={starsText(row.rating, t, locale)} />
                    )}
                    <span className="sub">{dayText(row.at, locale)}</span>
                  </span>
                  <div>
                    {row.text ? <p dir="auto">{row.text}</p> : <p className="sub">{t('lpNoText')}</p>}
                    {row.answer && (
                      <blockquote>
                        <span className="sub">{answeredText(row, t, locale)}</span>
                        <p dir="auto">{row.answer}</p>
                      </blockquote>
                    )}
                  </div>
                  {chosen.ours && (
                    <Button icon="edit" onClick={() => setOpen(row)}>
                      {t(row.answer ? 'lpAnswerChange' : 'lpAnswer')}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="sub lp-none">{data ? none : t('loading')}</p>
          )}
        </Steady>
      )}
      {!!data?.total && (
        <Pager
          page={page}
          pageSize={pageSize}
          total={data.total}
          sizes={[perPage, 50, 100]}
          change={({ page: next, pageSize: size }) =>
            change({
              ...{ lpShow: search.lpShow, lpText: word, page: next > 1 ? next : undefined },
              kwSize: size === 50 || size === 100 ? size : undefined,
            })
          }
          text={pagerText(t, locale)}
        />
      )}
      {open && (
        <AnswerDialog
          key={open.id}
          review={open}
          chosen={chosen}
          draft={draftOf(open)}
          change={(next) => setDrafts((all) => new Map(all).set(open.id, next(draftOf(open, all))))}
          close={() => setOpen(undefined)}
        />
      )}
      {exporting && data && (
        <ExportDialog
          area={reviewArea({ t, locale, name: chosen.name })}
          initial="all"
          filtered={show !== 'all' || !!word}
          close={() => setExporting(false)}
          scopes={{
            page: {
              count: data.rows.length,
              load: async (signal) =>
                (await api.reviews({ ...filter, page, pageSize, file: true }, signal)).rows,
            },
            all: { count: data.total, load: everything },
          }}
        />
      )}
    </Panel>
  )
}

function answeredText(
  { answeredAt }: BusinessReviewRow,
  t: ReturnType<typeof usePage>['t'],
  locale: ReturnType<typeof usePage>['locale'],
) {
  return answeredAt === null
    ? t('lpAnsweredNoDate')
    : t('lpAnswered', { date: dayText(answeredAt, locale) })
}

// An answer to the customer who wrote the review. It is written here and published on Google by
// the person, nothing leaves from here.
function AnswerDialog({
  review,
  chosen,
  draft,
  change,
  close,
}: {
  review: BusinessReviewRow
  chosen: Chosen
  draft: Draft
  change: (next: (draft: Draft) => Draft) => void
  close: () => void
}) {
  const { t, locale } = usePage()
  const box = useRef<HTMLDivElement>(null)
  const narrow = useNarrow(box, 480)
  const [state, setState] = useState<'copied' | 'failed'>()
  const page = atGoogle(chosen)
  const text = draft.text.trim()
  const copy = () => {
    navigator.clipboard.writeText(text).then(
      () => {
        setState('copied')
        if (page) window.open(page, '_blank', 'noopener,noreferrer')
      },
      () => setState('failed'),
    )
  }
  return (
    // The list keeps the draft, so closing loses nothing.
    <Dialog title={t('lpAnswerTitle')} closeLabel={t('close')} close={close} settled>
      <div className="lp-answer" ref={box}>
        <section aria-label={t('lpReviews')}>
          <header>
            {review.rating === null ? (
              '–'
            ) : (
              <Stars value={review.rating} label={starsText(review.rating, t, locale)} />
            )}
            <span className="sub">
              {dayText(review.at, locale)}, <bdi>{chosen.name}</bdi>
            </span>
          </header>
          {review.text ? (
            <Paged items={textPages(review.text, narrow ? 130 : 220)} most={1}>
              {([text]) => <p dir="auto">{text}</p>}
            </Paged>
          ) : (
            <p className="sub">{t('lpNoText')}</p>
          )}
        </section>
        <div>
          <TextArea
            label={t('lpAnswerField')}
            placeholder={t('lpAnswerExample')}
            rows={narrow ? 4 : 5}
            maxLength={longestAnswer}
            value={draft.text}
            change={(value) => {
              setState(undefined)
              change(({ before }) => ({ text: value, before }))
            }}
            describedBy="lp-answer-hint"
          />
          <Suggestion
            review={review.id}
            draft={draft}
            change={(next) => {
              setState(undefined)
              change(next)
            }}
          />
        </div>
        {/* What copying led to stands where the note was, so nothing moves. */}
        <div className="lp-answer-note">
          <p id="lp-answer-hint" className="sub" hidden={!!state}>
            {t('lpAnswerWhat')} {t('lpAnswerHow')}
          </p>
          <div role="status">
            {state && (
              <span className={state === 'failed' ? 'bad' : 'sub'}>
                {t(state === 'failed' ? 'lpCopyFailed' : 'lpCopied')}
              </span>
            )}
          </div>
        </div>
        <div className="actions end">
          {state === 'failed' && page ? (
            <a className="btn primary" href={page} target="_blank" rel="noreferrer">
              <Icon name="external" />
              {t('lpOpenGoogle')}
            </a>
          ) : (
            <Button variant="primary" icon="external" disabled={!text || !page} onClick={copy}>
              {t('lpCopyOpen')}
            </Button>
          )}
        </div>
      </div>
    </Dialog>
  )
}
