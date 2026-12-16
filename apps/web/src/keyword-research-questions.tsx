import { Button, Dialog, Notice } from '@crawlfoundry/ui'
import type { SuggestionQuery } from '@crawlfoundry/contracts/keywords'
import { usePage } from './context.ts'
import { errorLabel, RequestError } from './api.ts'
import { useCommand } from './evidence.tsx'
import type { Fetched } from './keyword-research-autocomplete.tsx'

// Questions reuse the autocomplete service with question words. Nothing is purchased.
export function Questions({
  query,
  refresh,
  close,
  accept,
}: {
  query: SuggestionQuery
  refresh: boolean
  close: () => void
  accept: (output: Fetched) => void
}) {
  const { t, site, client } = usePage()
  const { run, error, busy } = useCommand()
  return (
    <Dialog title={t('krQuestionsSource')} closeLabel={t('close')} close={close}>
      <div className="stack">
        <strong className="feature-wrap">{query.phrase}</strong>
        <Notice
          title={site.domain}
          icon="globe"
          description={t(query.direct ? 'krDirectQuerySent' : 'krQuerySent')}
        />
        {busy && (
          <p className="sub" role="status">
            {t('krRemoteWait')}
          </p>
        )}
        {!!error && (
          <Notice
            tone="red"
            alert
            title={t(
              error instanceof RequestError && error.code === 'unavailable'
                ? 'krRemoteFailed'
                : errorLabel(error),
            )}
          />
        )}
        <div className="actions end">
          <Button onClick={close}>{t('cancel')}</Button>
          <Button
            disabled={busy}
            icon={busy ? 'loading' : 'search'}
            variant="primary"
            onClick={() =>
              run(
                () => client.suggestQuestions(refresh ? { ...query, fresh: true } : query),
                (result) => accept({ result, query }),
              )
            }
          >
            {t(busy ? 'loading' : refresh ? 'krQuestionsAgain' : 'krQuestionsRequest')}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
