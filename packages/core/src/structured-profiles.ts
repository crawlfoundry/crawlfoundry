import { z } from 'zod'
import {
  supportedProfiles as profiles,
  type FieldChecks,
  type FieldHint,
  type StructuredType,
} from '@crawlfoundry/contracts/evidence'

type Item = Record<string, unknown>
export type ProfileNode = {
  item: Item
  types: StructuredType[] | null
  schema: boolean
  block: number | undefined
}
type Entity = {
  data: Item
  classes: Set<StructuredType>
  typed: boolean
  virtual: boolean
  certain: boolean
  named: boolean
}
const day = z.iso.date()
const timestamp = z.iso.datetime({ offset: true, local: true })
const deferred = new Error('Unresolved JSON-LD')
function object(item: unknown): item is Item {
  return !!item && typeof item === 'object' && !Array.isArray(item)
}
function date(value: unknown, time = false) {
  return (
    typeof value === 'string' &&
    value.length <= 64 &&
    ((!time && day.safeParse(value).success) || timestamp.safeParse(value).success)
  )
}
function money(value: unknown) {
  return typeof value === 'number'
    ? Number.isFinite(value) && value >= 0
    : typeof value === 'string' && value.length <= 64 && /^\d+(?:\.\d+)?$/u.test(value.trim())
}
const currencies = new Set(Intl.supportedValuesOf('currency'))
function currency(value: unknown) {
  return typeof value === 'string' && value.length <= 16 && currencies.has(value.trim())
}
function property(item: unknown, key: string): unknown {
  return object(item) && Object.hasOwn(item, key) ? item[key] : undefined
}

// Merge only explicitly declared local IDs. A conflicting definition or a
// reference without a local description makes a check inconclusive. The map
// exists for one HTML document and is discarded before creating observations.
export function identify(nodes: ProfileNode[]) {
  const refs = new Map<string, Entity>()
  const index = new Map<Item, Entity>()
  for (const { item, types, schema } of nodes) {
    const id = item['@id']
    const named = typeof id === 'string' && id.length > 0 && id.length <= 512
    const group: Entity = (named && refs.get(id)) || {
      data: Object.create(null) as Item,
      classes: new Set(),
      typed: false,
      virtual: false,
      certain: true,
      named,
    }
    if (!schema || (id !== undefined && !named)) group.certain = false
    group.typed ||= types !== null
    const raw = item['@type']
    group.virtual ||= (Array.isArray(raw) ? raw : [raw]).some(
      (type: unknown) =>
        typeof type === 'string' && /^(?:https?:\/\/schema\.org\/|schema:)?VirtualLocation$/u.test(type),
    )
    for (const name of types ?? []) group.classes.add(name)
    for (const [key, value] of Object.entries(item)) {
      if (key.startsWith('@')) continue
      if (Object.hasOwn(group.data, key) && group.data[key] !== value) group.certain = false
      group.data[key] = value
    }
    if (named) refs.set(id, group)
    index.set(item, group)
  }
  return index
}

