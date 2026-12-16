import { useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { Checkout, CheckoutCommand } from '@crawlfoundry/contracts/checkout'
import type { Organization } from '@crawlfoundry/contracts/organization'
import { Badge, Button, Notice, Panel, Select } from '@crawlfoundry/ui'
import { RequestError, errorLabel } from './api.ts'
import { choices, samePack, type Request, type Step } from './checkout-data.ts'
import { Confirmation, Receipt, Reconciliation } from './checkout-details.tsx'
import { useSessionPage } from './context.ts'
import { useDeadlines } from './evidence.tsx'
import { ResultPanel } from './feature-state.tsx'
import type { Label } from './messages.ts'
import { orgApi } from './organization-api.ts'

type Props = { organization: Organization; euro: (amount: number) => string }
type Review = Pick<Checkout, 'id' | 'pack'> & { action: Step; version?: number }

export function CheckoutSimulation(props: Props) {
  const { data, generation } = useSessionPage()
  const { organization: o } = props
  const allowed = o.level !== 'customer' && o.billing
  const scope = [generation, o.organizationId, o.accessRevision]
  const profile = useQuery({
    queryKey: ['checkout-profile', ...scope],
    queryFn: ({ signal }) => orgApi(data.identity.session, o).billingProfile(signal),
    enabled: allowed,
    gcTime: 0,
    retry: false,
  })
  if (
    !allowed ||
    !profile.isSuccess ||
    !profile.data.sampleCheckout ||
    profile.data.organizationId !== o.organizationId
  )
    return null
  return <Simulation key={scope.join('/')} {...props} />
}

function Simulation({ organization: o, euro }: Props) {
  const { data, generation, feed, t } = useSessionPage()
  const cache = useQueryClient()
  const scope = [generation, o.organizationId, o.accessRevision]
  const [page, setPage] = useState(1)
  const [selected, select] = useState('')
  const [pending, setPending] = useState<Request>()
  const [review, setReview] = useState<Review>()
  const [warning, setWarning] = useState<Label>()
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const api = orgApi(data.identity.session, o)
  const query = useQuery({
    queryKey: ['checkout-book', ...scope, page],
    queryFn: async ({ signal }) => {
      const book = await api.checkoutBook(page, signal)
      if (book.organizationId !== o.organizationId || book.owner !== (o.role === 'owner'))
        throw new RequestError('forbidden')
      return book
    },
    gcTime: 0,
    retry: false,
    refetchInterval: 15000,
  })
  const elapsed = useDeadlines(query.data?.items.filter((i) => !i.paidAt).map((i) => i.expiresAt) ?? [])
  const active = () => generation === feed.getSnapshot().generation

  async function send(command: CheckoutCommand) {
    if (lock.current || !active()) return
    lock.current = true
    setBusy(true)
    setWarning(undefined)
    try {
      if (command.action !== 'create') {
        const book = query.data
        const item = book?.items.find((i) => i.id === command.id)
        if (
          !book ||
          !item ||
          item.version !== command.version ||
          !choices(item, book.owner, Math.max(Date.now(), book.asOf)).includes(command.action)
        )
          throw new RequestError('conflict')
      }
      const result = await api.checkoutAction(command)
      if (!active()) return
      if (
        result.organizationId !== o.organizationId ||
        (command.action !== 'create' && result.id !== command.id)
      )
        throw new RequestError('proxy')
      setPending(undefined)
      if (command.action === 'create') {
        setPage(1)
        setReview({ id: result.id, pack: command.pack, action: 'pay' })
      } else setReview(undefined)
    } catch (error) {
      if (!active()) return
      setReview(undefined)
      if (error instanceof RequestError) {
        if (['unauthorized', 'forbidden', 'not_found'].includes(error.code)) return feed.restart()
        if (!['network', 'unavailable', 'proxy', 'internal_error'].includes(error.code)) {
          setPending(undefined)
          setWarning(error.code === 'conflict' ? 'coChanged' : errorLabel(error))
          return
        }
      }
      // Only a lost create response may be retried, with the original id and exact quote.
      if (command.action === 'create') setPending(command)
      setWarning(command.action === 'create' ? 'coMissing' : 'coUnknown')
    } finally {
      if (active())
        await Promise.all(
          ['balance', 'available', 'checkout-book'].map((prefix) =>
            cache.invalidateQueries({ queryKey: [prefix, ...scope] }),
          ),
        )
      lock.current = false
      setBusy(false)
    }
  }
  const submit = (command: CheckoutCommand) => {
    send(command).catch(feed.fail)
  }

  return (
    <Panel
      className="co-panel"
      title={t('coTitle')}
      tools={<Badge tone="amber">{t('coSimulation')}</Badge>}
    >
      <ResultPanel query={query}>
        {(book) => {
          const pack =
            pending?.pack ?? book.packs.find((p) => String(p.netCents) === selected) ?? book.packs[0]
          if (!pack) return <Notice title={t('notAvailable')} />
          const now = Math.max(book.asOf, elapsed)
          const item = book.items.find((i) => i.id === review?.id)
          const current =
            item &&
            review &&
            samePack(item.pack, review.pack) &&
            (review.version === undefined || item.version === review.version) &&
            choices(item, book.owner, now).includes(review.action)
          const changed = review && !current && !busy && !query.isFetching
          const start = (page - 1) * 25
          return (
            <>
              <div className="org-form">
                <p className="sub">{t('coNote')}</p>
                <div className="co-offer">
                  <div>
                    <span className="sub">{t('coPack')}</span>
                    <Select
                      label={t('coPack')}
                      value={String(pack.netCents)}
                      change={select}
                      options={book.packs.map((p) => ({
                        value: String(p.netCents),
                        label: euro(p.netCents),
                      }))}
                      disabled={busy || !!pending}
                    />
                  </div>
                  <div>
                    <span className="sub">{t('coTax')}</span>
                    <strong>{euro(pack.taxCents)}</strong>
                  </div>
                  <div>
                    <span className="sub">{t('coGross')}</span>
                    <strong className="co-total">{euro(pack.grossCents)}</strong>
                  </div>
                  <Button
                    icon={busy ? 'loading' : pending ? 'refresh' : 'wallet'}
                    disabled={busy}
                    onClick={() =>
                      submit(
                        pending ?? {
                          action: 'create',
                          requestId: crypto.randomUUID(),
                          pack,
                          confirmed: true,
                        },
                      )
                    }
                  >
                    {t(pending ? 'coRetry' : 'coCheck')}
                  </Button>
                </div>
                {warning && <Notice tone="amber" alert title={t(warning)} />}
                {changed && <Notice tone="amber" alert title={t('coChanged')} />}
              </div>
              <Reconciliation totals={book.reconciliation} euro={euro} />
              {book.items.map((row) => (
                <Receipt
                  key={row.id}
                  item={row}
                  owner={book.owner}
                  now={now}
                  euro={euro}
                  busy={busy || !!pending}
                  show={(action) => {
                    setWarning(undefined)
                    setReview({ id: row.id, pack: row.pack, version: row.version, action })
                  }}
                />
              ))}
              {book.total > 25 && (
                <div className="toolbar funds-pages">
                  <span className="sub">
                    {t('fundsSlice', {
                      start: start + 1,
                      end: start + book.items.length,
                      count: book.total,
                    })}
                  </span>
                  <Button
                    disabled={busy || page === 1}
                    onClick={() => {
                      setReview(undefined)
                      setPage(page - 1)
                    }}
                  >
                    {t('back')}
                  </Button>
                  <Button
                    disabled={busy || start + book.items.length >= book.total}
                    onClick={() => {
                      setReview(undefined)
                      setPage(page + 1)
                    }}
                  >
                    {t('next')}
                  </Button>
                </div>
              )}
              {current && (
                <Confirmation
                  item={item}
                  action={review.action}
                  euro={euro}
                  busy={busy}
                  close={() => {
                    if (!busy) setReview(undefined)
                  }}
                  submit={submit}
                />
              )}
            </>
          )
        }}
      </ResultPanel>
    </Panel>
  )
}
