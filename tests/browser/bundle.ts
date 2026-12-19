import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join, normalize } from 'node:path'
import type { BrowserContext } from 'playwright'

// CF_WEB_DIST points browser tests at a separately built web bundle, so a check
// never needs to rebuild the shared apps/web/dist the running service delivers.
export async function serveBundle(context: BrowserContext, origin: string) {
  const root = process.env.CF_WEB_DIST
  if (!root) return
  await context.route(
    (url) => url.origin === origin && !url.pathname.startsWith('/api/'),
    async (route) => {
      const request = route.request()
      const { pathname } = new URL(request.url())
      if (pathname.startsWith('/assets/')) {
        const file = normalize(join(root, pathname))
        assert.ok(file.startsWith(normalize(root)))
        const type = pathname.endsWith('.js')
          ? 'text/javascript'
          : pathname.endsWith('.css')
            ? 'text/css'
            : pathname.endsWith('.woff2')
              ? 'font/woff2'
              : 'application/octet-stream'
        // A page reached through a server redirect still carries the served bundle.
        const body = await readFile(file).catch(() => undefined)
        if (!body) return route.fallback()
        return route.fulfill({ body, contentType: type })
      }
      // The build probe fetches /index.html to detect a newer release. It must see
      // the same scratch bundle, or a differing shared dist reads as "new version".
      if (request.resourceType() === 'document' || pathname === '/index.html') {
        // A probe still in flight when the test closes the browser has nobody to answer.
        const original = await route.fetch().catch(() => undefined)
        if (!original) return undefined
        return route.fulfill({
          response: original,
          body: await readFile(join(root, 'index.html'), 'utf8'),
        })
      }
      return route.fallback()
    },
  )
}
