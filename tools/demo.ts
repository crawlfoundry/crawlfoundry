import { access } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { local } from './local.ts'

const { values } = parseArgs({
  options: {
    'simulate-payments': { type: 'boolean', default: false },
    'simulate-market': { type: 'boolean', default: false },
    'simulate-keywords': { type: 'boolean', default: false },
  },
})
const simulatePayments = values['simulate-payments']
const simulateMarket = values['simulate-market']
const simulateKeywords = values['simulate-keywords']
await access(new URL('../apps/web/dist/index.html', import.meta.url))
const demo = await local({
  web: true,
  simulateKeywords,
  simulatePayments,
  ...(simulateMarket && { marketPurchases: true as const }),
  ...(!simulateMarket && !simulateKeywords && !simulatePayments && { port: 3100 }),
})
console.log('Crawl Foundry · local sample · ' + demo.origin + ' · Ctrl+C to stop')
if (simulateMarket)
  console.log('Market simulation · fictional domain and link data · no supplier charges')
if (simulatePayments)
  console.log('Sample checkout · fictional EUR amounts only · no payment provider or real charges')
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
