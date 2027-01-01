import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context } from 'hono'
import { Fault } from '@crawlfoundry/core'
import { ResourceNotFoundError, ResourceTemplate, type McpServer } from '@modelcontextprotocol/server'
import { Built, type Display } from '@crawlfoundry/core/capabilities/displays'

// Displays inside chat programs by the MCP Apps standard (docs/adr/0021-displays.md). The web
// build writes them, see apps/web/displays.mjs. A display is a page without rights: it gets
// the answer of its tool from the program and asks the program to call further tools.
const mimeType = 'text/html;profile=mcp-app'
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
// Only built pages. Their meta policy pins the script and stylesheet by hash.
export function compactDisplay(webRoot: string, displays: Display[]) {
  return async (c: Context) => {
    const display = displays.find(({ name }) => name === c.req.param('name'))
    if (!display) throw new Fault('not_found')
    const file = join(webRoot, 'displays', 'compact', `${display.name}.html`)
    const html = await readFile(file, 'utf8').catch(() => undefined)
    if (!html) throw new Fault('not_found')
    c.header('Content-Security-Policy', "frame-ancestors 'self'; sandbox allow-scripts")
    c.header('Content-Type', 'text/html; charset=utf-8')
    return c.body(html)
  }
}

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
