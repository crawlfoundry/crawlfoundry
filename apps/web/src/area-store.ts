import type { AnyAreaSchedule, AreaChangeInput, AreaSchedule } from '@crawlfoundry/contracts/documents'
import { RequestError } from './api.ts'
import type { areaClient } from './area-client.ts'

type Save = Extract<AreaChangeInput, { action: 'save' }>
type GridTerms = Omit<Save, 'action' | 'id' | 'version' | 'centerConfirmed'>

// A grid whose dates are used up cannot change any more. A new one takes its place.
export const over = ({ state }: Pick<AreaSchedule, 'state'>) => state === 'complete' || state === 'ended'

// The search for a business uses the same commands, but it is no grid.
export const isGrid = (item: AnyAreaSchedule): item is AreaSchedule => item.config.grid !== 'point'

export async function storeGrid(
  client: Pick<ReturnType<typeof areaClient>, 'changeAreaSchedule'>,
  old: AreaSchedule | undefined,
  terms: GridTerms,
) {
  const successor = old && over(old)
  const { item } = await client.changeAreaSchedule({
    ...terms,
    ...(old && !successor && { id: old.id, version: old.version }),
    ...{ action: 'save', centerConfirmed: true },
  })
  if (!item || !isGrid(item)) throw new RequestError('proxy')
  return {
    item,
    // Once the new grid stands, the old one goes. Its measurements stay with the place.
    settle: async () => {
      if (successor)
        await client.changeAreaSchedule({ action: 'delete', id: old.id, version: old.version })
    },
  }
}
