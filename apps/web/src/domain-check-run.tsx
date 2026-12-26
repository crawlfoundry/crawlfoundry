// One check: running, ended without data or with its result.
import { useEffect, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import {
  CheckRequest,
  partCents,
  placeOf,
  roundUp,
  type CheckEntry,
  type CheckTerms,
} from '@crawlfoundry/contracts/domain-checks'
import type { Organization } from '@crawlfoundry/contracts/organization'
import { Button, EmptyState, Loading, Panel } from '@crawlfoundry/ui'
import {
  draftOf,
  estimate,
  leadOf,
  linkAmounts,
  placeLabel,
  progressOf,
  reasonLabel,
  requestOf,
} from './checks-data.ts'
import {
  AdoptDialog,
  day,
  MoreDialog,
  OfferDialog,
  RemoveDialog,
  useAdoption,
  usePartName,
} from './checks-dialogs.tsx'
import { useCheckList, useCheckResult, useChecksApi, useCheckTerms } from './checks-query.ts'
import { useSessionPage } from './context.ts'
import { CheckResultView } from './domain-check-result.tsx'
import { LoadProblem } from './evidence.tsx'
import { useCommand } from './feature-state.tsx'
import { euro } from './order-money.tsx'
import { PromptTracking } from './prompt-tracking.tsx'
import {
  Price,
  type Area,
  useCheckClients,
  useOwnSites,
  type Form,
  Lead,
  LeadAnswer,
  usePurchase,
} from './domain-check-form.tsx'
import { useBackdrop, Earlier } from './domain-check-states.tsx'

type Shown = {
  entry: CheckEntry
  team: Organization
  area: Area
  ask?: ((question: string) => void) | undefined
}

// One check: running, ended without data or with its result.
export function Check(props: Shown) {
  const { entry, team } = props
  const { t } = useSessionPage()
  const terms = useCheckTerms(team, entry.kind)
  const queries = useQueryClient()
  // The balance in the header changes once the check ends.
  useEffect(() => {
    if (entry.state === 'running') return
    queries.invalidateQueries({ queryKey: ['available'] }).catch(() => undefined)
  }, [entry.state, queries])
  if (entry.state === 'running') return <Running {...props} />
  if (terms.isError) return <LoadProblem query={terms} />
  if (!terms.data) return <Loading label={t('loading')} />
  return <Ended {...props} terms={terms.data} />
}

// The other checks stay in reach while one runs or after it failed.
function Others({ entry, team, area }: Shown) {
  const [page, turn] = useState(1)
  const { data } = useCheckList(team, entry.kind, page, area.site?.workspaceId ?? null)
  return data && data.total > 1 ? (
    <Earlier kind={entry.kind} list={data} {...{ area, page, turn }} />
  ) : null
}

function Running(props: Shown) {
  const { entry, team } = props
  const { t, locale } = useSessionPage()
  const backdrop = useBackdrop(entry.kind)
  const partName = usePartName()
  const service = useChecksApi(team)
  const queries = useQueryClient()
  const command = useCommand('check-stop')
  const { done, total, module } = progressOf(entry)
  const spent = entry.cost?.spentCents
  const stop = () =>
    command.run(
      () => service.stop(entry.number),
      () => {
        queries.invalidateQueries({ queryKey: ['checks'] }).catch(() => undefined)
      },
    )
  return (
    <>
      <EmptyState
        tool
        state="running"
        backdrop={backdrop}
        title={entry.kind === 'prompt' ? t('ckBusyQuestion') : t('ckBusy', { name: leadOf(entry) })}
        progress={{
          done,
          total,
          label: partName(module),
          ...(spent && { eta: t('ckSpent', { price: euro(spent, locale) }) }),
        }}
        cancel={
          entry.manages || entry.own ? (
            <Button variant="link" disabled={command.pending} onClick={stop}>
              {t('ckStop')}
            </Button>
          ) : undefined
        }
        fine={t('ckLeave')}
      />
      {command.problem}
      <Others {...props} />
    </>
  )
}

function Ended(props: Shown & { terms: CheckTerms }) {
  const { entry, team, area, terms, ask } = props
  const { t, locale } = useSessionPage()
  const backdrop = useBackdrop(entry.kind)
  const sites = useOwnSites(team)
  const clients = useCheckClients(team, area)
  const { kind, modules } = entry
  const [draft, setDraft] = useState(() => draftOf(entry))
  const [tried, setTried] = useState(false)
  const form: Form = {
    kind,
    sites,
    clients,
    draft,
    change: (part) => {
      setDraft((before) => ({ ...before, ...part }))
      setTried(false)
    },
    terms,
    tried,
  }
  const { start, dialog } = usePurchase(form, team, area, setTried)
  const buys = terms.mayBuy && terms.blocked === null
  const again = buys && <Lead form={form} submit={start} label="ckAgain" primary={false} />
  if (modules && Object.keys(modules).length)
    return (
      <>
        <Result
          {...{ entry, team, area, terms, ask, buys }}
          again={
            <>
              {again}
              {dialog}
            </>
          }
          answer={<LeadAnswer form={form} />}
          modules={modules}
        />
      </>
    )
  const stopped = entry.state === 'cancelled'
  const spent = entry.cost?.spentCents
  const reference = 'checks/' + entry.number
  return (
    <>
      <EmptyState
        tool
        state={stopped ? 'empty' : 'failed'}
        backdrop={backdrop}
        title={t(stopped ? 'ckStoppedTitle' : 'ckFailedTitle')}
        note={stopped ? undefined : t(reasonLabel(entry.reason))}
        action={
          buys ? (
            <Button variant="primary" onClick={start}>
              {t('ckRetry')}
              <Price cents={estimate(terms.prices, kind, draft)} />
            </Button>
          ) : undefined
        }
        fine={
          spent === undefined
            ? undefined
            : spent
              ? t('ckCharged', { price: euro(spent, locale) })
              : t('esNothingCharged')
        }
        reference={
          stopped
            ? undefined
            : {
                text: t('fvReference', { id: reference }),
                value: reference,
                copyLabel: t('fvCopyReference'),
              }
        }
      />
      <div className="dc-back">
        <Button variant="link" icon="left" onClick={area.back}>
          {t('ckAll')}
        </Button>
      </div>
      {dialog}
    </>
  )
}

// How far a check of links got and what else can be loaded for it.
function linkState(entry: CheckEntry, modules: NonNullable<CheckEntry['modules']>) {
  const held = modules.links ?? modules.referrers
  const have = held?.rows ?? 0
  const total = held?.total ?? have
  const asked = entry.wanted.find((item) => item.module === (modules.links ? 'links' : 'referrers'))
  const request = (list: CheckEntry['wanted']) =>
    CheckRequest.safeParse({
      check: {
        kind: 'links',
        domain: entry.domain,
        modules: list.map(({ module, rows }) => ({ module, rows })),
      },
      extends: entry.number,
    }).data
  return {
    have,
    // What the supplier has, never more than was asked for.
    goal: Math.min(held?.total ?? Infinity, asked?.rows ?? 0),
    longer: total > have && have < (linkAmounts.at(-1) ?? 0),
    wanted: request(entry.wanted),
    lost:
      entry.kind === 'links' && !modules.lostLinks
        ? request([{ module: 'lostLinks', rows: 1000 }])
        : undefined,
  }
}

function Result({
  entry,
  team,
  area,
  terms,
  ask,
  buys,
  again,
  answer,
  modules,
}: Shown & {
  terms: CheckTerms
  buys: boolean
  again: ReactNode
  answer: ReactNode
  modules: NonNullable<CheckEntry['modules']>
}) {
  const { t, locale, data } = useSessionPage()
  const [open, setOpen] = useState<'more' | 'adopt' | 'remove' | 'rest' | 'lost'>()
  const backdrop = useBackdrop(entry.kind)
  const { result, gone, loadingRest, failed } = useCheckResult(team, entry)
  const { kind, domain } = entry
  const close = () => setOpen(undefined)
  const spent = entry.cost?.spentCents
  const asked = draftOf(entry)
  const adoptable = useAdoption(entry, team).ways.length > 0

  const partial = entry.state !== 'complete'
  const { have, goal, longer, lost, wanted } = linkState(entry, modules)
  const rest =
    kind === 'links' ? wanted : requestOf(kind, asked, locale, data.sites, area.site?.workspaceId)
  const place = placeOf(entry.market)
  const days = Object.values(modules).map((part) => part.day)
  const date = day(days.toSorted().at(-1) ?? '', locale)
  const stand = loadingRest
    ? t('ckLoadingRest')
    : kind === 'links'
      ? t(longer ? 'ckStandLinksPart' : 'ckStandLinks', { date })
      : kind === 'mentions'
        ? t('ckStandMentions', { date, topic: asked.topic, place: placeLabel(entry, locale) })
        : t('ckStandLive', { date, place: placeLabel(entry, locale) })
  const view = (track?: (() => void) | 'done') =>
    result && (
      <CheckResultView
        result={result}
        actions={{
          ...(kind === 'links' && {
            ...(buys &&
              longer &&
              !partial && {
                more: <Button onClick={() => setOpen('more')}>{t('ckMore')}</Button>,
              }),
            ...(buys &&
              lost && {
                checkLost: (
                  <Button onClick={() => setOpen('lost')}>
                    {t('ckCheckLost')}
                    <Price cents={roundUp(partCents(terms.prices, 'lostLinks', 1000))} />
                  </Button>
                ),
              }),
          }),
          ...(ask && { ask }),
          // One main step at a time: a missing part comes first.
          ...(track && !partial && { track }),
        }}
      />
    )
  return (
    <>
      <Panel className="dc-query">
        <div className="dc-back">
          <Button variant="link" icon="left" onClick={area.back}>
            {t('ckAll')}
          </Button>
          {entry.manages && (
            <Button
              variant="ghost"
              className="icon-only"
              icon="trash"
              aria-label={t('ckRemove')}
              title={t('ckRemove')}
              onClick={() => setOpen('remove')}
            />
          )}
        </div>
        <div className="dc-result-row">
          {again}
          {adoptable && (
            <Button variant={partial ? 'plain' : 'primary'} onClick={() => setOpen('adopt')}>
              {t('ckAdopt')}
            </Button>
          )}
        </div>
        {answer}
      </Panel>
      {partial && (
        <Panel>
          <div className="dc-verdict">
            <div role="status">
              <h2>
                {have < goal
                  ? t('ckPartLinks', {
                      part: have.toLocaleString(locale),
                      count: goal.toLocaleString(locale),
                    })
                  : t('ckPartMissing')}
              </h2>
              {spent !== undefined && <p>{t('ckPartNote', { price: euro(spent, locale) })}</p>}
            </div>
            {buys && rest && (
              <Button variant="primary" onClick={() => setOpen('rest')}>
                {t('ckRest')}
              </Button>
            )}
          </div>
        </Panel>
      )}
      {failed && <LoadProblem query={failed} />}
      {result === undefined && !failed && <Loading label={t('loading')} />}
      {result === null && (
        <EmptyState tool state="empty" backdrop={backdrop} title={t('ckGone')} note={t('ckGoneNote')} />
      )}
      {kind === 'prompt' && place ? (
        <PromptTracking
          asked={{ question: leadOf(entry), brand: asked.brandName, ...place }}
          domain={domain}
          tied={!!area.site}
        >
          {view}
        </PromptTracking>
      ) : (
        view()
      )}
      {result && (
        <p className="dc-stand" role="status">
          {stand}
          {gone && ' ' + t('ckGoneNote')}
        </p>
      )}
      {open === 'more' && <MoreDialog {...{ entry, team, terms, have, close }} open={area.open} />}
      {open === 'remove' && <RemoveDialog {...{ entry, team, close }} removed={area.back} />}
      {open === 'adopt' && domain && (
        <AdoptDialog {...{ entry, domain, team, close }} stored={!!result && !gone} />
      )}
      {open === 'rest' && rest && (
        <OfferDialog title={t('ckRest')} request={rest} {...{ team, terms, close }} open={area.open} />
      )}
      {open === 'lost' && lost && (
        <OfferDialog
          title={t('ckCheckLost')}
          request={lost}
          {...{ team, terms, close }}
          open={area.open}
        />
      )}
    </>
  )
}
