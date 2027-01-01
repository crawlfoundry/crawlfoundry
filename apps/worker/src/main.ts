import { z } from 'zod'
import { DirectAutocomplete } from '@crawlfoundry/contracts/keywords'
import { AutocompleteConfig } from '@crawlfoundry/core/providers'
import { cloudMarketAccount } from '@crawlfoundry/core/cloud-metrics'
import { cloudKeywordSource } from '@crawlfoundry/core/dataforseo'
import { mountedSupplier, readSupplierSecret } from '@crawlfoundry/core/market-supplier-secret'
import { connectMailDispatch, linkUpkeep } from '@crawlfoundry/core/connect-installation'
import { agentKeyMode, providerHub } from '@crawlfoundry/core/provider-settings'
import { redeliverFromHub, selectedOrder } from './redeliver.ts'
import { repositorySource } from '@crawlfoundry/core/repository-read'
import { repositoryEndpoint, repositoryReader } from '@crawlfoundry/core/repository-socket'
import { suggestionWorker } from './suggestions.ts'
import { researchWorker } from './discovery.ts'
import { readFile, writeFile } from 'node:fs/promises'
import { openDatabase, setDatabaseLog } from '@crawlfoundry/database'
import { assertMarketMode, configuration } from '@crawlfoundry/database/runtime'
import { policy, mountedConnect } from '@crawlfoundry/core'
import {
  contractWarnings,
  runCloudWorker,
  runConnectWorker,
  runInstallationSupplier,
  runSupplierWorker,
  runWorker,
} from './run.ts'
import { samples } from './sample.ts'
import { connectCache } from './cache.ts'
import { checkBrowser } from './fetch-client.ts'
import { mailWorker, mountedMailKey } from './mail.ts'
import { limitWorker } from './limits.ts'
import { paymentKey } from '@crawlfoundry/core/payments'
import { paymentWorker } from './payments.ts'
import { invoiceWorker } from './customer-invoices.ts'
import { chatRecovery } from './agent/chat.ts'
import { installationAgent, mountedAgentKey } from './agent/index.ts'
import { computerSchedule } from './agent/schedule.ts'
import { logError } from '@crawlfoundry/core/log'
import { logged } from './job.ts'
// Pool and queue failures of the database package reach the same log.
setDatabaseLog((event, error) => logError(event, error))

