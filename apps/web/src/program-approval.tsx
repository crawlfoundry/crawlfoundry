import './programs.css'
import './program-page.css'
import { useEffect, useState, type ReactNode } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import type { ApprovalPrice, PurchaseApproval } from '@crawlfoundry/contracts/agent/budgets'
import type { PurchasePreview as Preview } from '@crawlfoundry/contracts/agent/purchases'
import { Button, Icon, Notice, PageHeader, Panel, State } from '@crawlfoundry/ui'
import { RequestError } from './api.ts'
import { when } from './agents-labels.ts'
import { displayDate, usePage } from './context.ts'
import { useProgramCommand } from './program-command.tsx'
import { LoadProblem } from './evidence.tsx'
import { ResultPanel } from './feature-state.tsx'
import { useCrumb } from './page-path.ts'
import type { Label } from './messages.ts'
import { euro, shortPrice } from './order-money-data.ts'
import { itemText, kindText, payerText } from './program-budget.tsx'
import { approvalApi, approvalsApi } from './program-money-api.ts'
import { PurchasePreview } from './purchase-preview.tsx'
import { OwnLimit } from './team-spending-request.tsx'

const reasons = {
  no_budget: 'vaWhy_no_budget',
  ended: 'vaWhy_ended',
  paused: 'vaWhy_paused',
  payer_changed: 'vaWhy_payer_changed',
  not_included: 'vaWhy_not_included',
  per_purchase: 'vaWhy_per_purchase',
  per_period: 'vaWhy_per_period',
  total: 'vaWhy_total',
  per_day: 'vaWhy_per_day',
  fresh: 'vaWhy_fresh',
  schedule: 'vaWhy_schedule',
} as const satisfies Record<NonNullable<PurchaseApproval['reason']>, Label>

function usePlace() {
  const { data, site, generation } = usePage()
  return {
    session: data.identity.session,
    site: site.workspaceId,
    key: ['programs', generation, 'approvals', site.workspaceId] as const,
  }
}
// The questions of all programs of this website, or one of them.
export function ApprovalPage() {
  const { search } = usePage()
  const number = Number(search.entry)
  return Number.isInteger(number) && number > 0 ? <Question number={number} /> : <Questions />
}

function Questions() {
  const { t, locale, site, go, href } = usePage()
  const { session, key } = usePlace()
  const query = useQuery({
    queryKey: [...key, 'list'],
    queryFn: ({ signal }) => approvalsApi(session, site.workspaceId, signal),
    gcTime: 0,
    refetchInterval: 15000,
  })
  return (
    <div className="stack">
      <PageHeader title={t('vaApprovals')} />
      <ResultPanel query={query}>
        {({ items }) => (
          <Panel>
            {items.length ? (
              items.map((item) => {
                const target = { site: site.workspaceId, entry: String(item.number) }
                return (
                  <div className="setting-item" key={item.number}>
                    <div>
                      <strong>
                        {t('vaWants', { program: item.connection.label, kind: kindText(t, item.kind) })}
                      </strong>
                      <p className="sub">
                        {t('vaAnswerLine', {
                          answer: t(answers[item.state]),
                          amount: euro(item.shown.maximumCents, locale),
                          time: when(t, locale, item.requestedAt),
                        })}
                      </p>
                    </div>
                    <Button href={href('/freigaben', target)} onClick={() => go('/freigaben', target)}>
                      {t(item.state === 'waiting_approval' ? 'vaCheckBuy' : 'vaOpenBuy')}
                    </Button>
                  </div>
                )
              })
            ) : (
              <State icon="done" title={t('vaNoQuestions')} description={t('vaNoQuestionsText')} />
            )}
          </Panel>
        )}
      </ResultPanel>
    </div>
  )
}
const answers = {
  waiting_approval: 'vaBuy_waiting',
  accepted: 'vaBuy_accepted',
  declined: 'vaBuy_declined',
  withdrawn: 'vaBuy_withdrawn',
  expired: 'vaBuy_expired',
} as const satisfies Record<PurchaseApproval['state'], Label>

