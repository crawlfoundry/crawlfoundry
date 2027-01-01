// Speaks with the chat program that shows the display: JSON-RPC over postMessage as in the
// MCP Apps standard, https://modelcontextprotocol.io/extensions/apps/overview. A display
// holds no credential. Everything it does is a tool call the program passes on.
type Plain = Record<string, unknown>
type Message = {
  jsonrpc?: string
  id?: string | number
  method?: string
  params?: Plain
  result?: Plain
  error?: { message?: string }
}
export type Context = {
  displayMode?: 'inline' | 'compact'
  locale?: string
  timeZone?: string
  theme?: string
  toolInfo?: { tool?: { name?: string } }
}
export type ToolResult = {
  isError?: boolean
  structuredContent?: Plain
  content?: { type?: string; text?: string }[]
  _meta?: Plain
}
export type Events = {
  input: (input: Plain) => void
  result: (result: ToolResult) => void
  cancelled: () => void
  context: (context: Context) => void
}

const version = '2026-01-26'
export const isPlain = (value: unknown): value is Plain =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export async function connect(events: Events, mode: 'inline' | 'compact' = 'inline') {
  const program = window.parent
  const waiting = new Map<string | number, (message: Message) => void>()
  let last = 0
  const post = (message: Message) => {
    // The program's own address is unknown to a sandboxed page. Nothing secret is sent.
    program.postMessage({ jsonrpc: '2.0', ...message }, '*')
  }
  const request = (method: string, params: Plain) =>
    new Promise<Plain>((resolve, reject) => {
      const id = ++last
      waiting.set(id, ({ result, error }) => {
        waiting.delete(id)
        if (error) reject(new Error('The program refused the request'))
        else resolve(result ?? {})
      })
      post({ id, method, params })
    })
  window.addEventListener('message', ({ source, data }: MessageEvent<unknown>) => {
    if (source !== program || !isPlain(data)) return
    const { id, method, params = {} } = data as Message
    if (method === undefined) {
      if (id !== undefined) waiting.get(id)?.(data)
      return
    }
    if (method === 'ui/notifications/tool-input')
      events.input(isPlain(params.arguments) ? params.arguments : {})
    if (method === 'ui/notifications/tool-result') events.result(params)
    if (method === 'ui/notifications/tool-cancelled') events.cancelled()
    if (method === 'ui/notifications/host-context-changed') events.context(params)
    // The program waits for an answer before it removes the display.
    if (id !== undefined) post({ id, result: {} })
  })

  const { hostContext, hostCapabilities } = await request('ui/initialize', {
    protocolVersion: version,
    appInfo: { name: 'crawl-foundry', version: '1' },
    appCapabilities: { availableDisplayModes: [mode] },
  })
  events.context(isPlain(hostContext) ? hostContext : {})
  post({ method: 'ui/notifications/initialized' })

  const able = isPlain(hostCapabilities) ? hostCapabilities : {}
  // The frame grows with its content, so nothing scrolls inside it.
  let height = 0
  new ResizeObserver(() => {
    const next = Math.ceil(document.documentElement.getBoundingClientRect().height)
    if (next === height) return
    height = next
    post({
      method: 'ui/notifications/size-changed',
      params: { height, width: Math.ceil(document.documentElement.getBoundingClientRect().width) },
    })
  }).observe(document.documentElement)

  return {
    // Some programs only show a display and pass no calls on.
    calls: 'serverTools' in able,
    links: 'openLinks' in able,
    call: (name: string, input: Plain) =>
      request('tools/call', { name, arguments: input }) as Promise<ToolResult>,
    // The program asks the person before it leaves the chat.
    open: (url: string) => request('ui/open-link', { url }),
    // What the model learns with the next message, without starting an answer.
    tell: (text: string) => request('ui/update-model-context', { content: [{ type: 'text', text }] }),
  }
}
export type Program = Awaited<ReturnType<typeof connect>>
