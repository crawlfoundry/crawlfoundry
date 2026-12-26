import { createHash, randomUUID } from 'node:crypto'
import type { Client } from 'pg'
import type { ListingFacts } from '@crawlfoundry/contracts/agent/local-profiles'

export type StoredBusiness = {
  name: string
  cid: string
  address?: string
  // Days ago with the rating of that day, the newest first. Without one nothing was loaded.
  measured?: readonly (readonly [days: number, rating: number])[]
  votes?: number
  // One to five stars.
  stars?: readonly number[]
  facts?: Partial<ListingFacts>
  reviews?: readonly {
    days: number
    rating: number
    text?: string
    answer?: string
  }[]
}
const week = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'] as const
export const openOn = (days: number): ListingFacts['hours'] =>
  week.slice(0, days).map((day) => ({ day, open: '09:00', close: '18:00' }))
const usual: ListingFacts = {
  ...{ title: 'Garten', description: 'Pflanzen und Beete.', category: 'Gartencenter' },
  ...{ categories: ['Gartencenter', 'Gärtnerei'], address: null, phone: '+49 40 1234' },
  ...{ website: null, photos: 120, claimed: true, status: 'open', priceLevel: null },
  ...{ hours: openOn(6), attributes: [], topics: [] },
}
const day = 86_400_000
// A saved business with its listing and its reviews, as purchases store them.
export async function storeBusiness(
  admin: Client,
  workspace: string,
  { name, cid, address, measured = [], votes, stars, facts, reviews }: StoredBusiness,
) {
  const id = randomUUID()
  const now = Date.now()
  await admin.query(
    `INSERT INTO data.local_business(id,workspace_id,cid,name,address,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$6)`,
    [id, workspace, cid, name, address ?? null, now],
  )
  const measure = async (kind: 'profile' | 'reviews', at: number, rating: number, received = 0) => {
    const { rows } = await admin.query<{ id: string }>(
      `INSERT INTO data.business_measure(workspace_id,business_id,order_id,kind,market,language,measured_at,asked,received,rating,votes,stars,facts)
       VALUES($1,$2,$3,$4,'DE','de',$5,$6,$6,$7,$8,$9,$10) RETURNING id`,
      [
        ...[workspace, id, randomUUID(), kind, at, received, rating, votes ?? 100],
        ...(kind === 'profile'
          ? [stars ?? null, JSON.stringify({ ...usual, title: name, ...facts })]
          : [null, null]),
      ],
    )
    return rows[0]?.id
  }
  for (const [days, rating] of measured) await measure('profile', now - days * day - 60_000, rating)
  if (!reviews) return id
  const from = await measure('reviews', now - 30_000, measured[0]?.[1] ?? 4, reviews.length)
  for (const [i, { days, rating, text, answer }] of reviews.entries()) {
    const at = now - days * day
    await admin.query(
      `INSERT INTO data.business_review(workspace_id,business_id,measure_id,digest,written_at,rating,body,language,photos,answer,answered_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,'de',0,$8,$9)`,
      [
        ...[workspace, id, from, createHash('sha256').update(`${id}${i}`).digest(), at, rating],
        ...[text ?? null, answer ?? null, answer ? at + day / 2 : null],
      ],
    )
  }
  return id
}
