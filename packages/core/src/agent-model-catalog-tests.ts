import {
  AgentModelTests,
  StartModelTest,
  type AgentModelTest,
  type CatalogModel,
} from '@crawlfoundry/contracts/agent-model-catalog'
import { agentModels, providerSettings, type Database, type Principal } from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { planProbes, probeCents, probeLimits, probeModels } from './agent-model-catalog-probe.ts'
import {
  buildCatalog,
  fetchCatalogData,
  refreshCatalog,
  type CatalogData,
  type CatalogStore,
} from './agent-model-catalog-source.ts'
import { openRouterChat } from './providers/agent-models.ts'
import type { Transport } from './providers/provider-http.ts'
import type { ProviderHub } from './provider-settings.ts'

// The operator lets new models of the public list take their test. It runs in the
// process that holds the provider key, so it needs no running agent service.

const keepMs = 10 * 60_000
const checkMs = 3_600_000
type Hub = Pick<ProviderHub, 'refresh' | 'profile'>
export function modelTests(
  db: Database,
  hub: Hub,
  send: Transport,
  // The probes call paid models. Tests replace the way to them.
  { chat, now = Date.now }: { chat?: Transport; now?: () => number } = {},
) {
  const store: CatalogStore = {
    state: () => db.entry((tx) => agentModels.state(tx)),
    save: (catalog, expected) => db.entry((tx) => agentModels.save(tx, catalog, expected)),
  }
  let held: { at: number; data: Promise<CatalogData> } | undefined
  function list() {
    if (!held || now() - held.at > keepMs) {
      const data = fetchCatalogData(send)
      const next = { at: now(), data }
      held = next
      // A failed answer is asked again the next time.
      data.catch(() => {
        if (held === next) held = undefined
      })
    }
    return held.data
  }
  async function update(data: CatalogData) {
    const { catalog, probes, used } = await store.state()
    const built = buildCatalog(data, probes, catalog, now(), used)
    return { built, catalog }
  }

  function operator(actor: Principal) {
    if (actor.kind !== 'session') throw new Fault('forbidden')
    return actor
  }
  async function plan(actor: Principal) {
    const base = await db.read(operator(actor), (tx) => agentModels.tests(tx))
    await hub.refresh()
    const account = hub.profile().ai.openrouter
    const { catalog } = await store.state()
    const none = {
      waiting: [],
      later: 0,
      maximumCents: 0,
      offered: catalog?.models.length ?? 0,
      ...base,
    }
    if (!account?.apiKey) return { ...none, state: 'key_missing' as const }
    const data = await list().catch(() => null)
    const built = data && (await update(data)).built
    if (!built) return { ...none, state: 'unavailable' as const }
    const { eurPerUsd } = account.settings
    const planned = planProbes(built.untested, { eurPerUsd, monthSpentCents: base.monthUsedCents })
    return {
      ...none,
      state: 'ready' as const,
      waiting: planned.models.map(({ release, name, maker, storage, ...model }) => ({
        ...{ release, name, maker, storage },
        maximumCents: probeCents({ release, name, maker, storage, ...model }, eurPerUsd),
      })),
      later: planned.waiting,
      maximumCents: planned.maximumCents,
    }
  }
  const view = async (actor: Principal) => AgentModelTests.parse(await plan(actor))

  // Exactly what the operator saw: the same models for the same maximum.
  async function request(actor: Principal, raw: StartModelTest) {
    const input = StartModelTest.parse(raw)
    const shown = await plan(actor)
    // The same order again, after an answer that got lost.
    if (shown.last?.id === input.id && shown.last.maximumCents === input.maximumCents)
      return AgentModelTests.parse(shown)
    const wanted = new Set<string>(input.releases)
    const models = shown.waiting.filter((m) => wanted.has(m.release))
    if (
      !models.length ||
      models.length !== shown.waiting.length ||
      models.length !== wanted.size ||
      shown.maximumCents !== input.maximumCents
    )
      throw new Fault('conflict')
    const { status } = await db.write(operator(actor), (tx) =>
      agentModels.requestTest(
        tx,
        input.id,
        input.maximumCents,
        models.map((m) => ({ release: m.release, name: m.name, cents: m.maximumCents })),
      ),
    )
    if (status === 'invalid') throw new Fault('invalid_request')
    if (status === 'conflict') throw new Fault('conflict')
    return view(actor)
  }

  async function test(order: NonNullable<Awaited<ReturnType<typeof agentModels.takeTest>>>) {
    const account = hub.profile().ai.openrouter
    // Reservations that never got a clear receipt count in full.
    const open = new Map<string, number>()
    let settled = 0
    const outcomes: AgentModelTest['outcomes'] = []
    let state: 'done' | 'interrupted' = 'interrupted'
    try {
      if (!account?.apiKey) throw new Error('Missing OpenRouter key')
      const { apiKey } = account
      const { eurPerUsd } = account.settings
      const data = await list()
      const ordered = new Map(order.models.map((m) => [m.release, m.cents]))
      const before = await update(data)
      // A price that rose since the confirmation is not covered by it.
      const covered = (model: CatalogModel) =>
        probeCents(model, eurPerUsd) <= (ordered.get(model.release) ?? 0)
      const results = await probeModels((before.built?.untested ?? []).filter(covered), {
        eurPerUsd,
        monthSpentCents: probeLimits.monthCents - order.maximumCents,
        client: (model) => openRouterChat({ apiKey, price: model.price }, chat),
        async reserve(ref, cents) {
          const binding = providerSettings.priceBinding(account)
          if ((await providerSettings.reserve(db, 'openrouter', ref, cents, binding)) !== 'ok')
            return false
          open.set(ref, cents)
          return true
        },
        async settle(ref, cents) {
          if (!(await providerSettings.settle(db, ref, cents)))
            throw new Error('A model test cost more than its maximum')
          open.delete(ref)
          settled += cents
        },
        save: (probe) => db.entry((tx) => agentModels.saveProbe(tx, probe)),
        // A changed or removed key stops at once.
        async authorize() {
          await hub.refresh()
          const current = hub.profile().ai.openrouter
          return current?.grantId === account.grantId && current.version === account.version
        },
        now,
      })
      outcomes.push(...results.map(({ name, result }) => ({ name, result })))
      const after = await update(data)
      if (after.built) await store.save(after.built.catalog, after.catalog?.fetchedAt ?? null)
      state = 'done'
    } finally {
      const charged = settled + [...open.values()].reduce((sum, cents) => sum + cents, 0)
      await db.entry((tx) => agentModels.finishTest(tx, order.id, state, charged, outcomes))
    }
  }

  // Call it as often as you like. The public list is asked at most once a day.
  let checked = 0
  async function run() {
    const order = await db.entry((tx) => agentModels.takeTest(tx))
    if (order) await hub.refresh().then(() => test(order))
    if (!hub.profile().ai.openrouter || now() - checked < checkMs) return
    checked = now()
    await refreshCatalog({ store, send, now: now() })
  }
  return { view, request, run }
}
