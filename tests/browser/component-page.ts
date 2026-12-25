import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import type { Page } from 'playwright'
import { launch } from './browser.ts'

export async function withComponent(
  contents: string,
  check: (page: Page, mount: () => Promise<void>, errors: string[]) => Promise<void>,
) {
  const bundle = await build({
    stdin: { resolveDir: resolve('apps/web/src'), loader: 'tsx', contents },
    // The pictures of the entry pages.
    loader: { '.svg': 'dataurl' },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'out',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const script = bundle.outputFiles.find((file) => file.path.endsWith('.js'))
  assert.ok(script)
  const browser = await launch()
  try {
    const page = await browser.newPage()
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.route('**/*', (route) => route.abort('blockedbyclient'))
    const mount = async () => {
      await page.addScriptTag({ content: script.text })
    }
    await check(page, mount, errors)
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
}