function Question({ number }: { number: number }) {
  const { t, site } = usePage()
  const { session, key } = usePlace()
  const api = approvalApi(session, site.workspaceId, number)
  const query = useQuery({
    queryKey: [...key, number],
    queryFn: ({ signal }) => api.read(signal),
    gcTime: 0,
    refetchInterval: 15000,
  })
  const trail = [useCrumb()(t('vaApprovals'), '/freigaben', { site: site.workspaceId })]
  const head = <PageHeader title={t('vaQuestion1', { number })} trail={trail} />
  return (
    <div className="stack">
      <ResultPanel query={query} head={head}>
        {(question) => (
          <>
            <PageHeader
              title={t('vaWants', {
                program: question.connection.label,
                kind: kindText(t, question.kind),
              })}
              trail={trail}
            />
            <Panel className="va-order">
              <About question={question} />
              {question.state === 'waiting_approval' && question.decides ? (
                <Decision
                  question={question}
                  api={api}
                  reload={() => {
                    query.refetch().catch(() => undefined)
                  }}
                />
              ) : (
                <Answered question={question} />
              )}
            </Panel>
          </>
        )}
      </ResultPanel>
    </div>
  )
}

function About({ question }: { question: PurchaseApproval }) {
  const { t, site, locale } = usePage()
  const rows: [string, ReactNode][] = [
    [t('vaProgram'), question.connection.label],
    [t('vaSite'), site.domain],
    [t('vaBuyKind'), kindText(t, question.kind)],
    [t('vaAsked'), displayDate(question.requestedAt, locale)],
  ]
  if (question.reason) rows.push([t('vaWhy'), t(reasons[question.reason])])
  return (
    <div>
      {question.text && (
        <blockquote>
          <bdi>{question.text}</bdi>
          <footer>{t('vaWords', { program: question.connection.label })}</footer>
        </blockquote>
      )}
      <dl className="va-facts">
        {rows.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

function Bill({
  preview,
  blocked,
  note,
}: {
  preview: Preview
  blocked: boolean
  note?: string | undefined
}) {
  const { t, locale, site } = usePage()
  const own = preview.payer === 'supplier'
  const { reused, newKeywords, exploration } = preview
  const schedule = preview.schedule
  const grid = schedule?.grid
  const cadence = { daily: 'vaGridDaily', weekly: 'vaGridWeekly', monthly: 'vaGridMonthly' } as const
  const terms =
    grid &&
    schedule &&
    t('vaGridTerms', {
      cadence: t(cadence[grid.cadence]),
      start: grid.firstAt ? displayDate(Date.parse(grid.firstAt), locale) : t('vaGridNow'),
      count: grid.runs,
      period: euro(schedule.perMonthCents, locale),
      amount: euro(schedule.perRunCents, locale),
    })
  const subject =
    exploration &&
    t('vaExploration', {
      brand: exploration.brand,
      market: exploration.market,
      language: exploration.language,
    })
  const saved = newKeywords && t('vaNewKeywords', { count: newKeywords })
  return (
    <PurchasePreview
      icon="wallet"
      title={kindText(t, preview.kind)}
      detail={exploration?.text ?? grid?.location ?? site.domain}
      total={euro(preview.maximumCents, locale)}
      totalLabel={t('vaMost')}
      currency={own ? 'USD' : 'EUR'}
      rate={preview.eurPerUsd}
      lines={preview.items.map((line, index) => ({
        // The prices of an own account are dollars and stand in the tip of the amount.
        label:
          line.fee && !own
            ? t('vaFee', { item: itemText(t, line.item), fee: shortPrice(line.fee, locale) })
            : itemText(t, line.item),
        base: own ? (line.fee ?? undefined) : undefined,
        quantity: line.quantity,
        unit: line.unitPrice,
        amount: euro(line.cents, locale),
        ...(terms && { note: terms }),
        ...(exploration && { note: exploration.models[index] }),
        ...(line.item === 'second_measurement' && { note: t('vaRecheckNote') }),
        ...(line.item === 'longer_answers' && { note: t('vaLongerNote') }),
      }))}
      reused={reused.count ? { label: t('vaReused', { count: reused.count }) } : undefined}
      payer={payerText(t, { payer: preview.payer, payerName: site.organization })}
      available={preview.availableCents}
      limit={preview.limit}
      supplier={own && preview.supplierUsd ? { maximumUsd: preview.supplierUsd } : undefined}
      expiresAt={preview.expiresAt === null ? null : Date.parse(preview.expiresAt)}
      blocked={blocked}
      note={[subject, saved, note].filter(Boolean).join(' ') || undefined}
    />
  )
}

// The price of now, asked when the page opens. Nothing is bought before the button.
function Decision({
  question,
  api,
  reload,
}: {
  question: PurchaseApproval
  api: ReturnType<typeof approvalApi>
  reload: () => void
}) {
  const { t, locale, data, site, go, href } = usePage()
  const command = useProgramCommand('program-approval')
  const [outdated, setOutdated] = useState(false)
  const price = useMutation({ mutationFn: () => api.price() })
  const { mutate } = price
  useEffect(() => mutate(), [mutate])
  const owner = data.directory?.organizations.some(
    (o) => o.organizationId === site.organizationId && o.role === 'owner',
  )
  const again = () => {
    setOutdated(false)
    mutate()
  }
  const buy = ({ offerId, preview }: ApprovalPrice) => {
    if (!offerId) return
    command.run(
      () =>
        api
          .approve({
            offerId,
            maximumCents: preview.maximumCents,
            supplierUsd: preview.supplierUsd,
            confirmed: true,
          })
          .catch((error: unknown) => {
            // Somebody else answered, or the price changed. Nothing was ordered.
            if (!(error instanceof RequestError) || !['conflict', 'detail_expired'].includes(error.code))
              throw error
            setOutdated(true)
            mutate()
          }),
      reload,
    )
  }
  const agents = { org: site.organizationId, s: 'agents' as const }
  if (price.isError)
    return (
      <div>
        <LoadProblem error={price.error} retry={again} />
      </div>
    )
  const found = price.data
  if (!found)
    return (
      <div>
        <Bill preview={question.shown} blocked />
        <p className="va-wait" role="status">
          <Icon name="loading" />
          <span>{t('vaPricing')}</span>
        </p>
      </div>
    )
  const { preview, offerId } = found
  const stops = {
    insufficient_funds: 'vaStop_funds',
    limit_reached: 'vaStop_limit',
    nothing_to_buy: 'vaStop_nothing',
  } as const
  const stop = preview.state in stops ? stops[preview.state as keyof typeof stops] : undefined
  const limited = preview.state === 'limit_reached' ? preview.limit : undefined
  return (
    <div>
      {outdated && <Notice icon="refresh" tone="amber" title={t('vaNewPrice')} />}
      <Bill
        preview={preview}
        blocked={!!stop}
        note={stop ? undefined : t('vaOnce', { program: question.connection.label })}
      />
      <OwnLimit
        needed={preview.schedule?.grid ? preview.schedule.perRunCents : preview.maximumCents}
        available={preview.availableCents}
        fits={!stop}
        // Programs read the same price, so it never says what raising the limit takes.
        limit={limited && { ...limited, unjudged: true }}
        raised={again}
      >
        {stop && <Notice icon="warning" tone="amber" title={t(stop)} />}
      </OwnLimit>
      {command.problem}
      <div className="va-choose">
        {offerId && !stop ? (
          <Button
            review={preview.maximumCents}
            variant="primary"
            icon={command.pending ? 'loading' : undefined}
            disabled={command.pending || price.isPending}
            onClick={() => buy(found)}
          >
            {t(preview.schedule?.grid ? 'vaGridAllow' : 'vaBuyOnce', {
              amount: euro(preview.maximumCents, locale),
            })}
          </Button>
        ) : (
          <Button icon="refresh" disabled={price.isPending} onClick={again}>
            {t('vaPriceAgain')}
          </Button>
        )}
        <Button
          disabled={command.pending}
          onClick={() => {
            command.run(() => api.decline(), reload)
          }}
        >
          {t('vaRefuse')}
        </Button>
      </div>
      {owner && (
        <p className="sub">
          {t('vaMoreOften')}{' '}
          <Button
            variant="link"
            href={href('/org/einstellungen', agents)}
            onClick={() => go('/org/einstellungen', agents)}
          >
            {t('vaBudgetFit')}
          </Button>
        </p>
      )}
    </div>
  )
}

function Answered({ question }: { question: PurchaseApproval }) {
  const { t } = usePage()
  const { state, person, connection } = question
  const args = { program: connection.label, person: person ?? '' }
  const [title, text]: [Label, Label] =
    state === 'waiting_approval'
      ? ['vaNoBuyer', 'vaNoBuyerText']
      : state === 'accepted'
        ? ['vaBought', person ? 'vaBoughtText' : 'vaBoughtNow']
        : state === 'declined'
          ? ['vaRefused', person ? 'vaRefusedText' : 'vaNothingBought']
          : state === 'withdrawn'
            ? ['vaBuy_withdrawn', 'vaNothingBought']
            : ['vaBuy_expired', 'vaExpiredBuy']
  return (
    <State
      kind={state === 'accepted' ? 'success' : 'empty'}
      icon={state === 'accepted' ? 'done' : state === 'waiting_approval' ? 'clock' : 'close'}
      title={t(title)}
      description={t(text, args)}
    />
  )
}
