import type { ComparisonView, Result } from '@crawlfoundry/contracts/content-comparison'
import { Share } from '@crawlfoundry/ui'
import { googleOf, kindsOf, lostParts, placed, ranked, unreadPages } from './content-comparison-data.ts'
import { LostList } from './content-comparison-lost.tsx'
import { usePage } from './context.ts'
import type { Label } from './messages.ts'

const few = 3
// Why something is missing, said once and calmly. Every reason has its own sentence.
function useNotes(view: ComparisonView, result: Result) {
  const { t } = usePage()
  const pages = placed(result).length
  const unread = unreadPages(result)
  const { state, unknown } = googleOf(result)
  const { reason } = view
  const lost = lostParts(view.parts)
  const said: Partial<Record<NonNullable<typeof reason>, Label>> = {
    timeout: 'cvPart_timeout',
    limit: 'cvPart_limit',
    supplier: 'cvPart_supplier',
    stopped: 'cvPart_stopped',
    operator: 'cvPart_operator',
  }
  const why = reason && said[reason]
  // Every part has its own line or tile with its own reason.
  const some = !why && lost.some(({ kind }) => kind === 'answer')
  // Few results are only few where every place is known.
  const google =
    state === 'empty'
      ? t('cvNoResults')
      : state === 'ready' && unknown.length > 0
        ? t('cvGapPlaces', { count: unknown.length })
        : state === 'ready' && pages > 0 && pages < few && t('cvFewResults', { count: pages })
  return [
    why ? t(why) : some && t('cvPart_supplier'),
    google,
    unread > 0 && t('cvPart_pages', { count: unread }),
    result.topics.length > 0 && result.topics.length < few && t('cvWantFew'),
    view.method === 'words' && !lost.some(({ kind }) => kind === 'text') && t('cvByWordsText'),
  ].filter((text) => typeof text === 'string')
}

// How many of the sources that were read answer each question. Without one there is no share.
export function Bars({ result }: { result: Result }) {
  const { t, site } = usePage()
  const tip = (label: Label, { read, answered }: { read: number; answered: number }) =>
    read > 0 && t(label, { count: answered, total: read })
  return (
    <ol className="cv-bars">
      {ranked(result, site.domain).map(({ topic, answered, read, google, cited, answers }) => (
        <li
          key={topic.id}
          title={[tip('cvTipGoogle', google), tip('cvTipCited', cited), tip('cvTipAnswers', answers)]
            .filter(Boolean)
            .join('. ')}
        >
          <strong>{topic.question}</strong>
          {read > 0 && (
            <>
              <span className="cv-track">
                <Share value={(100 * answered) / read} />
              </span>
              <b>{t('cvOfSources', { count: answered, total: read })}</b>
            </>
          )}
        </li>
      ))}
    </ol>
  )
}

// The questions by how many of the sources that were read answer them, and which kinds of pages
// Google shows for the search.
export function Wants({ view, result }: { view: ComparisonView; result: Result }) {
  const { t } = usePage()
  const kinds = kindsOf(result)
  const notes = useNotes(view, result)
  // What an assistant said or did not say stands in its own tile of the next step.
  const lost = lostParts(view.parts).filter(({ kind }) => kind !== 'answer')
  const look = (kind: (typeof kinds)[number]['kind']) =>
    kind === 'unread' ? 'unread' : kinds.findIndex((entry) => entry.kind === kind)
  return (
    <div className="cv-wants">
      {result.topics.length ? <Bars result={result} /> : <p className="cv-say">{t('cvWantNoneText')}</p>}
      <div className="cv-about">
        {lost.length > 0 && <LostList view={view} parts={lost} />}
        {kinds.length > 0 && (
          <section className="cv-kinds">
            <h3>{t('cvKinds')}</h3>
            <p>{t(`cvIntent_${result.intent.kind}`)}</p>
            <div aria-hidden="true">
              {kinds.flatMap(({ kind, count }) =>
                Array.from({ length: count }, (_, i) => <i key={kind + i} data-look={look(kind)} />),
              )}
            </div>
            <ul>
              {kinds.map(({ kind, count }) => (
                <li key={kind} title={t(`cvKindTip_${kind}`)}>
                  <i data-look={look(kind)} aria-hidden="true" />
                  {t(`cvKind_${kind}`)}
                  <b>{count}</b>
                </li>
              ))}
            </ul>
          </section>
        )}
        {notes.length > 0 && (
          <div className="cv-notes">
            {notes.map((text) => (
              <p key={text}>{text}</p>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
