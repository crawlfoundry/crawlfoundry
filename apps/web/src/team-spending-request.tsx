import { useContext, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { AccessReceipt } from '@crawlfoundry/contracts/access-requests'
import type { Organization } from '@crawlfoundry/contracts/organization'
import { Button, Dialog, Loading, Notice, TextArea, ToolButton } from '@crawlfoundry/ui'
import type { ShownLimit } from './budget-data.ts'
import { BudgetRaised, BudgetShort } from './budget-raise.tsx'
import { spendingApi } from './team-spending-api.ts'
import { errorLabel, RequestError } from './api.ts'
import { PageContext, displayDate, useSessionPage } from './context.ts'
import type { Label } from './messages.ts'
import { euro } from './order-money.tsx'
import { allowance, spendingOf, SpendingField } from './team-spending.tsx'

function useMySpending(organization: Organization | undefined, enabled: boolean) {
  const { data, generation } = useSessionPage()
  return useQuery({
    queryKey: [
      'my-spending',
      generation,
      organization?.organizationId,
      organization?.accessRevision,
      organization?.revision,
    ],
    enabled: enabled && !!organization,
    queryFn: ({ signal }) => spendingApi(data.identity.session, organization!).mine(signal),
    retry: false,
    gcTime: 0,
  })
}

// The person says how much they need, the owner or an admin decides. A repeated
// request updates the open one.
type Request = {
  organization: Organization
  // Price of the refused purchase in cents. Prefills an amount that covers it.
  needed?: number | undefined
  close: () => void
}
function RequestForm({ organization, needed, close }: Request) {
  const { t, locale, data } = useSessionPage()
  const queries = useQueryClient()
  const mine = useMySpending(organization, true)
  const [draft, setDraft] = useState<ReturnType<typeof allowance>>()
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [receipt, setReceipt] = useState<AccessReceipt>()
  const [problem, setProblem] = useState<Label>()
  if (receipt)
    return (
      <Dialog
        title={t('rqSent', { name: receipt.approver })}
        close={close}
        closeLabel={t('close')}
        settled
      >
        <div className="stack">
          <p role="status">{t('rqSentHint', { name: receipt.approver })}</p>
          <div className="actions end">
            <Button variant="primary" onClick={close}>
              {t('gotIt')}
            </Button>
          </div>
        </div>
      </Dialog>
    )
  const own = mine.data
  const name = own?.approver?.name
  const current = own?.spending.mode === 'limited' ? own.spending.maximumCents : 0
  // Whole tens of euros, so that the first purchase does not use up all of it.
  const enough = needed && own ? Math.ceil((own.usedCents + needed) / 1000) * 1000 : 0
  const value =
    draft ??
    (enough
      ? allowance({ mode: 'limited', maximumCents: enough }, locale)
      : { mode: 'limited' as const, amount: '' })
  const wanted = spendingOf(value)
  const more =
    wanted?.mode === 'unlimited' || (wanted?.mode === 'limited' && wanted.maximumCents > current)
  async function send() {
    if (busy || !wanted || wanted.mode === 'none' || !more) return
    setBusy(true)
    setProblem(undefined)
    try {
      const text = reason.trim()
      const result = await spendingApi(data.identity.session, organization).ask({
        maximumCents: wanted.mode === 'limited' ? wanted.maximumCents : null,
        ...(text ? { reason: text } : {}),
      })
      setReceipt(result)
      await queries.invalidateQueries({ queryKey: ['my-spending'] })
    } catch (error) {
      const code = error instanceof RequestError ? error.code : undefined
      setProblem(
        code === 'rate_limited'
          ? 'rqTooOften'
          : code === 'conflict'
            ? 'spEnough'
            : code === 'not_found'
              ? 'spNobody'
              : errorLabel(error),
      )
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      title={t('spAskTitle')}
      close={() => {
        if (!busy) close()
      }}
      closeLabel={t('close')}
    >
      {mine.isPending ? (
        <Loading label={t('loading')} />
      ) : !own || !name ? (
        <p role="alert">{t(mine.isError ? errorLabel(mine.error) : 'spNobody')}</p>
      ) : (
        <form
          className="tm-request stack"
          onSubmit={(event) => {
            event.preventDefault()
            event.stopPropagation()
            send().catch(() => undefined)
          }}
        >
          <fieldset className="stack" disabled={busy}>
            <SpendingField
              value={value}
              update={setDraft}
              without
              hint={
                current
                  ? t('spCurrent', {
                      limit: euro(current, locale),
                      spent: euro(own.usedCents, locale),
                    })
                  : t('spCurrentNone')
              }
              t={t}
              locale={locale}
            />
            {wanted && !more && <p role="alert">{t('spMore', { limit: euro(current, locale) })}</p>}
            <TextArea
              label={t('rqReason')}
              value={reason}
              change={setReason}
              rows={2}
              maxLength={280}
              placeholder={t('spReasonHint')}
            />
            {own.request && <p className="sub">{t('spPending')}</p>}
            <p className="sub">{t('rqWho', { name })}</p>
          </fieldset>
          {problem && (
            <p className="tm-failure" role="alert">
              {t(problem)}
            </p>
          )}
          <div className="actions end">
            <Button disabled={busy} onClick={close}>
              {t('cancel')}
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={busy || !more}
              icon={busy ? 'loading' : undefined}
            >
              {t('rqSend')}
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  )
}

// Outside of the table or purchase form it opens from, so neither their styles
// nor their submit apply.
export const SpendingRequest = (props: Request) =>
  createPortal(<RequestForm {...props} />, document.body)

// The way to more from the own row of the team list.
export function MoreSpending({
  organization,
  head = false,
}: {
  organization: Organization
  // Among the icons of a page head.
  head?: boolean
}) {
  const { t } = useSessionPage()
  const [open, setOpen] = useState(false)
  return (
    <>
      {head ? (
        <ToolButton icon="wallet" label={t('spAskMore')} onClick={() => setOpen(true)} />
      ) : (
        <Button variant="link" onClick={() => setOpen(true)}>
          {t('spAskMore')}
        </Button>
      )}
      {open && <SpendingRequest organization={organization} close={() => setOpen(false)} />}
    </>
  )
}

const isRefused = (error: unknown) => error instanceof RequestError && error.code === 'spending_limit'

type Obstacle = {
  // Only where the page lists orders of other organizations.
  organizationId?: string | undefined
  needed?: number | undefined
  available?: number | null | undefined
  // The purchase already stopped at spending_limit and no longer has the error.
  refused?: boolean | undefined
}
function usePayer(organizationId: string | undefined) {
  const { data } = useSessionPage()
  const page = useContext(PageContext)
  const organizations = data.directory?.organizations ?? []
  const payer = organizationId ?? page?.site.organizationId
  if (payer) return organizations.find((o) => o.organizationId === payer)
  return organizations.length === 1 ? organizations[0] : undefined
}
// The person's own allowance, when it is what a purchase does not fit into, and who can change it.
export function useOwnLimit({ organizationId, needed, available, refused = false }: Obstacle) {
  const { t, locale } = useSessionPage()
  const organization = usePayer(organizationId)
  const asked = refused || needed !== undefined
  const mine = useMySpending(organization, asked && organization?.role !== 'owner')
  const own = mine.data
  const rest = own?.remainingCents
  const short =
    !!own &&
    rest !== null &&
    rest !== undefined &&
    (refused || (rest < (needed ?? 0) && rest <= (available ?? rest)))
  if (!own || !organization || !short) return undefined
  const name = own.approver?.name
  const limited = own.spending.mode === 'limited' ? own.spending.maximumCents : 0
  const change = own.request
    ? t('spAsked', { date: displayDate(own.request.createdAt, locale) })
    : name
      ? t(limited ? 'spWhoMore' : 'spWho', { name })
      : t('spNobody')
  return { organization, own, rest, name, limited, change }
}

// The one place next to every buy button for a purchase that does not fit. The person's own
// allowance: says so, names who can change it and offers the request. A budget or a limit of the
// organization (limit): what is missing, and whoever may raise it does so right here. Any other
// obstacle keeps the notice given as children. Pass the price that did not fit, the error, or
// both. available is the smallest rest of every limit and the balance: when it is below the own
// rest, a higher allowance would not help. fits: no limit is in the way (any more).
export function OwnLimit({
  organizationId,
  needed,
  available,
  error,
  refused = isRefused(error),
  close,
  limit,
  raised,
  workspaceId,
  fits = false,
  children,
}: Obstacle & {
  error?: unknown
  close?: () => void
  // The tightest limit of the preview and how to read that preview again.
  limit?: ShownLimit | null | undefined
  raised?: (() => unknown) | undefined
  // The website that buys, when it is not the one on screen.
  workspaceId?: string | undefined
  fits?: boolean
  children?: ReactNode
}) {
  const { t, locale } = useSessionPage()
  const [open, setOpen] = useState(false)
  const organization = usePayer(organizationId)
  const allowed = useOwnLimit({
    organizationId,
    needed: fits ? undefined : needed,
    available,
    refused: refused && !fits,
  })
  if (fits) return needed === undefined ? null : <BudgetRaised {...{ needed, workspaceId }} />
  if (!allowed)
    return limit && raised && needed !== undefined ? (
      <BudgetShort {...{ organization, limit, needed, raised, workspaceId }} />
    ) : (
      children
    )
  const { own, rest, name, limited, change } = allowed
  const approver = !own.request || open ? name : undefined
  return (
    <>
      <Notice
        tone="amber"
        icon="wallet"
        title={t(limited ? 'spShort' : 'spNone')}
        description={
          limited
            ? t('spRest', {
                rest: euro(rest, locale),
                limit: euro(limited, locale),
                date: new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(own.windowEnd),
              }) +
              ' ' +
              change
            : change
        }
        action={
          (close || approver) && (
            <div className="actions">
              {approver && (
                <Button className="tm-ask" onClick={() => setOpen(true)}>
                  {t('rqAsk', { name: approver })}
                </Button>
              )}
              {close && <Button onClick={close}>{t('close')}</Button>}
            </div>
          )
        }
      />
      {open && (
        <SpendingRequest
          organization={allowed.organization}
          needed={needed}
          close={() => setOpen(false)}
        />
      )}
    </>
  )
}
