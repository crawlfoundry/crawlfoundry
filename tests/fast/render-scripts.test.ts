import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { HttpsBinding, type FetchPage } from '@crawlfoundry/contracts/fetch'
import { RenderInput, type Renderer } from '@crawlfoundry/contracts/render'
import { samples } from '@crawlfoundry/worker/sample'

const domain = 'garden.auditfixture'
const origin = 'https://' + domain
const target = {
  ...HttpsBinding.parse({
    organizationId: randomUUID(),
    workspaceId: randomUUID(),
    approvalId: randomUUID(),
  }),
  publicApprovalId: randomUUID(),
  approvalId: null,
  domain,
  origin,
  accessRevision: 'd'.repeat(64),
  sampleTitle: null,
  sampleDescription: null,
}
const links = Array.from({ length: 8 }, (_, i) => `<a href="/p${i}">P${i}</a>`).join('')
const fetchPage: FetchPage = ({ path, resource }) =>
  new Promise((resolve) =>
    setTimeout(
      () =>
        resolve({
          ok: true,
          status: 200,
          redirects: 0,
          path,
          html: resource
            ? 'document.title="JS"'
            : `<title>T</title><script src="/app.js"></script>${links}`,
        }),
      5,
    ),
  )

await test('parallel pages fetch a shared script once and render in one random scope per run', async () => {
  const scopes: string[] = []
  const fetched: string[] = []
  let active = 0,
    peak = 0
  const renderer: Renderer = {
    ready: () => Promise.resolve(true),
    render: async (input) => {
      RenderInput.parse(input)
      scopes.push(input.scope ?? '')
      peak = Math.max(peak, ++active)
      await new Promise((r) => setTimeout(r, 20))
      active--
      return {
        ok: true,
        html: input.html.replace('<title>T</title>', '<title>JS</title>'),
        settled: 'quiet',
      }
    },
  }
  const run = () =>
    samples(
      undefined,
      (job, signal) => {
        fetched.push(job.path)
        return fetchPage(job, signal)
      },
      renderer,
    ).run(
      randomUUID(),
      { mode: 'http', pageLimit: 9, render: true },
      AbortSignal.timeout(10_000),
      target,
      () => Promise.resolve(true),
    )
  const result = await run()
  assert.ok(result && 'details' in result && result.details)
  assert.equal(result.details.rendering, 'rendered')
  assert.equal(fetched.filter((p) => p === '/app.js').length, 1)
  assert.ok(peak > 1, 'pages render in parallel')
  assert.equal(new Set(scopes).size, 1)
  assert.match(scopes[0] ?? '', /^[A-Za-z0-9_-]{24}$/)
  await run()
  // A second run never reuses the first run's cache scope.
  assert.equal(new Set(scopes).size, 2)
})
