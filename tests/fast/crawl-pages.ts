import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { CrawlScope } from '@crawlfoundry/contracts/fetch'
import { collect } from '@crawlfoundry/core/worker'

export type FixturePages = Record<string, string | 404 | { redirect: string }>

export async function collectPages(
  pages: FixturePages,
  options: { scope?: CrawlScope; resolve?: (path: string) => string } = {},
) {
  const result = await collect(
    'https://studio.example',
    randomUUID(),
    100,
    ({ path }) => {
      const item = pages[path]
      assert.ok(item !== undefined, 'unexpected page request: ' + path)
      return Promise.resolve({
        ok: true,
        path: typeof item === 'object' ? item.redirect : path,
        redirects: typeof item === 'object' ? 1 : 0,
        status: item === 404 ? 404 : 200,
        html: typeof item === 'string' ? item : '',
      })
    },
    new AbortController().signal,
    options.scope ? { scope: options.scope } : Object.keys(pages),
    options.resolve,
  )
  assert.ok(result.ok)
  return result.details
}

// Each article links to the next three, up to the end of the fixture.
export function article(path: string, size: number) {
  const n = path === '/' ? 0 : Number(path.split('/')[2])
  if (path !== '/' && !(n >= 1 && n <= size)) return undefined
  const links = [1, 2, 3]
    .map((step) => n + step)
    .filter((next) => next <= size)
    .map((next) => '<a href="/artikel/' + next + '">Artikel ' + next + '</a>')
    .join('')
  return { n, links }
}
