import type { Browser, Page } from 'playwright'

// Stands in for a chat program that shows displays: the messages of the MCP Apps standard and
// the policy it prescribes for a page that asks for nothing.
export type Shown = {
  html: string
  // The tool of the display, what it was called with and its answer.
  tool: string
  input?: Record<string, unknown>
  result: object
  // Answers to the calls of its buttons. Without one the call is refused.
  answer?: (tool: string, input: Record<string, unknown>) => object | Promise<object>
  width?: number
  theme?: 'light' | 'dark'
  locale?: string
  // Left out, the program passes calls and links on.
  capabilities?: object
}
// One answer a display is drawn with.
export type Sample = Pick<Shown, 'tool'> & { input?: Shown['input']; answered: object }
export type Seen = {
  calls: { tool: string; input: Record<string, unknown> }[]
  links: string[]
  // What the model would learn.
  told: string[]
  // Requests and refused content of the page. A display causes neither.
  requests: string[]
  problems: string[]
}
declare global {
  interface Window {
    program?: (message: object) => Promise<object>
  }
}
type Message = { id?: number; method?: string; params?: Record<string, unknown> }

const origin = 'https://chat.example'
const policy =
  "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' data:; connect-src 'none'; object-src 'none'"
// The text form of an answer, as registerOffer in apps/server/src/capabilities/tools.ts builds it.
export const toolResult = (answer: object, meta?: object) => ({
  content: [{ type: 'text', text: JSON.stringify(answer) }],
  structuredContent: answer,
  ...(meta && { _meta: meta }),
})
export const refusal = (error: string, more?: object) => ({
  isError: true,
  structuredContent: { error, requestId: 'a1b2c3d4-0000-4000-8000-000000000000', ...more },
  content: [{ type: 'text', text: error }],
})

export async function showDisplay(browser: Browser, shown: Shown) {
  const { width = 800, theme = 'light', locale = 'de-DE' } = shown
  const context = await browser.newContext({
    viewport: { width, height: 1400 },
    deviceScaleFactor: 2,
    colorScheme: theme,
    timezoneId: 'Europe/Berlin',
    locale,
  })
  const page: Page = await context.newPage()
  const seen: Seen = { calls: [], links: [], told: [], requests: [], problems: [] }
  page.on('pageerror', (error) => seen.problems.push(error.message))
  page.on('console', (entry) => {
    if (entry.type() === 'error') seen.problems.push(entry.text())
  })
  await page.route('**/*', async (route) => {
    const url = route.request().url()
    if (url === origin + '/')
      return route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><meta name="color-scheme" content="${theme}"><body style="margin:0;background:${theme === 'dark' ? '#262624' : '#fff'}"><iframe sandbox="allow-scripts" title="display" style="display:block;border:0;width:100%;height:80px;color-scheme:${theme}"></iframe></body>`,
      })
    if (url === origin + '/display')
      return route.fulfill({
        contentType: 'text/html;charset=utf-8',
        headers: { 'content-security-policy': policy },
        body: shown.html,
      })
    seen.requests.push(url)
    return route.abort()
  })
  await page.exposeFunction('program', async ({ method, params = {} }: Message) => {
    if (method === 'ui/initialize')
      return {
        protocolVersion: '2026-01-26',
        hostInfo: { name: 'test', version: '1' },
        hostCapabilities: shown.capabilities ?? { serverTools: {}, openLinks: {} },
        hostContext: {
          theme,
          locale,
          timeZone: 'Europe/Berlin',
          displayMode: 'inline',
          toolInfo: { tool: { name: shown.tool } },
        },
      }
    if (method === 'tools/call') {
      const { name, arguments: input } = params as { name: string; arguments: Record<string, unknown> }
      seen.calls.push({ tool: name, input })
      return (await shown.answer?.(name, input)) ?? refusal('forbidden')
    }
    if (method === 'ui/open-link') seen.links.push(String(params.url))
    if (method === 'ui/update-model-context') {
      const { content } = params as { content: { text: string }[] }
      seen.told.push(content.map(({ text }) => text).join(' '))
    }
    return {}
  })
  await page.goto(origin + '/')
  await page.evaluate(
    ({ input, result }) => {
      const frame = document.querySelector('iframe')
      const { program } = window
      if (!frame || !program) throw new Error('No frame')
      const send = (message: object) =>
        frame.contentWindow?.postMessage({ jsonrpc: '2.0', ...message }, '*')
      window.addEventListener('message', ({ source, data }: MessageEvent<Message>) => {
        if (source !== frame.contentWindow) return
        const { id, method, params } = data
        if (method === 'ui/notifications/size-changed')
          frame.style.height = String(params?.height) + 'px'
        if (method === 'ui/notifications/initialized') {
          send({ method: 'ui/notifications/tool-input', params: { arguments: input } })
          send({ method: 'ui/notifications/tool-result', params: result })
        }
        if (id !== undefined && method)
          program({ method, params }).then(
            (answer) => {
              send({ id, result: answer })
            },
            () => undefined,
          )
      })
      frame.src = '/display'
    },
    { input: shown.input ?? {}, result: shown.result },
  )
  const frame = page.frameLocator('iframe')
  await frame.locator('main > *').first().waitFor()
  return { page, frame, seen, close: () => context.close() }
}
