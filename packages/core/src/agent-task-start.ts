import { z } from 'zod'
import { PackageId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { AgentStartReason, type StartDetails } from '@crawlfoundry/contracts/reasons'
import {
  AgentId,
  RepositoryCheck,
  StartQuote,
  StartTask,
  WakeId,
  runMaximumCents,
  type StoredBrief,
} from '@crawlfoundry/contracts/agents'
import type { ReadPlatformCatalog } from '@crawlfoundry/contracts/agent-model-catalog'
import {
  agentModels,
  agents,
  purchaseCover,
  repositoryRead,
  spending,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { settings as repositorySettings } from '@crawlfoundry/database/repository'
import { Fault, digest, workspaceQuery } from './access.ts'
import { requireAi } from './ai-display.ts'
import { scheduledStart, sourceReason } from './agents.ts'
import { modelBlock, orderModel } from './agent-model-catalog.ts'
import { cloudOrder } from './agent-starts.ts'
import { markupPercent } from './wallet-purchase.ts'
import { moduleCommand, moduleQuery, purchaseCommand } from './modules.ts'
import { grantOf, platformOrder, readOffer, type RelayOffer } from './platform-catalog.ts'
import { fallbackConnectModels, resolveModel } from './providers/agent-models.ts'

type Known = agents.AgentRecords['agents'][number]

function conflict(reason: AgentStartReason, start?: StartDetails) {
  return new Fault('conflict', { reason, ...(start && { start }) })
}
function changed(expiresAt: number) {
  return conflict(expiresAt <= Date.now() ? 'preview_expired' : 'preview_outdated', { at: expiresAt })
}
async function fundingBlock(tx: Tx, s: Scope, agent: Known) {
  const { source, place } = await agents.readiness(tx, s.org)
  const option = source.options.find((item) => item.kind === source.kind)
  const reason = sourceReason(source.kind, option?.blockedBy[0])
  if (!reason && source.kind !== 'own_key' && place.kind === 'crawlfoundry') {
    if (place.state === 'never') return conflict('service_never')
    if (place.state === 'silent') return conflict('service_silent')
    if (place.keyReady === false) return conflict('service_key')
  }
  return conflict(reason ?? 'payer', {
    agentId: agent.agentId,
    ...(source.kind === 'own_key' && reason !== 'payer' && { provider: 'openrouter' }),
  })
}

// The agent that would work on the task: the latest brief's agent, else the
// strategist of the website, else the one of the organization (data.task_target).
function target(site: WorkspaceId, record: agents.TaskRecord, team: readonly Known[]) {
  const author = record.brief?.agentId
  const strategists = team.filter((a) => a.role === 'strategist')
  return (
    team.find((a) => a.agentId === author) ??
    strategists.find((a) => a.workspaceId === site) ??
    strategists.find((a) => a.workspaceId === null)
  )
}

// Ask the relay before the command, which holds the locks of the website. Who may not read
// the models gets the answer of the command.
async function askRelay(db: Database, actor: Principal, site: WorkspaceId, read: ReadPlatformCatalog) {
  const grant = await workspaceQuery(db, actor, site, z.uuid().nullable(), async (tx, s) =>
    grantOf(await agentModels.source(tx, s.org)),
  ).catch(() => null)
  if (!grant) return undefined
  try {
    return { grant, catalog: await readOffer(read, grant) }
  } catch (error) {
    if (error instanceof Fault && error.code === 'unavailable')
      throw new Fault('unavailable', { reason: 'relay_unavailable' })
    if (error instanceof Fault && error.code === 'forbidden')
      throw new Fault('forbidden', { reason: 'payer' })
    throw error
  }
}

// Rebuild the offer on confirmation. The relay owns the prices and the exchange rate.
async function connectFunding(
  tx: Tx,
  s: Scope,
  agent: Known,
  brief: StoredBrief | null,
  expiresAt: number,
  relay?: RelayOffer,
  confirmed?: (terms: agents.ConnectApproval) => boolean,
) {
  const offer = await agents.connectOffer(tx, s)
  if (!offer) return null
  if (offer.kind === 'none') throw await fundingBlock(tx, s, agent)
  if (expiresAt <= Date.now() || expiresAt > Date.now() + 300_000) throw changed(expiresAt)
  const input = {
    agentId: agent.agentId,
    role: agent.role,
    policy: agent.model,
    assignment: brief?.body.assignment ?? null,
  }
  const desk = await agentModels.source(tx, s.org)
  if (!desk || !('connectGrant' in desk) || desk.connectGrant !== offer.grantId)
    throw await fundingBlock(tx, s, agent)
  if (!relay) throw new Fault('unavailable', { reason: 'relay_unavailable' })
  if (relay.grant !== offer.grantId) throw conflict('payer')
  const { catalog } = relay
  const approval = (model: string, price?: agents.ConnectApproval['price']): agents.ConnectApproval => ({
    agentId: agent.agentId,
    revision: agent.revision,
    brief: brief?.version ?? 1,
    model,
    ...(price && { price }),
    grantId: offer.grantId,
    priceVersion: offer.priceVersion,
    expiresAt,
  })
  const price =
    catalog &&
    platformOrder(
      desk,
      catalog,
      'connect',
      input,
      confirmed && ((p) => confirmed(approval(p.price.model, p))),
    )
  if (!catalog && offer.priceVersion > 1) throw conflict('catalog_missing')
  const fallback = !catalog && resolveModel({ ...input, available: fallbackConnectModels })
  const model = price?.price.model ?? (fallback && !fallback.fellBack && fallback.model)
  if (!model) throw conflict(confirmed ? 'preview_outdated' : 'no_model', { agentId: agent.agentId })
  const terms = approval(model, price ?? undefined)
  const rates = catalog &&
    price && {
      fetchedAt: catalog.fetchedAt,
      tariff: price.tariff,
      eurPerUsd: catalog.eurPerUsd,
      inputUsdPer1M: price.price.inputUsdPer1M,
      outputUsdPer1M: price.price.outputUsdPer1M,
    }
  return { limit: offer.remaining, terms, rates }
}

async function cloudFunding(
  tx: Tx,
  s: Scope,
  agent: Known,
  brief: StoredBrief | null,
  expiresAt: number,
  confirmed?: (terms: agents.SaleApproval) => boolean,
) {
  const offer = await agents.saleOffer(tx, s)
  if (!offer) return null
  if (expiresAt <= Date.now() || expiresAt > Date.now() + 300_000) throw changed(expiresAt)
  const desk = await agentModels.view(tx, s.org)
  if (!desk) throw conflict('catalog_missing')
  const { remaining, ...account } = offer
  const { agentId, role, revision, model: policy } = agent
  const terms = (price: agents.SaleApproval['price']): agents.SaleApproval => ({
    ...account,
    agentId,
    revision,
    brief: brief?.version ?? 1,
    model: price.price.model,
    price,
    expiresAt,
  })
  const price = cloudOrder(
    desk,
    account.eurPerUsd,
    { agentId, role, policy, assignment: brief?.body.assignment ?? null },
    confirmed && ((proof) => confirmed(terms(proof))),
  )
  if (!price) throw conflict(confirmed ? 'preview_outdated' : 'no_model', { agentId })
  return {
    limit: remaining,
    terms: terms(price),
    rates: {
      fetchedAt: desk.catalog.fetchedAt,
      tariff: price.tariff,
      eurPerUsd: account.eurPerUsd,
      inputUsdPer1M: price.price.inputUsdPer1M,
      outputUsdPer1M: price.price.outputUsdPer1M,
    },
  }
}

// Bind the entire catalog price to the approval.
async function directModel(
  tx: Tx,
  s: Scope,
  agent: Known,
  brief: StoredBrief | null,
  payer: { eurPerUsd: string },
) {
  const choice = {
    agentId: agent.agentId,
    policy: agent.model,
    assignment: brief?.body.assignment ?? null,
  }
  const desk = await agentModels.view(tx, s.org)
  if (!desk) throw conflict('catalog_missing', { provider: 'openrouter', agentId: agent.agentId })
  const sale = { eurPerUsd: payer.eurPerUsd, channel: 'selfhost' as const }
  const picked = orderModel({ ...choice, desk, sale, role: agent.role })
  if (typeof picked === 'string')
    throw conflict(modelBlock(desk, sale, agent.model, agent.role, picked), {
      agentId: agent.agentId,
      provider: 'openrouter',
    })
  const { price, hash } = picked
  return { model: price.model, price, proof: { price, hash } }
}

// A wallet supplies a spending limit up to the wanted amount. Direct funding also binds the exact
// model, tariff and optional file selection shown to the approving person.
async function taskFunding(
  tx: Tx,
  s: Scope,
  agent: Known,
  brief: StoredBrief | null,
  expiresAt: number,
  wantedCents: number,
  check?: RepositoryCheck,
) {
  const payer = await agents.funding(tx, s)
  if (!payer) throw await fundingBlock(tx, s, agent)
  if (payer.kind === 'wallet') {
    if (check) throw conflict('repository_changed')
    const cover = await purchaseCover(tx, s, wantedCents)
    if (!cover.opened) throw conflict('wallet_balance')
    return { limit: cover.availableCents ?? cover.coveredCents }
  }
  if (check) {
    if (agent.role !== 'maker' || !brief) throw conflict('repository_changed')
    const { connection } = await repositorySettings(tx, s)
    if (
      !connection ||
      connection.repositoryId !== check.repositoryId ||
      connection.revision !== check.revision ||
      (connection.root && check.paths.some((path) => !path.startsWith(connection.root + '/')))
    )
      throw conflict('repository_changed')
  }
  if (expiresAt <= Date.now() || expiresAt > Date.now() + 300_000) throw changed(expiresAt)
  const { model, price, proof } = await directModel(tx, s, agent, brief, payer)
  const terms: agents.DirectApproval = {
    agentId: agent.agentId,
    revision: agent.revision,
    brief: brief?.version ?? 1,
    model,
    profile: payer.profile,
    expiresAt,
    // The path grammar excludes colons. SQL rechecks this ordered selection at admission.
    ...(check && {
      repositoryCheck: digest(
        [check.kind, check.repositoryId, check.revision, check.commit, ...check.paths].join(':'),
      ),
    }),
    inputUsdPer1M: price.inputUsdPer1M,
    outputUsdPer1M: price.outputUsdPer1M,
    price: proof,
  }
  return { limit: payer.remaining, terms, eurPerUsd: payer.eurPerUsd }
}

// What the user may still spend this month, null without a personal limit.
async function allowed(tx: Tx, cents: number) {
  const own = await spending.remaining(tx)
  if (own !== null && own < cents) throw new Fault('spending_limit', { reason: 'spending' })
  return own
}

function emptyBudget(
  remaining: number,
  room: { site: number | null; reserved: boolean },
  remote: boolean,
  direct: boolean,
  wanted: number,
): AgentStartReason {
  if (!remaining) return room.reserved ? 'agent_reserved' : 'agent_budget'
  if (room.site === 0) return 'site_cap'
  if (!wanted) return 'budget_exhausted'
  return remote ? 'connect_balance' : direct ? 'key_limit' : 'wallet_balance'
}

type Confirmation = Exclude<StartTask, { quote: true }>
function approvalOf(input?: Confirmation) {
  return input?.wallet ?? input?.connect ?? input?.direct
}

function checkApproval(input: Confirmation, offer: StartQuote | undefined) {
  const approval = approvalOf(input)
  if (!approval) return
  const payer = input.wallet ? 'wallet' : input.connect ? 'connect' : 'direct'
  if (!offer || offer[payer]?.proof !== approval.proof || offer.maximumCents !== input.maximumCents)
    throw changed(approval.expiresAt)
}

async function platformFunding(
  tx: Tx,
  s: Scope,
  agent: Known,
  record: agents.TaskRecord,
  relay?: RelayOffer,
  accepted?: Confirmation,
) {
  const expiresAt = approvalOf(accepted)?.expiresAt ?? Date.now() + 300_000
  const proof = (
    terms: agents.DirectApproval | agents.ConnectApproval | agents.SaleApproval,
    cents: number,
  ) => digest(JSON.stringify([s.org, s.site, record.packageId, terms, cents]))
  const matches =
    accepted &&
    ((terms: agents.ConnectApproval | agents.SaleApproval) =>
      proof(terms, accepted.maximumCents) === approvalOf(accepted)?.proof)
  const remote = await connectFunding(
    tx,
    s,
    agent,
    record.brief,
    expiresAt,
    relay,
    accepted?.connect && matches,
  )
  const wallet = remote
    ? null
    : await cloudFunding(tx, s, agent, record.brief, expiresAt, accepted?.wallet && matches)
  return { expiresAt, proof, remote, wallet, platform: remote ?? wallet }
}

function startReason(record: agents.TaskRecord, fallback: AgentStartReason | null = null) {
  if (record.wake?.reason === 'user_start_now') return 'waiting'
  return record.proposal?.state === 'ready' ? 'review' : fallback
}

// Spending the user can still allow: remaining agent budget of the month, the
// website cap, the available balance and the user's own allowance. Admission
// checks all four again.
async function quote(
  tx: Tx,
  s: Scope,
  record: agents.TaskRecord,
  cloudSession: boolean,
  relay?: RelayOffer,
  check?: RepositoryCheck,
  accepted?: Exclude<StartTask, { quote: true }>,
) {
  // The customer role never sees money, so it cannot approve spending.
  if (!record.costs) throw new Fault('forbidden', { reason: 'costs_forbidden' })
  const overview = await agents.overview(tx, s.org)
  const computer = cloudSession && overview.environment.kind === 'own_computer' && !check && !accepted
  if (!computer && overview.environment.kind !== 'crawlfoundry') throw conflict('own_computer')
  const own = await allowed(tx, computer ? 0 : 1)
  const agent = target(s.site, record, overview.agents)
  if (!agent) throw conflict(overview.agents.length ? 'no_match' : 'no_agent')
  if (agent.state !== 'active')
    throw conflict(agent.pausedBy === 'budget' ? 'agent_budget' : 'paused', { agentId: agent.agentId })
  if (computer) {
    const action = startReason(record)
    const offer = StartQuote.parse({
      ...(action && { reason: action }),
      agentId: agent.agentId,
      plannedAt: null,
      maximumCents: 0,
      availableCents: 0,
    })
    return { offer }
  }
  const remaining = Math.max(0, agent.budgetCents - (agent.monthUsedCents ?? 0))
  const room = await agents.startRoom(tx, s, agent.agentId)
  if (!room) throw conflict('no_match')
  const { expiresAt, proof, remote, wallet, platform } = await platformFunding(
    tx,
    s,
    agent,
    record,
    relay,
    accepted,
  )
  if (platform && check) throw conflict('repository_changed')
  const open = Math.min(remaining, room.site ?? Infinity, own ?? Infinity, 1_000_000)
  const wanted = Math.min(open, runMaximumCents[agent.role], record.brief?.body.budgetCapCents ?? open)
  const { limit, terms, eurPerUsd } = platform
    ? { limit: platform.limit }
    : await taskFunding(tx, s, agent, record.brief, expiresAt, wanted, check)
  const availableCents = Math.min(open, limit)
  const maximumCents = Math.min(wanted, availableCents)
  const reason = maximumCents ? null : emptyBudget(remaining, room, !!remote, !!terms, wanted)
  if ((terms || platform) && reason) throw conflict(reason, { agentId: agent.agentId })
  const action = startReason(record, reason)
  const offer = StartQuote.parse({
    ...(action && { reason: action }),
    ...(check && { repositoryCheck: check }),
    agentId: agent.agentId,
    plannedAt: terms || platform ? null : scheduledStart(overview, agent, Date.now()),
    maximumCents,
    availableCents,
    ...(terms && {
      direct: {
        model: terms.model,
        eurPerUsd,
        inputUsdPer1M: terms.inputUsdPer1M,
        outputUsdPer1M: terms.outputUsdPer1M,
        expiresAt,
        proof: proof(terms, maximumCents),
      },
    }),
    ...(wallet && {
      wallet: {
        payer: 'wallet',
        model: wallet.terms.model,
        markupPercent: wallet.terms.markupPercent,
        expiresAt,
        proof: proof(wallet.terms, maximumCents),
        rates: wallet.rates,
      },
    }),
    ...(remote && {
      connect: {
        model: remote.terms.model,
        markupPercent: markupPercent.connect,
        expiresAt,
        proof: proof(remote.terms, maximumCents),
        ...(remote.rates && { rates: remote.rates }),
      },
    }),
  })
  return { offer, terms, remote: remote?.terms, wallet: wallet?.terms }
}

export const StartAccepted = z.strictObject({
  workspaceId: WorkspaceId,
  packageId: PackageId,
  status: z.enum(['requested', 'same']),
  reason: AgentStartReason.optional(),
  wakeId: WakeId.nullable(),
  agentId: AgentId,
})
export type StartAccepted = z.infer<typeof StartAccepted>
export const StartResult = z.union([StartQuote, StartAccepted])
function checkTask(
  record: agents.TaskRecord | null,
  id: PackageId,
): asserts record is agents.TaskRecord {
  if (!record || record.packageId !== id) throw new Fault('not_found', { reason: 'task_removed' })
  const held = record.runs.find((run) => run.failure === 'acceptance_unknown' && !run.finishedAt)
  if (held) throw conflict('acceptance_unknown', { runId: held.runId })
  if (record.decision !== null || (record.dismissal && record.dismissal.code !== 'not_now'))
    throw new Fault('not_found', { reason: 'task_removed' })
  if (record.dismissal) throw conflict('deferred')
  if (record.busyRunId) throw conflict('busy', { runId: record.busyRunId })
}

// First {quote: true} for the cap, then {maximumCents, key} for the wake. A
// second click with a new key returns the open wake (status same).
export async function startTask(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  task: PackageId,
  raw: StartTask,
  read?: ReadPlatformCatalog,
): Promise<StartQuote | StartAccepted> {
  const id = PackageId.parse(task)
  const input = StartTask.parse(raw)
  if (input.repositoryCheck && (actor.kind !== 'session' || !actor.expectedAccess))
    throw new Fault('forbidden', { reason: 'start_forbidden' })
  if (!('quote' in input) && input.wallet && actor.kind !== 'session')
    throw new Fault('forbidden', { reason: 'start_forbidden' })
  const workspace = WorkspaceId.parse(site)
  if (actor.kind === 'session') {
    const denied = await workspaceQuery(db, actor, workspace, AgentStartReason.nullable(), (tx, scope) =>
      agents.accessReason(tx, scope.org, scope.site),
    )
    if (denied) throw new Fault('forbidden', { reason: denied })
  }
  const replay = async (tx: Tx, s: Scope) => {
    if ('quote' in input || actor.kind !== 'session') return null
    const prior = await agents.startReplay(tx, s, id, input.maximumCents, input.key)
    if (!prior) return null
    return StartAccepted.parse({
      workspaceId: s.site,
      packageId: id,
      status: 'same',
      agentId: prior.agentId,
      wakeId: prior.wakeId,
      ...(prior.waiting && { reason: 'waiting' }),
    })
  }
  // An unavailable relay cannot invalidate an earlier confirmation.
  if (!('quote' in input) && input.connect && read) {
    const prior = await moduleQuery('agents', db, actor, workspace, StartAccepted.nullable(), replay)
    if (prior) return prior
  }
  const asks = 'quote' in input || input.connect
  const relay = asks && read ? await askRelay(db, actor, workspace, read) : undefined
  const cloudSession = db.serviceMode === 'cloud' && actor.kind === 'session'
  const command = cloudSession ? purchaseCommand : moduleCommand
  const start = () =>
    command('agents', db, actor, workspace, async (tx, s) => {
      const prior = await replay(tx, s)
      if (prior) return prior
      await requireAi(tx)
      const record = await agents.taskRecord(tx, s, id)
      checkTask(record, id)
      if ('quote' in input)
        return (await quote(tx, s, record, cloudSession, relay, input.repositoryCheck)).offer
      if (!record.costs) throw new Fault('forbidden', { reason: 'costs_forbidden' })
      const check = input.repositoryCheck && RepositoryCheck.strip().parse(input.repositoryCheck)
      const approval = approvalOf(input)
      if (approval) await allowed(tx, input.maximumCents)
      if (input.wallet && db.serviceMode !== 'cloud') throw changed(input.wallet.expiresAt)
      const confirmed = approval && (await quote(tx, s, record, cloudSession, relay, check, input))
      checkApproval(input, confirmed?.offer)
      const result = confirmed?.wallet
        ? await agents.startSale(tx, s, id, input.maximumCents, input.key, confirmed.wallet)
        : confirmed?.remote
          ? await agents.startConnect(tx, s, id, input.maximumCents, input.key, confirmed.remote)
          : await agents.startTask(tx, s, id, input.maximumCents, input.key, confirmed?.terms)
      if (result.status === 'not_found') throw new Fault('not_found', { reason: 'task_removed' })
      if (result.status === 'invalid') throw new Fault('invalid_request')
      // A repeated click changes nothing and stays valid after the reservation.
      if (!approval && result.status === 'requested') {
        const current = await quote(tx, s, record, cloudSession)
        if (
          current.wallet ||
          current.offer.agentId !== result.agentId ||
          input.maximumCents > current.offer.maximumCents
        )
          throw conflict('preview_outdated')
        await allowed(tx, input.maximumCents)
      }
      // Deferred, paused or without an agent: the board must refresh first.
      if ((result.status !== 'requested' && result.status !== 'same') || !result.agentId)
        throw conflict(
          result.status === 'deferred'
            ? 'deferred'
            : result.status === 'paused'
              ? 'paused'
              : result.status === 'no_agent'
                ? 'no_match'
                : record.wake
                  ? 'busy'
                  : 'preview_outdated',
        )
      // The wake, pricing approval and read grant commit together. A replay may
      // acknowledge the same binding, never attach a new one to an existing run.
      if (check && result.status === 'requested') {
        if (
          !result.wakeId ||
          !(await repositoryRead.grant(tx, s, id, { ...check, wakeId: result.wakeId }))
        )
          throw conflict('repository_changed')
      }
      return StartAccepted.parse({
        workspaceId: s.site,
        packageId: id,
        status: result.status,
        ...(result.wakeId && { reason: 'waiting' }),
        wakeId: result.wakeId ?? null,
        agentId: result.agentId,
      })
    })
  return command === purchaseCommand ? agents.manualAgentPurchase(start) : start()
}
