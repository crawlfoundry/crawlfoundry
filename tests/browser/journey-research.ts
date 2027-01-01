import assert from 'node:assert/strict'
import { refusal, windowFits } from './checks.ts'
import { product } from './product.ts'

export const garden = '/o/studio-nord/w/garten-example'

export async function journey(options?: Parameters<typeof product>[3]) {
  const p = await product(undefined, undefined, undefined, { ...options, open: false })
  const { page, site, dialog } = p
  const errors: string[] = []
  page.on('console', (message) => {
    if (message.type() === 'error' && !refusal(message.text()))
      errors.push(message.text() + ' ' + message.location().url)
  })
  page.on('response', (response) => {
    if (response.status() >= 500) errors.push(response.status() + ' ' + new URL(response.url()).pathname)
  })
  return {
    ...p,
    main: page.getByRole('main'),
    visit: (path: string) => page.goto(site.origin + path),
    fits: async (name: string) => {
      await dialog.waitFor()
      await windowFits(page, name)
    },
    clean: () => {
      p.clean()
      assert.deepEqual(errors, [])
    },
  }
}
