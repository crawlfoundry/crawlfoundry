import './business-profiles.css'
import { useRef, useState } from 'react'
import { Button, EmptyState, GhostTable, Loading, PageHeader, Select } from '@crawlfoundry/ui'
import { ListingKey, type ProfileBoard, type ProfileQuery } from '@crawlfoundry/contracts/evaluations'
import { MapsPlan } from './area-plan.tsx'
import { useAreaTabs } from './area-tabs.ts'
import {
  AddBusiness,
  ChooseRivals,
  LoadProfiles,
  type WantedProfiles,
} from './business-profile-load.tsx'
import { Comparison, NextSteps, RatingCard, Topics } from './business-profile-cards.tsx'
import { ProfileWindow, type ComparedStep } from './business-profile-window.tsx'
import type { Chosen, Saved } from './business-profiles-data.ts'
import { Reviews } from './business-reviews.tsx'
import { RequestError } from './api-response.ts'
import { usePage, type Search } from './context.ts'
import { useLocked } from './empty-state-owner.tsx'
import { dayText, useEvaluations, useReload } from './evaluations-api.ts'
import { OrderLines, useEvaluationOrders } from './evaluation-orders.tsx'
import { LoadProblem } from './evidence.tsx'
import { useSiteQuery } from './feature-state.tsx'

const kinds = ['local.profiles', 'local.reviews'] as const
const usualReviews = 50

type Window = { kind: 'load'; wanted: WantedProfiles } | { kind: 'rivals' } | { kind: 'add' }

// The own listing on Google Maps beside the neighbours, what to do next for it and its reviews.
export function BusinessProfiles() {
  const { t, site, search, go, path } = usePage()
  const api = useEvaluations()
  const reload = useReload()
  const tabs = useAreaTabs()
  const against = search.lpAgainst?.split(',').filter((key) => ListingKey.safeParse(key).success)
  const asked: ProfileQuery = {
    ...(search.lpBusiness && { business: search.lpBusiness }),
    ...(against?.length && { against }),
  }
  const query = useSiteQuery(['business-profiles', { part: 'board', ...asked }], (signal) =>
    api.profiles(asked, signal),
  )
  const watch = useEvaluationOrders(kinds, reload)
  const [open, setOpen] = useState<Window>()
  const { data } = query
  const chosen = data?.chosen ?? null
  const saved = data?.businesses.find(({ id }) => id === chosen?.id)
  const change = (patch: Partial<Search>) => go(path, { ...search, page: undefined, ...patch })
  const running = watch.running.length > 0
  // What stands in the view, with the reviews of the chosen one.
  const load = (ids = shownIds(data)) =>
    setOpen({ kind: 'load', wanted: { ids, reviews: chosen?.ours ? usualReviews : 0 } })
  const named = data?.businesses.filter(({ key }) => key !== null) ?? []
  return (
    <div className="stack kd-area lp">
      <PageHeader
        title={t('arTitle')}
        tabs={tabs}
        status={
          running ? (
            <span className="audit-live-line cr-bar pending" role="img" aria-label={t('evRuns')} />
          ) : undefined
        }
        context={
          chosen ? (
            <>
              {named.length > 1 && chosen.key && (
                <Select
                  className="select lp-business"
                  label={t('lpBusiness')}
                  value={chosen.key}
                  options={named.map((business) => ({
                    value: business.key ?? '',
                    label: labelOf(business, named),
                  }))}
                  change={(key) =>
                    change({
                      ...{ lpBusiness: key, lpAgainst: undefined },
                      ...{ lpShow: undefined, lpText: undefined },
                    })
                  }
                />
              )}
              {site.canStart && (
                <Button icon="refresh" onClick={() => load()}>
                  {t('lpRefresh')}
                </Button>
              )}
            </>
          ) : undefined
        }
        actions={<MapsPlan />}
      />
      {asked.business && query.error instanceof RequestError && query.error.code === 'not_found' ? (
        <EmptyState
          state="start"
          backdrop={
            <GhostTable label={t('lpCompare')} columns={[t('lpProperty'), t('lpBusiness')]} rows={8} />
          }
          title={t('lpGone')}
          action={
            <Button
              onClick={() =>
                change({
                  lpBusiness: undefined,
                  lpAgainst: undefined,
                  lpShow: undefined,
                  lpText: undefined,
                })
              }
            >
              {t('lpBack')}
            </Button>
          }
        />
      ) : query.isError ? (
        <LoadProblem query={query} />
      ) : !data ? (
        <Loading label={t('loading')} />
      ) : !chosen || chosen.measuredAt === null || !chosen.known ? (
        <>
          <Nothing
            chosen={chosen}
            running={running}
            pick={() => setOpen({ kind: 'add' })}
            load={() => load()}
          />
          {chosen?.reviews && (
            <div className="lp-bottom">
              <Reviews chosen={chosen} change={change} load={undefined} />
            </div>
          )}
        </>
      ) : (
        <Board
          data={data}
          chosen={chosen}
          change={change}
          choose={() => setOpen({ kind: 'rivals' })}
          load={
            site.canStart
              ? () => setOpen({ kind: 'load', wanted: { ids: [], reviews: usualReviews } })
              : undefined
          }
        />
      )}
      {chosen?.known && <ProfileDates chosen={chosen} />}
      <OrderLines watch={watch} />
      {open?.kind === 'add' && (
        <AddBusiness
          close={() => setOpen(chosen ? { kind: 'rivals' } : undefined)}
          added={(key) => {
            // The first one is the chosen one, every further one can be compared with it.
            reload()
            if (chosen) setOpen({ kind: 'rivals' })
            else {
              setOpen(undefined)
              change({ lpBusiness: key })
            }
          }}
        />
      )}
      {open?.kind === 'rivals' && data && chosen && (
        <ChooseRivals
          key={data.businesses.length}
          name={chosen.name}
          others={data.businesses.filter(({ id, key }) => id !== chosen.id && key !== null)}
          shown={data.against.map(({ id }) => id)}
          close={() => setOpen(undefined)}
          add={() => setOpen({ kind: 'add' })}
          take={(rivals) => {
            change({
              ...{ lpBusiness: chosen.key ?? undefined },
              lpAgainst: rivals.flatMap(({ key }) => key ?? []).join(',') || undefined,
            })
            const missing = rivals.filter(({ measuredAt }) => measuredAt === null)
            if (site.canStart && missing.length)
              setOpen({ kind: 'load', wanted: { ids: missing.map(({ id }) => id), reviews: 0 } })
            else setOpen(undefined)
          }}
        />
      )}
      {open?.kind === 'load' && data && saved && (
        <LoadProfiles
          wanted={open.wanted}
          businesses={data.businesses}
          chosen={saved}
          close={() => setOpen(undefined)}
          bought={watch.bought}
        />
      )}
    </div>
  )
}

