import { z } from 'zod'
import type { KeywordFilter } from '@crawlfoundry/contracts/agent/keywords'
import { BulkFilter, needsPlace } from '@crawlfoundry/contracts/keywords'
import { programInput } from '../transport.ts'
import { wrong } from './execute.ts'
import { searching } from './paging.ts'

// The table and its filter live in one contract. Only the names of the fields differ.
const Chosen = z.strictObject({ filter: BulkFilter })
export const chosen = (filter: KeywordFilter = {}) =>
  programInput(Chosen, { filter: searching(filter, 'text') }).filter
// Reading also takes search beside filter, where every other tool has it.
type Asked = { search?: string | undefined; filter?: KeywordFilter | undefined }
export function asked({ search, filter = {} }: Asked) {
  if (search !== undefined && filter.search !== undefined) throw wrong('search', 'custom')
  return chosen({ ...filter, ...(search !== undefined && { search }) })
}
// The same for an order or a figure outside the filter, which may ask for the volume of a town.
export function askedBy(field: string, input: Asked) {
  const filter = asked(input)
  if (needsPlace(field) && filter.place === undefined) throw wrong('filter.place', 'required')
  return filter
}
