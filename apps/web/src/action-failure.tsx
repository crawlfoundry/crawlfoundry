import { Button, type EmptyReference } from '@crawlfoundry/ui'
import { errorRules } from '@crawlfoundry/contracts/errors'
import { errorLabel, RequestError } from './api.ts'
import { usePage } from './context.ts'
import { failureView } from './failure-view.ts'

// A failed read of the Action Center inside its frame (ADR 0013): the reason as title,
// a free retry when the request may be repeated and the copyable short reference.
// Reads charge nothing, so "Nothing was charged" never appears here.
export function useReadFailure(error: unknown, retry: () => unknown) {
  const { t } = usePage()
  const code = error instanceof RequestError ? error.code : undefined
  const again =
    code === undefined ||
    code === 'network' ||
    code === 'proxy' ||
    code === 'update' ||
    errorRules[code].retry !== 'no'
  const view = failureView({
    family: again ? 'transient' : 'internal',
    chargedCents: null,
    retryCents: again ? 0 : null,
    operator: false,
    ...(error instanceof RequestError && error.id ? { reference: error.id } : {}),
  })
  const reference: EmptyReference | undefined = view.reference
    ? {
        text: t('fvReference', { id: view.reference }),
        value: view.reference,
        copyLabel: t('fvCopyReference'),
      }
    : undefined
  return {
    title: t(errorLabel(error)),
    action:
      view.action.kind === 'retry' ? (
        <Button icon="refresh" onClick={() => void retry()}>
          {t('esPrice', { label: t('retry'), price: t('esFree') })}
        </Button>
      ) : undefined,
    fine: view.action.kind === 'none' && view.action.note ? t(view.action.note) : undefined,
    reference,
  }
}
