import { z } from 'zod'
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
  order: id,
  area: z.boolean().optional(),
  'review-all': z.boolean().optional(),
  confirm: z.literal(true),
})
const counts = z.strictObject({
  checked: count.positive(),
  saved: count,
  partial: count,
  unavailable: count,
  adjusted: count.optional(),
  unconfirmed: count.optional(),
})

// Never leave a worker running or start the purchase queue for a recovery.
export function redeliver(i: Installation, raw: unknown) {
  const input = options.parse(raw)
  if (input.area && input['review-all']) throw new Error('Choose either --area or --review-all')
  if (connectSide(i) || !providerTemplates(i.providers).includes('market-installation.yaml'))
    throw new Error('Use an installation-managed direct account')
  checkProviderFiles(i)
  const { email, organization, workspace, order } = input
  if (
    control(i, {
      action: 'check-redelivery',
      email,
      organization,
      workspace,
      order,
      ...(input.area && { area: true }),
    }).eligible !== true
  )
    throw new Error('No matching settled order')
  const result = compose(i, [
    'run',
    '--rm',
    '--no-deps',
    '--pull',
    'never',
    '-T',
    '-e',
    'CF_TASK=redeliver',
    '-e',
    'CF_ORDER_ID=' + order,
    '-e',
    'CF_ORGANIZATION_ID=' + organization,
    '-e',
    'CF_WORKSPACE_ID=' + workspace,
    '-e',
    'CF_REVIEW_TICKETS=' + (input.area ? 'area' : input['review-all'] ? 'all' : 'missing'),
    'market',
  ])
  return counts.parse(JSON.parse(result))
}