export function fieldChecks(index: Map<Item, Entity>, incomplete: boolean): FieldChecks | undefined {
  const result: FieldChecks = { version: 1, checked: 0, limited: 0, affected: 0, hints: {} }
  // Bound repeated visits even when many products reference the same offers.
  let remaining = 32768
  function consume(value: unknown) {
    remaining -= 1 + (typeof value === 'string' ? Math.ceil(value.length / 128) : 0)
    if (remaining < 0) throw deferred
  }
  function text(value: unknown) {
    consume(value)
    return typeof value === 'string' && value.trim().length > 0
  }
  let root: Item | undefined
  const populated = new WeakMap<object, boolean>()
  function described(item: Item) {
    const recorded = populated.get(item)
    if (recorded !== undefined) return recorded
    const complete = Object.keys(item).length > 0
    populated.set(item, complete)
    return complete
  }
  function read(value: unknown) {
    consume(value)
    if (!object(value)) return value
    const group = index.get(value)
    if (
      !group?.certain ||
      group.data === root ||
      (group.named && (incomplete || !described(group.data)))
    )
      throw deferred
    return group.data
  }
  function list(value: unknown): unknown[] {
    return value == null ? [] : Array.isArray(value) ? (value as unknown[]) : [value]
  }
  function named(value: unknown) {
    let uncertain = false
    for (const entry of list(value)) {
      consume(entry)
      const name = object(entry) ? entry['@value'] : entry
      if (object(entry) && !index.get(entry)?.certain) uncertain = true
      else if (typeof name === 'string') {
        if (text(name)) return true
      } else uncertain = true
    }
    if (uncertain) throw deferred
    return false
  }
  function some(value: unknown, test: (raw: unknown) => boolean) {
    let uncertain = false
    for (const raw of list(value)) {
      try {
        if (test(raw)) return true
      } catch (error) {
        if (error !== deferred || remaining < 0) throw error
        uncertain = true
      }
    }
    if (uncertain) throw deferred
    return false
  }
  function url(value: unknown, relative = false) {
    consume(value)
    if (typeof value !== 'string' || value.length > 2048 || !value || /[\s\p{Cc}\\]/u.test(value))
      return false
    const path = relative && /^(?:\.{0,2}\/|[^:/?#]+\/|[^?#]+\.[a-z0-9]{2,5}(?:[?#]|$))/iu.test(value)
    if (!/^https?:\/\//iu.test(value)) {
      if (/^[a-z][a-z0-9+.-]*:/iu.test(value) || !relative) return false
      if (!path) throw deferred
    }
    const target = URL.parse(value, relative ? 'https://audit.example/' : undefined)
    return !!target && /^https?:$/u.test(target.protocol) && !target.username && !target.password
  }
  function image(value: unknown) {
    return some(value, (raw) => {
      const resolved = read(raw)
      if (!object(resolved)) return url(resolved, true)
      if (object(raw)) {
        const entity = index.get(raw)
        if (entity?.typed && !entity.classes.has('ImageObject')) return false
      }
      return url(resolved.url, true) || url(resolved.contentUrl, true)
    })
  }
  function address(value: unknown) {
    return some(value, (raw) => {
      const entry = read(raw)
      if (typeof entry === 'string') throw deferred
      return object(entry) && named(entry.streetAddress) && named(entry.addressLocality)
    })
  }
  function location(value: unknown) {
    return some(value, (raw) => {
      const entry = read(raw)
      if (typeof entry === 'string') throw deferred
      if (!object(raw) || !object(entry)) return false
      if (index.get(raw)?.virtual) return url(entry.url)
      return named(entry.name) && address(entry.address)
    })
  }
  function rating(value: unknown) {
    const score = read(value)
    return object(score) && ratingValues(score)
  }
  function ratingValues(score: Item) {
    const { ratingValue, worstRating = 1, bestRating = 5 } = score
    if (!money(worstRating) || !money(bestRating) || Number(bestRating) <= Number(worstRating))
      return false
    if (typeof ratingValue === 'string' && ratingValue.length <= 64) {
      const scale = /^(\d+(?:\.\d+)?)\s*(?:%|\/\s*(\d+(?:\.\d+)?))$/.exec(ratingValue.trim())
      if (scale) {
        const maximum = Number(scale[2] ?? 100)
        return maximum > 0 && Number(scale[1]) <= maximum
      }
    }
    return (
      money(ratingValue) &&
      Number(ratingValue) >= Number(worstRating) &&
      Number(ratingValue) <= Number(bestRating)
    )
  }
  function reviewed(data: Item) {
    return some([data.review, data.aggregateRating], (value) => {
      if (value === data.review)
        return some(value, (raw) => {
          const review = read(raw)
          if (!object(review) || !rating(review.reviewRating)) return false
          const author = read(review.author)
          return named(object(author) ? author.name : author)
        })
      return some(value, (raw) => {
        const score = read(raw)
        if (!object(score) || !ratingValues(score)) return false
        return [score.ratingCount, score.reviewCount].some(
          (count) => money(count) && Number.isSafeInteger(Number(count)) && Number(count) > 0,
        )
      })
    })
  }
  const offersChecked = new WeakMap<Item, Set<FieldHint>>()
  function inspectOffer(value: unknown, hints: Set<FieldHint>) {
    const offer = read(value)
    if (!object(offer)) throw deferred
    const cached = offersChecked.get(offer)
    if (cached) {
      for (const hint of cached) hints.add(hint)
      return
    }
    const checks = new Set<FieldHint>()
    let limited = false
    if (object(value) && index.get(value)?.classes.has('AggregateOffer')) {
      if (
        !money(offer.lowPrice) ||
        (offer.highPrice !== undefined &&
          (!money(offer.highPrice) || Number(offer.highPrice) < Number(offer.lowPrice)))
      )
        checks.add('Product.offers.price')
      if (!currency(offer.priceCurrency)) checks.add('Product.offers.priceCurrency')
    } else {
      let priced = false
      for (const raw of offer.price == null ? list(offer.priceSpecification) : [offer]) {
        try {
          const entry = raw === offer ? offer : read(raw)
          if (!money(property(entry, 'price'))) continue
          priced = true
          if (!currency(property(entry, 'priceCurrency'))) checks.add('Product.offers.priceCurrency')
        } catch (error) {
          if (error !== deferred) throw error
          limited = true
          if (remaining < 0) break
        }
      }
      if (!priced && !limited) checks.add('Product.offers.price')
    }
    for (const hint of checks) hints.add(hint)
    if (limited) throw deferred
    offersChecked.set(offer, checks)
  }
  function inspectTrail(value: unknown, hints: Set<FieldHint>) {
    const entries = list(value)
    if (entries.length < 2) hints.add('BreadcrumbList.itemListElement')
    const seen = new Set<number>()
    const missing: number[] = []
    for (const raw of entries) {
      const item = read(raw)
      const position = property(item, 'position')
      const n =
        typeof position === 'string' && position.length <= 16 && /^\d+$/u.test(position)
          ? Number(position)
          : position
      if (
        typeof n !== 'number' ||
        !Number.isSafeInteger(n) ||
        n <= 0 ||
        n > entries.length ||
        seen.has(n)
      )
        hints.add('BreadcrumbList.position')
      else seen.add(n)
      const target = property(item, 'item')
      const url = text(target) || text(property(target, '@id')) || text(property(target, 'url'))
      if (!url && typeof n === 'number') missing.push(n)
      if (!named(property(item, 'name')) && !named(property(read(target), 'name')))
        hints.add('BreadcrumbList.name')
    }
    if (seen.size === entries.length && missing.some((n) => n !== entries.length))
      hints.add('BreadcrumbList.item')
  }
  function inspectProduct(data: Item, hints: Set<FieldHint>) {
    let limited = false
    const offers = list(data.offers)
    if (!offers.length && !reviewed(data)) hints.add('Product.offers')
    for (const offer of offers) {
      try {
        inspectOffer(offer, hints)
      } catch (error) {
        if (error !== deferred) throw error
        limited = true
        if (remaining < 0) break
      }
    }
    return limited
  }

  function inspectProfile(entity: Entity, profile: (typeof profiles)[number], hints: Set<FieldHint>) {
    const { data } = entity
    if (!entity.certain || (entity.named && (incomplete || !described(data)))) return 'limited'
    try {
      if (profile !== 'BreadcrumbList' && !named(data.name)) hints.add(`${profile}.name`)
      switch (profile) {
        case 'Product':
          return inspectProduct(data, hints) ? 'limited' : 'checked'
        case 'BreadcrumbList':
          inspectTrail(data.itemListElement, hints)
          break
        case 'Event':
          if (!date(data.startDate)) hints.add('Event.startDate')
          if (!location(data.location)) hints.add('Event.location')
          if (
            typeof data.eventStatus === 'string' &&
            /^(?:https?:\/\/schema\.org\/|schema:)?EventRescheduled$/u.test(data.eventStatus) &&
            !date(data.previousStartDate)
          )
            hints.add('Event.previousStartDate')
          break
        case 'Recipe':
          if (!image(data.image)) hints.add('Recipe.image')
          break
        case 'LocalBusiness':
          if (!address(data.address)) hints.add('LocalBusiness.address')
          break
        case 'VideoObject':
          if (!image(data.thumbnailUrl)) hints.add('VideoObject.thumbnailUrl')
          if (!date(data.uploadDate, true)) hints.add('VideoObject.uploadDate')
      }
      return 'checked'
    } catch (error) {
      if (error !== deferred) throw error
      return 'limited'
    }
  }

  for (const entity of new Set(index.values())) {
    root = entity.data
    for (const profile of profiles) {
      if (!entity.classes.has(profile)) continue
      const hints = new Set<FieldHint>()
      result[inspectProfile(entity, profile, hints)]++
      if (hints.size) result.affected++
      for (const hint of hints) result.hints[hint] = (result.hints[hint] ?? 0) + 1
    }
  }
  return result.checked || result.limited ? result : undefined
}
