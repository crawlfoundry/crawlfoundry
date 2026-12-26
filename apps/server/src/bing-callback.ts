import { Hono } from 'hono'
import { Fault, addresses, type BingService } from '@crawlfoundry/core'
import type { Services } from './services.ts'

// The way back from Bing. It only selects a website, the stored request decides the rest.
export function bingCallback(
  { db }: Pick<Services, 'db'>,
  signedIn: (headers: Headers) => ReturnType<Services['actor']>,
  bing: BingService,
) {
  return new Hono().get('/api/v1/bing/callback', async (c) => {
    try {
      const args = new URL(c.req.url).searchParams
      if (
        c.req.header('Authorization') ||
        args.getAll('state').length !== 1 ||
        args.getAll('code').length + args.getAll('error').length !== 1
      )
        throw new Fault('invalid_request')
      const person = await signedIn(c.req.raw.headers)
      const { site, outcome } = await bing.finish(person, args.get('state') ?? '', args.get('code'))
      // The first figures arrive while the person is already back. A failure is stored.
      if (outcome === 'connected') void bing.refresh(person, site).catch(() => undefined)
      const { sitePaths, workspacePath } = addresses
      const query = '?' + new URLSearchParams({ bing: outcome }).toString()
      return c.redirect(await workspacePath(db, person, site, sitePaths.connections + query), 303)
    } catch (error) {
      if (c.req.header('sec-fetch-mode') === 'navigate') return c.redirect('/?bing=failed', 303)
      throw error
    }
  })
}
