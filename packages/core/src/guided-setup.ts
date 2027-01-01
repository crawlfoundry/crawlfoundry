import { SetupProgress, type SetupServices } from '@crawlfoundry/contracts/session'
import { SetModuleDefaults } from '@crawlfoundry/contracts/modules'
import {
  AiProviderKind,
  connectOffers,
  connectSuppliers,
  type SetupSources,
} from '@crawlfoundry/contracts/provider-settings'
import { ConnectProduct, type ConnectOverview } from '@crawlfoundry/contracts/connect-installation'
import {
  dataSuppliers,
  installation,
  signup,
  suggestions,
  type Database,
  type Principal,
} from '@crawlfoundry/database'
import type { z } from 'zod'
import { Fault } from './fault.ts'
import { automaticBackup, requireOperator, operatorStatus } from './installation.ts'
import { installationVisibility, type ProviderHub } from './provider-settings.ts'
import { sellsConnect } from './connect-cloud.ts'
import type { ConnectService } from './connect-installation.ts'
import { channelOf } from './agent-model-catalog-service.ts'
import { platformGateway } from './providers/agent-models.ts'
import { openRouterTariff, visibilityModelIds } from './providers/visibility-models.ts'

type Service = SetupServices['worker']
function health(reason: Service['reason'], retryAfter?: number): Service {
  return { ready: reason === null, reason, ...(retryAfter && { retryAfter }) }
}

async function services(db: Database, actor: Principal, hub: ProviderHub): Promise<SetupServices> {
  await requireOperator(db, actor)
  const { worker, diagnostics } = await operatorStatus(db, actor)
  if (!diagnostics) throw new Fault('unavailable')
  await hub.refresh()
  const { enabled, retryAfter } = await db.read(actor, suggestions.state)
  const reason = !enabled
    ? 'disabled'
    : !hub.suggestionsConfigured()
      ? 'missing'
      : retryAfter
        ? 'paused'
        : (await hub.suggestionsRunning(actor))
          ? null
          : 'unavailable'
  const { state, verifiedAt } = await automaticBackup(db, actor)
  const first = verifiedAt === null ? 'waiting' : null
  const backup = {
    unavailable: 'unavailable',
    off: 'disabled',
    waiting: first,
    running: first,
    ok: null,
    overdue: 'overdue',
    failed: 'failed',
  } satisfies Record<typeof state, Service['reason']>
  return {
    observedAt: diagnostics.observedAt,
    backup: health(backup[state]),
    worker: health(worker ? null : 'unavailable'),
    crawls: health(!worker ? 'worker' : diagnostics.crawl ? null : 'unavailable'),
    suggestions: health(reason, retryAfter),
  }
}

type Sources = z.infer<typeof SetupSources>
type Coverage = Sources['uses']['seo']
const coverage = (connected: boolean, own: boolean): Coverage =>
  connected ? 'connect' : own ? 'own' : 'missing'

function providers(hub: ProviderHub, mail: boolean): Sources['providers'] {
  const p = hub.profile()
  const fallback = hub.fallback()
  const rows: Sources['providers'] = []
  if (!hub.hosted) {
    rows.push(
      {
        provider: 'dataforseo',
        uses: ['seo', 'answers'],
        configured:
          (!hub.linked() && !!p.dataforseo?.opened) ||
          (hub.linked() && !!hub.former()?.opened) ||
          (!p.dataforseo && fallback.includes('dataforseo') && !hub.onlyExamples()),
      },
      { provider: 'seranking', uses: ['seo'], configured: !!p.seranking },
    )
  }
  for (const provider of AiProviderKind.options)
    rows.push({
      provider,
      uses: provider === 'openrouter' ? ['answers', 'agents'] : ['answers'],
      configured: !!p.ai[provider],
    })
  rows.push(
    {
      provider: 'autocomplete',
      uses: ['suggestions'],
      configured: hub.suggestionsConfigured(),
    },
    { provider: 'google', uses: ['searchConsole', 'analytics'], configured: !!p.google },
    { provider: 'bing', uses: ['webmaster'], configured: !!p.bing },
    { provider: 'crux', uses: ['speed'], configured: !!p.chrome },
    { provider: 'mail', uses: ['mail'], configured: mail },
  )
  return rows
}

const relayModels = visibilityModelIds().filter((id) => openRouterTariff(id))
const relayProviders = AiProviderKind.options.filter(
  (kind) => kind === 'openrouter' || relayModels.some((id) => id.startsWith(kind + '/')),
)

function answerCoverage(hub: ProviderHub, linkId: string | undefined) {
  const answers = installationVisibility(hub.profile())
  const linked = answers.connect
  const offered =
    !!linked &&
    linked.binding.grantId === linkId &&
    (linked.binding.validUntil ?? 0) > Date.now() &&
    (linked.google || linked.models)
  const own =
    (!hub.linked() && !!answers.dataforseo) || AiProviderKind.options.some((kind) => !!answers[kind])
  return { offered, models: offered && linked.models, own }
}

