import { PackageId } from '@crawlfoundry/contracts/access'
import type { evidence } from '@crawlfoundry/database'
import { Fault } from './fault.ts'

export function selected(result: Awaited<ReturnType<typeof evidence.create>>) {
  switch (result) {
    case 'not_found':
      throw new Fault('not_found')
    case 'conflict':
      throw new Fault('conflict')
    case 'detail_expired':
      throw new Fault('detail_expired')
    case 'limit_reached':
      throw new Fault('limit_reached')
    default:
      return PackageId.parse(result)
  }
}
