import { z } from 'zod'
import {
  supportedProfiles as profiles,
  type FieldChecks,
  type FieldHint,
  type StructuredType,
} from '@crawlfoundry/contracts/evidence'

type Item = Record<string, unknown>
export type ProfileNode = { item: Item; types: StructuredType[]; schema: boolean }
type Entity = { data: Item; classes: Set<StructuredType>; certain: boolean; named: boolean }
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
function currency(value: unknown) {
  return typeof value === 'string' && value.length <= 16 && /^[A-Z]{3}$/u.test(value.trim())
}
function property(item: unknown, key: string): unknown {
  return object(item) && Object.hasOwn(item, key) ? item[key] : undefined
}

// Merge only explicitly declared local IDs. A conflicting definition or a
// reference without a local description makes a check inconclusive. The map
// exists for one HTML document and is discarded before creating observations.
function identify(nodes: ProfileNode[]) {
  const refs = new Map<string, Entity>()
  const index = new Map<Item, Entity>()
  for (const { item, types, schema } of nodes) {
    const id = item['@id']
    const named = typeof id === 'string' && id.length > 0 && id.length <= 512
    const group: Entity = (named && refs.get(id)) || {
      data: Object.create(null) as Item,
      classes: new Set(),
      certain: true,
      named,
    }
    if (!schema || (id !== undefined && !named)) group.certain = false
    for (const name of types) group.classes.add(name)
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

export function fieldChecks(nodes: ProfileNode[], incomplete: boolean): FieldChecks | undefined {
  if (!nodes.some((node) => profiles.some((type) => node.types.includes(type)))) return undefined
  const result: FieldChecks = { version: 1, checked: 0, limited: 0, affected: 0, hints: {} }
  // Bound repeated visits even when many products reference the same offers.
  let remaining = 32768
  const index = identify(nodes)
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
    if (!group?.certain || group.data === root || ('@id' in value && !described(group.data)))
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
  function exists(value: unknown) {
    return list(value).some((v) => {
      const resolved = read(v)
      if (object(resolved)) return described(resolved)
      return text(resolved)
    })
  }
  function image(value: unknown) {
    return list(value).some((v) => {
      const id = property(v, '@id')
      if (
        typeof id === 'string' &&
        id.length <= 512 &&
        /^https?:\/\//u.test(id) &&
        object(v) &&
        index.get(v)?.certain &&
        index.get(v)?.data !== root
      )
        return true
      const resolved = read(v)
      return text(resolved) || text(property(resolved, 'url')) || text(property(resolved, 'contentUrl'))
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
      if (!money(offer.lowPrice)) checks.add('Product.offers.price')
      else if (!currency(offer.priceCurrency)) checks.add('Product.offers.priceCurrency')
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
    for (const raw of entries) {
      const item = read(raw)
      const position = property(item, 'position')
      const n =
        typeof position === 'string' && position.length <= 16 && /^\d+$/u.test(position)
          ? Number(position)
          : position
      if (typeof n !== 'number' || !Number.isSafeInteger(n) || n <= 0 || seen.has(n))
        hints.add('BreadcrumbList.position')
      else seen.add(n)
      const target = property(item, 'item')
      const url = text(target) || text(property(target, '@id')) || text(property(target, 'url'))
      if (n !== entries.length && !url) hints.add('BreadcrumbList.item')
      if (!named(property(item, 'name')) && !named(property(read(target), 'name')))
        hints.add('BreadcrumbList.name')
    }
  }
  function inspectProduct(data: Item, hints: Set<FieldHint>) {
    let limited = false
    const offers = list(data.offers)
    if (!offers.length && !exists(data.review) && !exists(data.aggregateRating))
      hints.add('Product.offers')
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
    if (incomplete || !entity.certain || (entity.named && !described(data))) return 'limited'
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
          if (!exists(data.location)) hints.add('Event.location')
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
          if (!exists(data.address)) hints.add('LocalBusiness.address')
          break
        case 'VideoObject':
          if (!list(data.thumbnailUrl).some(text)) hints.add('VideoObject.thumbnailUrl')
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
