import { z } from 'zod'
import { AutocompleteConfig } from '@crawlfoundry/core/providers'
import { mountedSupplier } from '@crawlfoundry/core/market-supplier-secret'
import { suggestionWorker } from './suggestions.ts'
import { readFile, writeFile } from 'node:fs/promises'
import { openDatabase } from '@crawlfoundry/database'
import { configuration } from '@crawlfoundry/database/runtime'
import { policy } from '@crawlfoundry/core'
import { runSupplierWorker, runWorker } from './run.ts'
import { samples } from './sample.ts'
import { connectCache } from './cache.ts'
import { checkBrowser } from './fetch-client.ts'
import { mailWorker, mountedMailKey } from './mail.ts'

type WorkerDatabase = Awaited<ReturnType<typeof openDatabase>>
async function startSuggestions(db: WorkerDatabase) {
  const file = await readFile('/run/secrets/suggestions', 'utf8')
  await suggestionWorker(
    db,
    AutocompleteConfig.parse(JSON.parse(file)),
    z.uuid().parse(process.env.CF_SUGGESTION_SET),
  )
  return () => db.close()
}
async function startMarket(db: WorkerDatabase) {
  const config = await mountedSupplier(
    process.env,
    z.string().parse(process.env.CF_ORIGIN),
    z.uuid().parse(process.env.CF_EPOCH),
  )
  return runSupplierWorker(db, config)
}
async function startAudits(db: WorkerDatabase) {
  const cache = await connectCache()
  const stop = await runWorker(
    db,
    samples(cache),
    () => console.error('Worker check failed. Retrying.'),
    checkBrowser,
  )
  return () => stop().finally(cache.close)
}
async function startMail(db: WorkerDatabase) {
  await mailWorker(db, await mountedMailKey())
  return () => db.close()
}
async function main() {
  const db = await openDatabase({ ...(await configuration('worker')), role: 'worker', policy })
  const task = z.enum(['market', 'suggestions', 'audits', 'mail']).parse(process.env.CF_TASK ?? 'audits')
  const stop = await {
    market: startMarket,
    suggestions: startSuggestions,
    audits: startAudits,
    mail: startMail,
  }[task](db)
  await writeFile('/tmp/cf-ready', 'ready')
  let closing = false
  const handle = () => {
    if (closing) return
    closing = true
    stop().catch(() => {
      console.error('Worker shutdown failed')
      process.exitCode = 1
    })
  }
  process.once('SIGINT', handle)
  process.once('SIGTERM', handle)
}
main().catch(() => {
  console.error('Worker startup failed. Check the role, epoch and schema.')
  process.exit(1)
})
