import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ResourceNotFoundError, ResourceTemplate, type McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'

// Displays inside chat programs by the MCP Apps standard (docs/adr/0021-displays.md). The web
// build writes them, see apps/web/displays.mjs. A display is a page without rights: it gets
// the answer of its tool from the program and asks the program to call further tools.
const mimeType = 'text/html;profile=mcp-app'
// Beside an answer: the called tool and the tools its display may call.
export const allowanceKey = 'crawl-foundry/display'
// Stands for every tool that names a price and buys nothing.
export const previews = 'previews'
const names = z.array(z.string().min(1).max(40)).max(40)
const Built = z.array(
  z.strictObject({ name: z.string().regex(/^[a-z][a-z-]{0,39}$/), shows: names, calls: names }),
)
export type Display = z.infer<typeof Built>[number] & { uri: string; html: string }

// Without a web build there are none, and every answer stays complete as text.
export async function loadDisplays(webRoot?: string): Promise<Display[]> {
  if (!webRoot) return []
  const folder = join(webRoot, 'displays')
  const list = await readFile(join(folder, 'index.json'), 'utf8').catch(() => undefined)
  if (list === undefined) return []
  return Promise.all(
    Built.parse(JSON.parse(list)).map(async (display) => {
      const html = await readFile(join(folder, `${display.name}.html`), 'utf8')
      // Programs keep a page for as long as its address stays the same.
      const version = createHash('sha256').update(html).digest('hex').slice(0, 12)
      return { ...display, html, uri: `ui://crawl-foundry/${display.name}/${version}` }
    }),
  )
}
export const displayOf = (displays: Display[], tool: { name: string; prices: boolean }) =>
  displays.find(({ shows }) => shows.includes(tool.name)) ??
  (tool.prices ? displays.find(({ shows }) => shows.includes(previews)) : undefined)

export function registerDisplays(server: McpServer, displays: Display[]) {
  if (!displays.length) return
  // An older conversation names an older version and gets the current page.
  const template = new ResourceTemplate('ui://crawl-foundry/{name}/{version}', {
    list: () => ({ resources: displays.map(({ name, uri }) => ({ name, uri, mimeType })) }),
  })
  server.registerResource('displays', template, { mimeType }, (uri, { name }) => {
    const display = displays.find((entry) => entry.name === name)
    if (!display) throw new ResourceNotFoundError(uri.href)
    // No address is allowed for content or connections. The page brings its own frame.
    const _meta = { ui: { csp: { connectDomains: [], resourceDomains: [] }, prefersBorder: false } }
    return { contents: [{ uri: uri.href, mimeType, text: display.html, _meta }] }
  })
}
