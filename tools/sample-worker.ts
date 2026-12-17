import { z } from 'zod'
import { RateCard } from '@crawlfoundry/contracts/keyword-orders'
import { policy } from '@crawlfoundry/core'
import { sampleSource } from '@crawlfoundry/worker/sample'
import { openDatabase } from '@crawlfoundry/database'
import { AutocompleteConfig } from '@crawlfoundry/core/providers'
import { runWorker, suggestionWorker } from '@crawlfoundry/worker/run'
import { checkBrowser } from '@crawlfoundry/worker/fetch-client'

const message = z.strictObject({
  url: z.url(),
  epoch: z.uuid(),
  autocomplete: AutocompleteConfig.optional(),
  suggestionSet: z.uuid().optional(),
  simulatedRates: RateCard.extend({ simulated: z.literal(true) }).optional(),
  site: z.boolean().optional(),
})
async function main(data: unknown) {
  const { url, epoch, autocomplete, suggestionSet, simulatedRates, site } = message.parse(data)
  const db = await openDatabase({ url, epoch, policy, role: 'worker' })
  if (autocomplete) await suggestionWorker(db, autocomplete, z.uuid().parse(suggestionSet), true)
  const orders = simulatedRates
    ? { rates: simulatedRates, simulate: (await import('../tests/keyword-supplier.ts')).demoTransport() }
    : undefined
  const stop = await runWorker(
    db,
    sampleSource,
    () => console.error('Audit retry is pending'),
    // The heartbeat reports the local site crawl service, so the crawl button starts.
    site ? () => checkBrowser() : undefined,
    orders,
  )
  process.once('disconnect', () => {
    stop().catch(() => {
      process.exitCode = 1
    })
  })
  process.send?.('ready')
}
// A crash names its reason in the launcher log instead of ending silently.
const reason = (error: unknown) =>
  error instanceof Error ? error.name + ': ' + error.message + '\n' + (error.stack ?? '') : String(error)
process.on('uncaughtException', (error) => {
  console.error('Sample worker crashed. Uncaught exception: ' + reason(error))
  process.exit(1)
})
process.on('unhandledRejection', (error) => {
  console.error('Sample worker crashed. Unhandled rejection: ' + reason(error))
  process.exit(1)
})
process.once('message', (value) => {
  main(value).catch(() => {
    console.error('Worker could not start')
    process.exit(1)
  })
})
