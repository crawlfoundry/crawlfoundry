import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { chatLimits, type ChatPayload, type ChatReason } from '@crawlfoundry/contracts/chat'
import { StarterTask, type ComputerReply, type StarterEvent } from '@crawlfoundry/contracts/computer'
import { computers, type Database, type Principal } from '@crawlfoundry/database'
import type { chatTool, chatTools, ToolAccess } from './chat-tools.ts'
import { computerSubscriptions } from './computer-state.ts'
import { Fault } from './fault.ts'
import { moduleCommand } from './modules.ts'
import type { ChatMessage, ChatOutcome, ChatRequest } from './providers/agent-models.ts'

const store = computers.starter
type Action = Parameters<typeof store.exchange>[2]
type Exchange = (action: Action, body?: object) => ReturnType<typeof store.exchange>
type Body = Omit<StarterTask, 'id' | 'expiresAt' | 'generation'>
type Receive = (event: StarterEvent, seq: number) => Promise<ComputerReply | null>
const enabled = () => computerSubscriptions(process.env)

async function deliver(
  db: Database,
  signal: AbortSignal,
  exchange: Exchange,
  body: Body,
  receive: Receive,
) {
  if (!enabled() || signal.aborted) throw new Fault('unavailable')
  const request = StarterTask.omit({ id: true, expiresAt: true, generation: true }).parse(body)
  const offered = await exchange('offer', request)
  if (!offered) throw new Fault('forbidden')
  try {
    await store.watching(db, async (sleep) => {
      while (!signal.aborted && enabled()) {
        const packet = await exchange('read')
        if (!packet || packet.device !== offered.device) throw new Fault('forbidden')
        const { seq, event, device, expiresAt } = packet
        if (!event) {
          const left = expiresAt - Date.now()
          if (left <= 0) break
          await sleep(device, Math.min(25_000, left), signal)
          continue
        }
        signal.throwIfAborted()
        const reply = await receive(event, seq)
        if (event.kind === 'done' || event.kind === 'failed' || reply?.finish) return
        if (!(await exchange('answer', { seq, reply }))) throw new Fault('forbidden')
      }
      throw new Fault('unavailable')
    })
  } catch (error) {
    await exchange('close')
    throw error
  }
  if (!(await exchange('close'))) throw new Fault('forbidden')
}

type Chat = ToolAccess & {
  authorize: () => Promise<boolean>
  append: (value: ChatPayload) => Promise<number>
  extend: (number: number, addition: string) => Promise<unknown>
}

// The chat hands over its tools. Loading them here would close a ring through the capabilities.
type Toolbox = { tools: ReturnType<typeof chatTools>; call: typeof chatTool }

export async function claudeChat(
  db: Database,
  input: Chat,
  messages: ChatMessage[],
  { tools, call }: Toolbox,
) {
  const [instruction, ...prompts] = messages
  if (instruction?.role !== 'system' || !prompts.length || prompts.some((p) => p.role !== 'user'))
    throw new Fault('invalid_request')
  const exchange: Exchange = (action, body) =>
    db.process((tx) => store.exchange(tx, input.lease, action, body))
  let calls = 0
  let characters = 0
  let part = 0
  let bytes = 0
  let written = false
  let status: 'done' | ChatReason = 'invalid_response'
  async function check() {
    input.signal.throwIfAborted()
    if (!enabled() || !(await input.authorize())) throw new Fault('forbidden')
  }
  async function receive(event: StarterEvent, seq: number) {
    await check()
    switch (event.kind) {
      case 'chunk': {
        characters += event.text.length
        if (characters > 32_000) throw new Fault('limit_reached')
        written ||= Boolean(event.text.trim())
        const size = Buffer.byteLength(JSON.stringify(event.text))
        if (part && bytes + size < chatLimits.partBytes - 64) {
          await input.extend(part, event.text)
          bytes += size
        } else {
          part = await input.append({ kind: 'text', text: event.text })
          bytes = size
        }
        return null
      }
      case 'tool': {
        if (++calls > chatLimits.callsPerRound * chatLimits.rounds) throw new Fault('limit_reached')
        if (!tools.some((tool) => tool.name === event.name)) throw new Fault('forbidden')
        const reply = await call(input, {
          id: String(seq),
          name: event.name,
          arguments: JSON.stringify(event.arguments),
        })
        await check()
        await input.append(reply.record)
        if (reply.part) await input.append(reply.part)
        part = 0
        if (reply.finish) status = 'done'
        return { content: reply.content, finish: Boolean(reply.finish) }
      }
      case 'done':
        if (written && event.result === null) status = 'done'
        return null
      case 'failed':
        status = event.reason === 'limit' ? 'limit_reached' : 'unavailable'
        return null
    }
  }
  await check()
  await deliver(
    db,
    input.signal,
    exchange,
    {
      system: instruction.content,
      input: JSON.stringify(prompts),
      request: { kind: 'chat', tools },
    },
    receive,
  )
  return status as 'done' | ChatReason
}

type TextOrder = {
  actor: Extract<Principal, { kind: 'session' }>
  site: WorkspaceId
  feature: 'knowledge' | 'keywords' | 'content'
}
export async function claudeText(db: Database, ref: string, order: TextOrder, request: ChatRequest) {
  const { actor, site, feature } = order
  const exchange: Exchange = (action, body) =>
    moduleCommand(feature, db, actor, site, (tx, s) =>
      store.exchange(
        tx,
        {
          turnId: ref,
          generation: 1,
          workspaceId: site,
          organizationId: s.org,
          subject: actor.subject,
        },
        action,
        body,
      ),
    )
  const [tool] = request.tools
  const [instruction, data] = request.messages
  const name = feature === 'knowledge' ? 'describe_company' : 'answer_review'
  const comparison = feature === 'content'
  if (
    (comparison ? request.tools.length !== 0 : request.tools.length !== 1 || tool?.name !== name) ||
    request.messages.length !== 2 ||
    instruction?.role !== 'system' ||
    data?.role !== 'user'
  )
    throw new Fault('invalid_request')
  let outcome: ChatOutcome = { ok: false, confirmedUnbilled: false }
  try {
    await deliver(
      db,
      request.signal ?? AbortSignal.timeout(86_400_000),
      exchange,
      {
        system: comparison
          ? instruction.content + ' Wrap the array in an object with the single field rows.'
          : instruction.content.replace(
              `Call ${name} exactly once.`,
              'Return one object matching the supplied schema.',
            ),
        input: data.content,
        request: {
          kind: 'text',
          schema: comparison
            ? {
                type: 'object',
                properties: { rows: { type: 'array', items: { type: 'object' } } },
                required: ['rows'],
              }
            : tool!.parameters,
          tokens: request.maxOutputTokens,
        },
      },
      (event) => {
        if (event.kind === 'done' && event.result) {
          const args = JSON.stringify(event.result)
          if (comparison && args.length <= 16_000) {
            const rows = Reflect.get(event.result, 'rows')
            if (Array.isArray(rows))
              outcome = { ok: true, usage: null, text: JSON.stringify(rows), toolCalls: [] }
          } else if (!comparison && args.length <= 16_000)
            outcome = {
              ok: true,
              usage: null,
              text: '',
              toolCalls: [{ id: ref, name, arguments: args }],
            }
        }
        return Promise.resolve(null)
      },
    )
  } catch {
    outcome = { ok: false, confirmedUnbilled: false }
  }
  return { outcome: outcome as ChatOutcome, usd: null }
}
