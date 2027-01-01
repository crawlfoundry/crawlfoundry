import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  comparedLimit,
  type ListingFacts,
  type ListingGap,
  type ListingStep,
  type ProfilesOrder,
  type ReviewsInput,
  type ReviewsOrder,
} from '@crawlfoundry/contracts/agent/local-profiles'
import { belongsTo, listingKey } from '@crawlfoundry/contracts/documents'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import {
  businessDetails as store,
  keywordDiscovery,
  localBusinesses,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import type { DataWish } from './data-orders.ts'
import { listingSteps } from './listing-steps.ts'
import { moduleQuery } from './modules.ts'
import type { BusinessRequest } from './providers/dataforseo-business.ts'
import { products } from './providers/dataforseo-products.ts'

// The listing of a saved business on Google Maps and its reviews. The business itself stays in
// local-businesses.ts, here are only measurements of it.

const day = 86400000
// Opening hours and reviews change from day to day, so a week is the most.
export const listingLasts = 7 * day

// What the plan of a purchase says beside its requests, one business for each of them.
export const BusinessPlan = z.object({
  market: z.string(),
  language: z.string(),
  businesses: z.array(z.uuid()),
  // Reviews of each. 0 for the listing alone.
  asked: z.int().nonnegative(),
})
type Order = ProfilesOrder
const kinds = {
  profile: { order: 'business_profiles', item: 'business_profile' },
  reviews: { order: 'business_reviews', item: 'business_reviews' },
} as const

function wish(kind: store.MeasureKind, { businessIds, market, language, fresh }: Order, asked: number) {
  const { order, item } = kinds[kind]
  const look: DataWish['look'] = async (tx, s, now) => {
    const saved = new Map((await localBusinesses.read(tx, s)).items.map((entry) => [entry.id, entry]))
    const wanted = businessIds.map((id) => {
      const found = saved.get(id)
      if (!found) throw new Fault('not_found')
      return found
    })
    const open = await keywordDiscovery.openPlans(tx, s, order, BusinessPlan)
    const running = open.filter(
      ({ plan }) =>
        plan.market === market &&
        plan.language === language &&
        plan.asked >= asked &&
        plan.businesses.some((id) => wanted.some((business) => business.id === id)),
    )
    const place = { market, language, businesses: businessIds, since: now - listingLasts }
    const current = fresh
      ? new Map<string, number>()
      : await store.current(tx, s, { ...place, kind, asked })
    const onWay = new Set(running.flatMap(({ plan }) => plan.businesses))
    const left = wanted.filter(({ id }) => !current.has(id) && !onWay.has(id))
    const requests = left.map(({ cid, placeId }): BusinessRequest => {
      // The CID decides. A Place ID can change.
      const place = cid === null ? { placeId: placeId! } : { cid }
      return kind === 'profile'
        ? { product: 'businessProfile', place }
        : { product: 'businessReviews', place, depth: asked }
    })
    // Reviews are charged for every ten.
    const each = kind === 'profile' ? 1 : asked / 10
    const unitPrice = products[kind === 'profile' ? 'businessProfile' : 'businessReviews'].baseUsd
    return {
      running: running.map(({ id }) => id),
      times: [...current.values()],
      missing: left.length
        ? {
            requests,
            lines: [{ item, quantity: left.length * each, unitPrice, fee: null }],
            plan: { businesses: left.map(({ id }) => id), asked, subject: left[0]?.name },
          }
        : null,
    }
  }
  return { kind: order, market, language, look }
}
export const profilesWish = (order: ProfilesOrder): DataWish => wish('profile', order, 0)
export const reviewsWish = ({ reviews, ...order }: ReviewsOrder): DataWish =>
  wish('reviews', order, reviews)

const isWithheld = async (tx: Tx) =>
  (await keywordDiscovery.withheldParts(tx)).includes('businessProfiles')
const enoughPhotos = 10
function gapsOf(facts: ListingFacts): ListingGap[] {
  const gaps: Record<ListingGap, boolean> = {
    not_claimed: facts.claimed === false,
    no_description: !facts.description,
    no_website: !facts.website,
    no_phone: !facts.phone,
    no_hours: !facts.hours.length,
    few_photos: facts.photos !== null && facts.photos < enoughPhotos,
    one_category: facts.categories.length < 2,
  }
  return (Object.keys(gaps) as ListingGap[]).filter((gap) => gaps[gap])
}
const starsOf = (stars: number[] | null) =>
  stars && { 1: stars[0]!, 2: stars[1]!, 3: stars[2]!, 4: stars[3]!, 5: stars[4]! }

const courseLength = 24
const own = <T>() => z.custom<T>()
type Business = { id: string; name: string }
export type BusinessListing = {
  business: Business & { address: string | null; key: string | null }
  // Its website is the one of this site.
  own: boolean
  listing: (store.StoredListing & { gaps: ListingGap[]; votesByStar: ReturnType<typeof starsOf> }) | null
  withheld: boolean
}
const opened = (listing: store.StoredListing | undefined) =>
  listing
    ? {
        ...listing,
        gaps: listing.facts ? gapsOf(listing.facts) : [],
        votesByStar: starsOf(listing.stars),
      }
    : null

export function businessProfile(db: Database, actor: Principal, site: WorkspaceId, id: string) {
  const Found = own<
    Pick<BusinessListing, 'listing' | 'withheld'> & {
      business: Business
      history: Awaited<ReturnType<typeof store.course>>
      reviews: Awaited<ReturnType<typeof store.summary>>
    }
  >()
  return moduleQuery('keywords', db, actor, site, Found, async (tx, s) => {
    const business = (await localBusinesses.read(tx, s)).items.find((entry) => entry.id === id)
    if (!business) throw new Fault('not_found')
    const [listing] = await store.listings(tx, s, id)
    return {
      business: { id: business.id, name: business.name },
      listing: opened(listing),
      history: await store.course(tx, s, id, courseLength),
      reviews: await store.summary(tx, s, id),
      withheld: !listing && (await isWithheld(tx)),
    }
  })
}
function isOwn({ domain }: Scope, listing: store.StoredListing | undefined) {
  const website = listing?.facts?.website
  const url = website ? URL.parse(website) : null
  return url !== null && belongsTo(url.hostname, marketDomain(domain))
}
async function everyListing(tx: Tx, s: Scope): Promise<BusinessListing[]> {
  const listings = new Map((await store.listings(tx, s, null)).map((row) => [row.business, row]))
  const withheld = !listings.size && (await isWithheld(tx))
  return (await localBusinesses.read(tx, s)).items.map(({ id, name, address, ...identity }) => ({
    business: { id, name, address, key: listingKey(identity) },
    ...{ own: isOwn(s, listings.get(id)), listing: opened(listings.get(id)), withheld },
  }))
}
// Every saved business with its newest listing, the own ones beside the others.
export function businessProfiles(db: Database, actor: Principal, site: WorkspaceId) {
  return moduleQuery('keywords', db, actor, site, own<BusinessListing[]>(), everyListing)
}

export type BusinessBoard = {
  all: BusinessListing[]
  // Null without a saved business.
  chosen: BusinessListing | null
  against: BusinessListing[]
  steps: ListingStep[]
  history: Awaited<ReturnType<typeof store.course>>
  reviews: Awaited<ReturnType<typeof store.summary>>
}
type Which = (row: BusinessListing) => boolean
const votesOf = ({ listing }: BusinessListing) => listing?.votes ?? -1
const mostVotes = (rows: BusinessListing[]) => rows.toSorted((a, b) => votesOf(b) - votesOf(a))
// One business beside up to four others and what to do next for it. Without a choice the own
// business comes first and the most reviewed ones stand beside it.
export function businessBoard(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  { chosen: isChosen, against: isRival }: { chosen?: Which; against?: Which },
) {
  return moduleQuery('keywords', db, actor, site, own<BusinessBoard>(), async (tx, s) => {
    const all = await everyListing(tx, s)
    const usual = mostVotes(all.filter((row) => row.own))[0] ?? all[0]
    const chosen = (isChosen ? all.find(isChosen) : usual) ?? null
    if (isChosen && !chosen) throw new Fault('not_found')
    if (!chosen) return { all, chosen, against: [], steps: [], history: [], reviews: null }
    const others = all.filter((row) => row !== chosen)
    // Another branch of the own company is no competitor.
    const strangers = others.filter((row) => !row.own && row.listing?.facts)
    const against = (isRival ? others.filter(isRival) : mostVotes(strangers)).slice(0, comparedLimit)
    const { id } = chosen.business
    const reviews = await store.summary(tx, s, id)
    const measured = ({ listing }: BusinessListing) => ({
      ...{ facts: listing?.facts ?? null, votes: listing?.votes ?? null },
    })
    return {
      ...{ all, chosen, against, reviews },
      steps: listingSteps(measured(chosen), against.map(measured), reviews),
      history: await store.course(tx, s, id, courseLength),
    }
  })
}
export type BusinessReview = store.ReviewRow & { name: string }
export function businessReviews(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  { sort, ...filter }: ReviewsInput,
  range: { limit: number; offset: number },
) {
  const Found = own<{ total: number; rows: BusinessReview[]; withheld: boolean; measured: boolean }>()
  return moduleQuery('keywords', db, actor, site, Found, async (tx, s) => {
    const names = new Map(
      (await localBusinesses.read(tx, s)).items.map(({ id, name }) => [id as string, name]),
    )
    if (filter.businessId && !names.has(filter.businessId)) throw new Fault('not_found')
    const result = await store.reviews(tx, s, filter, { ...range, ...(sort && { sort }) })
    const { total, rows, measured } = result
    return {
      total,
      measured,
      rows: rows.map((row) => ({ ...row, name: names.get(row.business) ?? '' })),
      withheld: !total && (await isWithheld(tx)),
    }
  })
}