function offersFor(
  live: boolean,
  link: ConnectOverview['link'],
  answers: boolean,
  released: { agents: boolean; texts: boolean },
  mail: boolean,
): Sources['offers'] {
  // A trusted relay can pair installations before it sells any products.
  if (!live || !link) return { seo: false, answers: false, texts: false, agents: false, mail }
  return {
    seo:
      connectOffers.seo &&
      link.products.some(
        (p) =>
          p !== 'visibility' && p !== 'text' && p !== 'agent' && ConnectProduct.safeParse(p).success,
      ),
    answers: connectOffers.answers && link.products.includes('visibility') && answers,
    texts: connectOffers.texts && released.texts && link.products.includes('text'),
    agents: connectOffers.agents && released.agents && link.products.includes('agent'),
    mail,
  }
}

async function suppliersFor(
  db: Database,
  actor: Principal,
  offered: boolean,
): Promise<Sources['offersSuppliers']> {
  if (!offered) return []
  // The second supplier is offered while its signed price holds. An own access to it comes first.
  const { metricsOnly } = await db.read(actor, (tx) => dataSuppliers.sources(tx, null))
  return metricsOnly ? [...connectSuppliers, 'seranking'] : [...connectSuppliers]
}

function seoAvailable(data: ReturnType<ProviderHub['profile']>['dataforseo']) {
  return (
    !!data?.opened &&
    data.validUntil > Date.now() &&
    !!(data.settings.keywords || data.settings.domainRows || data.settings.linkRows)
  )
}

async function sources(
  db: Database,
  actor: Principal,
  hub: ProviderHub,
  connect: ConnectService,
): Promise<Sources> {
  await requireOperator(db, actor)
  const released = await db.read(actor, installation.connectReleases)
  if (released === null) throw new Fault('forbidden')
  // Do not redeem an installation ticket or call the relay from a diagnostic.
  const view = sellsConnect(db) ? null : await connect.status(actor)
  await hub.refresh()
  const mail = await db.entry(signup.codeRoute)
  const profile = hub.profile()
  const link = view?.link
  const available = view?.available ?? false
  const connected = !!link && link.state !== 'ended'
  const live = available && link?.state === 'active' && view?.reachable === true && link.stopped === null
  const data = profile.dataforseo
  const seo = seoAvailable(data)
  const answers = answerCoverage(hub, link?.id)
  const mailOffered =
    mail === 'connect' && available && link?.state === 'active' && view?.reachable === true
  const offers = offersFor(live, link ?? null, answers.offered, released, mailOffered)
  const linkedSeo = live && offers.seo && view.sources.data.source === 'connect' && hub.linked() && seo
  const ownTexts = channelOf(db) !== 'connect' && !!platformGateway(hub.profile).eurPerUsd?.()
  const ownSeo =
    !!profile.seranking ||
    (!hub.linked() && seo) ||
    (!data && hub.fallback().includes('dataforseo') && !hub.onlyExamples())
  return {
    available,
    connected,
    offers,
    offersModels: offers.answers && answers.models ? relayProviders : [],
    offersSuppliers: await suppliersFor(db, actor, offers.seo),
    uses: {
      seo: coverage(linkedSeo, ownSeo),
      answers: coverage(live && offers.answers, answers.own),
      texts: coverage(live && offers.texts, ownTexts),
      agents: coverage(live && offers.agents, profile.ai.openrouter?.agentReady === true),
      mail: coverage(offers.mail, mail === 'smtp'),
    },
    providers: providers(hub, mail === 'smtp'),
  }
}

export function guidedSetup(db: Database, hub: ProviderHub, connect: ConnectService) {
  return {
    async progress(actor: Principal, input?: SetupProgress) {
      await requireOperator(db, actor)
      const result = input
        ? await db.write(actor, (tx) => installation.progress(tx, SetupProgress.parse(input)))
        : await db.read(actor, (tx) => installation.progress(tx))
      if (!result) throw new Fault(input ? 'conflict' : 'forbidden')
      return result
    },
    async modules(actor: Principal, input?: SetModuleDefaults) {
      await requireOperator(db, actor)
      const result = input
        ? await db.write(actor, (tx) => installation.defaults(tx, SetModuleDefaults.parse(input)))
        : await db.read(actor, (tx) => installation.defaults(tx))
      if (!result) throw new Fault(input ? 'conflict' : 'forbidden')
      return result
    },
    services: (actor: Principal) => services(db, actor, hub),
    sources: (actor: Principal) => sources(db, actor, hub, connect),
  }
}