function ProfileDates({ chosen }: { chosen: Chosen }) {
  const { t, locale } = usePage()
  const { measuredAt, votes, votesAt, ratingAt, reviews } = chosen
  if (measuredAt === null) return null
  return (
    <p className="sub lp-as-of">
      {t('lpAsOf', {
        date: dayText(measuredAt, locale),
        votes: votes === null ? '–' : t('lpCount', { count: votes }),
        stored: reviews?.stored ?? 0,
      })}
      {ratingAt &&
        ratingAt !== measuredAt &&
        ' ' + t('lpRatingDate', { date: dayText(ratingAt, locale) })}
      {votesAt && votesAt !== measuredAt && ' ' + t('lpVotesDate', { date: dayText(votesAt, locale) })}
    </p>
  )
}

const shownIds = (data: ProfileBoard | undefined) =>
  data?.chosen
    ? [
        data.chosen.id,
        ...(data.against.length ? data.against : data.businesses.slice(0, 5)).map(({ id }) => id),
      ].filter((id, i, all) => all.indexOf(id) === i)
    : []
// The address only tells apart what has the same name.
const labelOf = ({ name, address }: Saved, all: Saved[]) =>
  address && all.filter((other) => other.name === name).length > 1 ? name + ', ' + address : name

function Board({
  data,
  chosen,
  change,
  choose,
  load,
}: {
  data: ProfileBoard
  chosen: Chosen
  change: (patch: Partial<Search>) => void
  choose: () => void
  load: (() => void) | undefined
}) {
  const { search } = usePage()
  const reviews = useRef<HTMLDivElement>(null)
  const [step, compare] = useState<ComparedStep>()
  // What was asked for stands further down.
  const show = (patch: Partial<Search>) => {
    change(patch)
    reviews.current?.scrollIntoView({ block: 'nearest' })
  }
  return (
    <>
      <div className="lp-top">
        <RatingCard chosen={chosen} />
        <Comparison
          chosen={chosen}
          against={data.against}
          attributes={data.comparedAttributes}
          choose={choose}
        />
      </div>
      <div className="lp-middle">
        <NextSteps
          chosen={chosen}
          steps={data.steps}
          show={(which) => show({ lpShow: which === 'open' ? undefined : which, lpText: undefined })}
          compare={compare}
        />
        <Topics
          chosen={chosen}
          word={search.lpText}
          pick={
            chosen.reviews?.stored
              ? (word) =>
                  word
                    ? show({ lpShow: 'all', lpText: word })
                    : change({ lpShow: undefined, lpText: undefined })
              : undefined
          }
        />
      </div>
      <div ref={reviews} className="lp-bottom">
        <Reviews chosen={chosen} change={change} load={load} />
      </div>
      {step && <ProfileWindow {...{ step, data, chosen }} close={() => compare(undefined)} />}
    </>
  )
}

// No business yet, no values for it yet, or one that Google Maps does not know.
function Nothing({
  chosen,
  running,
  pick,
  load,
}: {
  chosen: Chosen | null
  running: boolean
  pick: () => void
  load: () => void
}) {
  const { t, site } = usePage()
  const lock = useLocked(!site.canStart && !running)
  const backdrop = (
    <GhostTable
      label={t('lpCompare')}
      columns={[t('lpProperty'), t('lpBusiness'), t('lpBusiness'), t('lpBusiness')]}
      rows={8}
    />
  )
  if (running)
    return (
      <EmptyState state="running" backdrop={backdrop} title={t('lpFirstRun')} note={t('evRunsHint')} />
    )
  const unknown = chosen !== null && chosen.measuredAt !== null
  return (
    <EmptyState
      state={site.canStart ? 'start' : 'locked'}
      backdrop={backdrop}
      title={!chosen ? t('lpEmpty') : t(unknown ? 'lpUnknown' : 'lpNotLoaded', { name: chosen.name })}
      note={unknown ? t('lpUnknownHint') : undefined}
      ask={lock.ask}
      action={
        !site.canStart ? undefined : chosen && !unknown ? (
          <Button variant="primary" icon="download" onClick={load}>
            {t('lpLoadProfiles')}
          </Button>
        ) : (
          <Button variant="primary" icon="place" onClick={pick}>
            {t('lpPickFirst')}
          </Button>
        )
      }
    />
  )
}
