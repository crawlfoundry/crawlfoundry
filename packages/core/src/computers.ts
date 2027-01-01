import { randomBytes } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import {
  ComputerBeatReply,
  ComputerCode,
  ComputerRemoved,
  ComputerView,
  IssueComputerCode,
  PairedComputer,
  RemoveComputer,
  type ComputerBeat,
  type ComputerCall,
  type ComputerReply,
  type EndComputerRun,
  type PairComputer,
} from '@crawlfoundry/contracts/computer'
import type { OrganizationId } from '@crawlfoundry/contracts/access'
import type { AgentRunId } from '@crawlfoundry/contracts/agents'
import { computers, type Database, type Principal } from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { team as organizationOf } from './agents.ts'
import { computerState, computerSubscriptions } from './computer-state.ts'
import { digest } from './digest.ts'

// The own computer of an organization (docs/external-agent.md). Members see
// its state, managers connect and remove it. The device itself has a key that
// reports, takes one run and sends tool calls. It reads nothing else.

export type ComputerOptions = {
  // Address of the package. Without it nobody can connect a computer, because
  // the command would lead nowhere.
  package: string | null
  // Operators can disable personal sign-ins for the whole installation.
  subscription: boolean
}
export function computerOptions(env: NodeJS.ProcessEnv): ComputerOptions {
  const address = env.CF_COMPUTER_PACKAGE || null
  // The address becomes part of a command that a person runs.
  if (address && !/^[A-Za-z0-9][A-Za-z0-9:/._@-]{0,199}$/.test(address))
    throw new Error('Invalid computer package address')
  return { package: address, subscription: computerSubscriptions(env) }
}
function composeOf(options: ComputerOptions) {
  if (!options.package) throw new Fault('not_found')
  return `docker compose -f ${options.package}`
}

export function computerView(
  db: Database,
  actor: Principal,
  id: OrganizationId,
  options: ComputerOptions,
) {
  const compose = composeOf(options)
  return db.read(actor, async (tx) => {
    const found = await computers.view(tx, await organizationOf(tx, actor, id))
    const { computer, ...rest } = found
    const state = computer && computerState(computer, options.subscription, Date.now())
    return ComputerView.parse({
      ...rest,
      subscription: options.subscription,
      commands: {
        start: compose + ' up -d --pull always',
        login: compose + ' run --rm start',
        remove: 'docker compose -p crawlfoundry-computer down --volumes',
      },
      computer: computer && {
        computerId: computer.computerId,
        platform: computer.platform,
        owner: computer.owner,
        program: computer.program,
        version: computer.version,
        signIn: computer.signIn,
        models: computer.models,
        until: state === 'limit' ? computer.until : null,
        lastSeenAt: computer.lastSeenAt,
        unsuited: computer.unsuited,
        state,
      },
    })
  })
}

// 80 random bits without characters that look alike. Only the hash is stored.
const letters = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'
export function pairingCode(bytes = randomBytes(16)) {
  const text = Array.from(bytes, (byte) => letters[byte % 32]).join('')
  return text.match(/.{4}/g)!.join('-')
}
const codeDigest = (code: string) => digest(code.toUpperCase().replaceAll(/[^A-Z0-9]/g, ''))

export function issueComputerCode(
  db: Database,
  actor: Principal,
  id: OrganizationId,
  raw: IssueComputerCode,
  options: ComputerOptions,
  origin: string,
) {
  const input = IssueComputerCode.parse(raw)
  const compose = composeOf(options)
  if (input.allowScheduled && (!options.subscription || input.program === 'gemini'))
    throw new Fault('invalid_request')
  const code = pairingCode()
  return db.write(actor, async (tx) => {
    const team = await organizationOf(tx, actor, id)
    const expiresAt = await computers.issueCode(tx, team, codeDigest(code), input, Date.now())
    const command = `${compose} run --rm start ${origin} ${code}`
    return ComputerCode.parse({ command, expiresAt })
  })
}
export function removeComputer(db: Database, actor: Principal, id: OrganizationId, raw: RemoveComputer) {
  const { computerId } = RemoveComputer.parse(raw)
  return db.write(actor, async (tx) =>
    ComputerRemoved.parse({
      removed: await computers.remove(tx, await organizationOf(tx, actor, id), computerId),
    }),
  )
}

// Device ---------------------------------------------------------------------------

const freshKey = () => 'cfc_' + randomBytes(32).toString('hex')
export function deviceKey(request: Request) {
  const key = /^Bearer (cfc_[0-9a-f]{64})$/.exec(request.headers.get('authorization') ?? '')?.[1]
  if (!key) throw new Fault('unauthorized')
  return digest(key)
}
// One answer for a wrong, a used and an expired code.
export async function pairComputer(db: Database, input: PairComputer, options: ComputerOptions) {
  const key = freshKey()
  const paired = await db.entry((tx) =>
    computers.pair(tx, codeDigest(input.code), digest(key), input, Date.now()),
  )
  if (!paired) throw new Fault('forbidden')
  return PairedComputer.parse({ ...paired, key, subscription: options.subscription })
}
export async function computerBeat(
  db: Database,
  device: string,
  input: ComputerBeat,
  options: ComputerOptions,
) {
  const key = freshKey()
  const found = await db.entry((tx) => computers.beat(tx, device, digest(key), input, Date.now()))
  if (!found) throw new Fault('unauthorized')
  const disabled = !options.subscription && input.signIn.method !== 'key'
  return ComputerBeatReply.parse({
    run: disabled ? null : found.run,
    stop: found.stop || (disabled && input.run !== null),
    key: found.renewed ? key : null,
    subscription: options.subscription,
  })
}
// Leaves the call for the agent service and waits for its answer. The device
// repeats an unanswered call with the same id, so it still runs once.
export async function computerCall(
  db: Database,
  device: string,
  runId: AgentRunId,
  input: ComputerCall,
  patience = 10_000,
): Promise<ComputerReply> {
  const call = { ...input, runId, arguments: JSON.stringify(input.arguments) }
  const until = Date.now() + patience
  for (;;) {
    const found = await db.entry((tx) => computers.call(tx, device, call, Date.now()))
    if (found.status === 'answered') return found.reply
    if (found.status === 'denied') throw new Fault('unauthorized')
    if (found.status === 'gone') throw new Fault('conflict')
    if (Date.now() >= until) throw new Fault('unavailable')
    await wait(200)
  }
}
export async function endComputerRun(
  db: Database,
  device: string,
  runId: AgentRunId,
  input: EndComputerRun,
) {
  const { generation, ...result } = input
  const found = await db.entry((tx) =>
    computers.end(tx, device, { runId, generation }, result, Date.now()),
  )
  if (found === 'denied') throw new Fault('unauthorized')
  if (found === 'gone') throw new Fault('conflict')
  return { ended: true as const }
}
