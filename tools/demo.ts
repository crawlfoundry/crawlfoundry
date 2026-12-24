import { access } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { local } from './local.ts'
import { samplePolar } from './sample-payments.ts'

const { values } = parseArgs({
  options: {
    'simulate-payments': { type: 'boolean', default: false },
    'simulate-market': { type: 'boolean', default: false },
    'simulate-keywords': { type: 'boolean', default: false },
  },
})
const sample = values['simulate-payments'] ? samplePolar() : undefined
const simulateMarket = values['simulate-market']
const simulateKeywords = values['simulate-keywords']
await access(new URL('../apps/web/dist/index.html', import.meta.url))
const demo = await local({
  web: true,
  simulateKeywords,
  ...(sample && { payments: sample.payments }),
  ...(simulateMarket && { marketPurchases: true as const }),
  ...(!simulateMarket && !simulateKeywords && !sample && { port: 3100 }),
})
await sample?.enable(demo)
console.log('Crawl Foundry · local sample · ' + demo.origin + ' · Ctrl+C to stop')
if (simulateMarket)
  console.log('Market simulation · fictional domain and link data · no supplier charges')
if (sample)
  console.log('Simulated Polar · fictional EUR amounts only · no payment provider or real charges')
if (simulateKeywords)
  console.log(
    'Free keyword simulation · fictional data and €10 test balance · no external requests or real charges',
  )
async function stop() {
  try {
    await demo.close()
  } catch {
    console.error('Local shutdown failed')
    process.exitCode = 1
  }
}
process.once('SIGINT', () => {
  stop().catch(() => {
    process.exitCode = 1
  })
})
process.once('SIGTERM', () => {
  stop().catch(() => {
    process.exitCode = 1
  })
})
