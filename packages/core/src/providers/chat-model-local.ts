import { z } from 'zod'
import { LocalEndpoint } from '@crawlfoundry/contracts/chat'
import { Fault } from '../fault.ts'
import { chatContextTokens, streamingModel, type StreamOptions } from './chat-model.ts'
import { chatHttp, localChatOrigin, transportFor, type Transport } from './provider-http.ts'

export type LocalChatSettings = Omit<z.infer<typeof LocalEndpoint>, 'host'> & { host?: string }
const count = z.int().positive()
const models = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      max_model_len: count.optional(),
      context_length: count.optional(),
    }),
  ),
})
const loaded = z.object({ models: z.array(z.object({ name: z.string(), context_length: count })) })

async function context(transport: Transport, origin: string, model: string) {
  const match = (id: string) => id === model || id === model + ':latest'
  const get = async (path: string) =>
    JSON.parse(await transport({ url: origin + path, method: 'GET' })) as unknown
  const listing = models.parse(await get('/v1/models')).data.find((row) => match(row.id))
  const length = listing?.max_model_len ?? listing?.context_length
  if (length !== undefined) return length
  // Ollama advertises the loaded window only after the first request.
  return loaded.parse(await get('/api/ps')).models.find((row) => match(row.name))?.context_length
}

export async function connectLocalChat(
  settings: LocalChatSettings,
  authorize: () => Promise<boolean>,
  send?: Transport,
) {
  try {
    const { model, ...local } = LocalEndpoint.parse({ host: '127.0.0.1', ...settings })
    const origin = localChatOrigin(local.host, local.port)
    const open = (options: StreamOptions) => streamingModel(model, options, { local }, send)
    const probe = open({ sessionId: 'setup', signal: AbortSignal.timeout(30000), emit: () => {} })
    const result = await probe.chat(
      {
        model,
        messages: [{ role: 'user', content: 'Call check once with an empty object.' }],
        tools: [
          {
            name: 'check',
            description: 'Check tool support',
            parameters: { type: 'object', properties: {} },
          },
        ],
        maxOutputTokens: 128,
      },
      authorize,
    )
    if (
      !result.ok ||
      result.toolCalls.length !== 1 ||
      !z.strictObject({}).safeParse(JSON.parse(result.toolCalls[0]!.arguments)).success
    )
      throw new Fault('not_configured')
    const transport = send ? transportFor(authorize)(send) : chatHttp(local, authorize)
    const contextTokens = await context(transport, origin, model)
    if (!contextTokens || contextTokens < chatContextTokens) throw new Fault('not_configured')
    if (!(await authorize())) throw new Fault('forbidden')
    return { model, contextTokens, payer: null, maximumCents: 0 as const, open }
  } catch (error) {
    if (error instanceof Fault) throw error
    throw new Fault('not_configured')
  }
}
