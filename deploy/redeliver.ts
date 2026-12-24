import { z } from 'zod'
import { OrderId, RedeliveryOrder } from '@crawlfoundry/contracts/keyword-orders'
import { checkProviderFiles, compose, connectSide, type Installation } from './config.ts'
import { control } from './control.ts'
import { providerTemplates } from './providers.ts'

const id = z.uuid().toLowerCase()
const count = z.int().nonnegative()
const options = z.strictObject({
  home: z.string().optional(),
  email: z.email(),
  organization: id,
  workspace: id,
  order: RedeliveryOrder,
  area: z.boolean().optional(),
  discovery: z.boolean().optional(),
  'review-all': z.boolean().optional(),
  confirm: z.literal(true),
})
const counts = z.strictObject({
  checked: count.positive(),
  saved: count,
  partial: count,
  unavailable: count,
  adjusted: count.optional(),
  confirmed: count.optional(),
  unconfirmed: count.optional(),
})

// Never leave a worker running or start the purchase queue for a recovery.
export function redeliver(i: Installation, raw: unknown) {
  const input = options.parse(raw)
  if (input.discovery && (input.area || input['review-all'])) throw new Error('Use --discovery alone')
  if (input.area && input['review-all']) throw new Error('Choose either --area or --review-all')
  if (connectSide(i) || !providerTemplates(i.providers).includes('market-installation.yaml'))
    throw new Error('Use an installation-managed direct account')
  checkProviderFiles(i)
  const { email, organization, workspace, order } = input
  const approval = control(i, {
    action: 'check-redelivery',
    email,
    organization,
    workspace,
    order,
    ...(input.area && { area: true }),
    ...(input.discovery && { discovery: true }),
  })
  if (approval.eligible !== true) throw new Error('No matching settled order or ambiguous reference')
  // Keep the resolved ID out of command arguments, container configuration and output.
  const resolved = OrderId.safeParse(order).success ? undefined : OrderId.parse(approval.order)
  const args = [
    'run',
    '--rm',
    '--no-deps',
    '--pull',
    'never',
    '-T',
    '-e',
    'CF_TASK=redeliver',
    '-e',
    (resolved ? 'CF_ORDER_REF=' : 'CF_ORDER_ID=') + order,
    '-e',
    'CF_ORGANIZATION_ID=' + organization,
    '-e',
    'CF_WORKSPACE_ID=' + workspace,
    '-e',
    'CF_REVIEW_TICKETS=' +
      (input.discovery ? 'discovery' : input.area ? 'area' : input['review-all'] ? 'all' : 'missing'),
    'market',
  ]
  const result = compose(i, args, resolved)
  return counts.parse(JSON.parse(result))
}
