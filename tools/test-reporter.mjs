import { spec as Spec } from 'node:test/reporters'

// Counts the results for tools/test-host.mjs and prints them like the usual report.
export default async function* report(source) {
  const state = globalThis[Symbol.for('crawlfoundry.tests')]
  const spec = new Spec()
  const text = []
  spec.on('data', (chunk) => text.push(chunk))
  for await (const event of source) {
    if (event.type === 'test:pass') state.tests++
    if (event.type === 'test:fail') {
      state.failures++
      if (event.data.details?.error)
        yield `Failed test: ${event.data.name}\n${(await import('node:util')).inspect(event.data.details.error.cause ?? event.data.details.error)}\n`
    }
    spec.write(event)
    while (text.length) yield text.shift()
  }
}