type WorkerDatabase = Awaited<ReturnType<typeof openDatabase>>
const freeResearch = process.env.CF_FREE_RESEARCH === '1'
async function startSuggestions(db: WorkerDatabase) {
  const file = await readFile('/run/secrets/suggestions', 'utf8')
  const config = AutocompleteConfig.parse(JSON.parse(file))
  await suggestionWorker(db, config, z.uuid().parse(process.env.CF_SUGGESTION_SET))
  if (!freeResearch) return () => db.close()
  const stop = await researchWorker(db, providerHub(db, undefined), {
    collectOnly: true,
    suggestions: 'direct' in config ? config : undefined,
  })
  return () => stop().finally(() => db.close())
}
async function startMarket(db: WorkerDatabase) {
  // The same source the app offers. A gateway needs a token, which only its own
  // service holds, so research then uses the source from the provider settings.
  const direct = DirectAutocomplete.safeParse(process.env.CF_SUGGESTION_SOURCE).data
  const research = direct && { suggestions: { direct } }
  if (process.env.CF_MARKET_MODE === 'cloud') {
    const secret = await readSupplierSecret('/run/secrets/cloud-supplier')
    const origin = z.string().parse(process.env.CF_ORIGIN)
    const epoch = z.uuid().parse(process.env.CF_EPOCH)
    return runCloudWorker(
      db,
      cloudKeywordSource(secret, origin, epoch),
      cloudMarketAccount(
        secret,
        origin,
        epoch,
        db,
        process.env.CF_CLOUD_PROVIDERS === 'on'
          ? await mountedMailKey('/run/secrets/providers-key')
          : undefined,
      ),
      research,
    )
  }
  if (process.env.CF_CONNECT_PROFILE !== undefined) {
    const profile = await mountedConnect(
      process.env,
      z.string().parse(process.env.CF_ORIGIN),
      z.uuid().parse(process.env.CF_EPOCH),
    )
    if (profile?.side !== 'local') throw new Error('Expected a local Connect profile')
    return runConnectWorker(db, profile, research)
  }
  // The installation account: the derived provider key (32 bytes as hex, the
  // format of the mail key) opens the DataForSEO account and the suggestion
  // source of keyword research, never an AI provider.
  if (process.env.CF_MARKET_MODE === 'installation') {
    const providerKey = await mountedMailKey('/run/secrets/providers-key')
    const hub = providerHub(db, { providerKey })
    await hub.refresh()
    return runInstallationSupplier(
      db,
      hub,
      research,
      linkUpkeep(db, providerKey, undefined, process.env.CF_ORIGIN),
      connectMailDispatch(db, providerKey),
    )
  }
  const config = await mountedSupplier(
    process.env,
    z.string().parse(process.env.CF_ORIGIN),
    z.uuid().parse(process.env.CF_EPOCH),
  )
  return runSupplierWorker(db, config, research)
}
async function startAudits(db: WorkerDatabase) {
  const cache = await connectCache()
  const stop = await runWorker(db, samples(cache), logged('worker.check_failed'), checkBrowser)
  const stopSchedule = computerSchedule(db)
  const stopRecovery = chatRecovery(db)
  return () => stopRecovery().then(stopSchedule).then(stop).finally(cache.close)
}
async function startMail(db: WorkerDatabase) {
  const key = await mountedMailKey()
  await mailWorker(db, key)
  // The only service that may reach a payment provider. Without an account it rests.
  const stop = paymentWorker(db, paymentKey(key))
  const stopInvoices = invoiceWorker(db)
  const stopWarnings = contractWarnings(db)
  return async () => {
    await Promise.all([stop(), stopInvoices(), stopWarnings()])
    await db.close()
  }
}
async function startAgent(db: WorkerDatabase) {
  const mount = z.enum(['1']).optional().parse(process.env.CF_REPOSITORY_SOCKET)
  if (mount && (agentKeyMode() !== 'isolated' || process.env.CF_AGENT_SANDBOX !== 'firecracker'))
    throw new Error('Missing isolated agent configuration')
  const source = mount
    ? repositorySource(
        db,
        repositoryReader(() => repositoryEndpoint(true)),
      )
    : undefined
  const stop = await installationAgent(db, await mountedAgentKey(), source)
  return () => stop().finally(() => db.close())
}
async function main() {
  const task = z
    .enum(['redeliver', 'market', 'suggestions', 'audits', 'mail', 'agent'])
    .parse(process.env.CF_TASK ?? 'audits')
  const role = task === 'agent' && agentKeyMode() === 'isolated' ? 'agent' : 'worker'
  const credentials = await configuration(role)
  assertMarketMode(credentials.serviceMode, process.env, task)
  const db = await openDatabase({
    ...credentials,
    role,
    policy,
    ...((task === 'market' || task === 'suggestions') && {
      task: task === 'suggestions' && freeResearch ? 'free-research' : task,
    }),
  })
  if (task === 'redeliver') {
    try {
      if (process.env.CF_MARKET_MODE !== 'installation') throw new Error('Missing installation profile')
      const hub = providerHub(db, { providerKey: await mountedMailKey('/run/secrets/providers-key') })
      const review = z
        .enum(['missing', 'all', 'area', 'discovery'])
        .parse(process.env.CF_REVIEW_TICKETS ?? 'missing')
      const result = await redeliverFromHub(db, hub, selectedOrder(process.env), review)
      if (!result) throw new Error('No matching delivery')
      process.stdout.write(JSON.stringify(result) + '\n')
    } finally {
      await db.close()
    }
    return
  }
  const stopTask = await {
    market: startMarket,
    suggestions: startSuggestions,
    audits: startAudits,
    mail: startMail,
    agent: startAgent,
  }[task](db)
  // The regular workers own monthly rollover.
  const stopLimits = role === 'worker' ? limitWorker(db) : undefined
  const stop = () => (stopLimits ? stopLimits().then(stopTask) : stopTask())
  await writeFile('/tmp/cf-ready', 'ready')
  let closing = false
  const handle = () => {
    if (closing) return
    closing = true
    // An abandoned account check may still hold a timer. Everything worth keeping is stored.
    stop().then(
      () => process.exit(),
      (error: unknown) => {
        logError('worker.shutdown_failed', error)
        process.exitCode = 1
      },
    )
  }
  process.once('SIGINT', handle)
  process.once('SIGTERM', handle)
}
main().catch((error: unknown) => {
  // Check the role, epoch and schema.
  logError('worker.start_failed', error)
  process.exit(1)
})
