import { Button, Dialog, Icon, Loading } from '@crawlfoundry/ui'
import type {
  CitationDetailQuery,
  CitationRow,
  CitationSource,
} from '@crawlfoundry/contracts/visibility-citations'
import { RequestError } from './api.ts'
import { sourceTitle } from './citations-data.ts'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { useSiteQuery } from './feature-state.tsx'

// Which questions lead to this address, and how often.
export function CitationQuestions({
  row,
  query,
  sources,
  zone,
  close,
}: {
  row: Pick<CitationRow, 'item'>
  query: Omit<CitationDetailQuery, 'item'>
  sources: Pick<CitationSource, 'id' | 'provider' | 'model'>[]
  // The time zone of the organization, as in the list behind this window.
  zone: string
  close: () => void
}) {
  const { t, locale, client, site, openSite } = usePage()
  const wanted = { ...query, item: row.item }
  const result = useSiteQuery(['visibility-citation', wanted], async (signal) => {
    const data = await client.citation(wanted, signal)
    if (data.workspaceId !== site.workspaceId || data.item !== row.item) throw new RequestError('proxy')
    return data
  })
  const names = new Map(sources.map((source) => [source.id, sourceTitle(source)]))
  const n = (value: number) => value.toLocaleString(locale)
  const data = result.data
  return (
    <Dialog title={row.item} close={close} closeLabel={t('close')} dismissible>
      {result.isError ? (
        <LoadProblem query={result} />
      ) : !data ? (
        <Loading label={t('loading')} />
      ) : (
        <div className="stack">
          <ul className="zt-detail">
            {data.questions.map((question) => (
              <li key={question.prompt + question.answer}>
                <Button
                  variant="link"
                  onClick={() =>
                    openSite(site, '/ki/prompts', { entry: question.prompt, origin: 'tracking' })
                  }
                >
                  <bdi>{question.text ?? t('ztDetailNoText')}</bdi>
                </Button>
                <span>{t('ztDetailCount', { answers: n(question.answers), of: n(question.of) })}</span>
                <span className="sub">
                  {[
                    ...question.sources.map((id) => names.get(id) ?? id),
                    new Intl.DateTimeFormat(locale, {
                      timeZone: zone,
                      dateStyle: 'medium',
                      timeStyle: 'short',
                    }).format(question.last),
                  ].join(' · ')}
                </span>
              </li>
            ))}
          </ul>
          {data.total > data.questions.length && (
            <p className="sub">
              {t('ztDetailMore', { shown: n(data.questions.length), total: n(data.total) })}
            </p>
          )}
          <div className="actions end">
            <Button onClick={close}>{t('close')}</Button>
            <a
              className="btn primary"
              href={data.url ?? 'https://' + data.item}
              target="_blank"
              rel="noreferrer noopener"
            >
              <Icon name="external" />
              {t('ztOpenPage')}
            </a>
          </div>
        </div>
      )}
    </Dialog>
  )
}
