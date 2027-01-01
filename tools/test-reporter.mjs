import { spec as Spec } from 'node:test/reporters'
import { inspect } from 'node:util'

// Results of the current file. `open` are the tests at its top level without one, `idle` is
// called when the last of them has its result.
export const state = { failures: 0, tests: 0, open: 0, idle: undefined }
// A failed cleanup hides the failure that came first. Both are own properties that inspect leaves out.
function origin(error) {
  while (error?.suppressed) error = error.suppressed
  return error
}
// Counts the results for tools/test-host.mjs and prints them like the usual report.
export default async function* report(source) {
  const spec = new Spec()
  const text = []
  spec.on('data', (chunk) => text.push(chunk))
  for await (const event of source) {
    if (event.data.nesting === 0) {
      if (event.type === 'test:enqueue') state.open++
      if ((event.type === 'test:pass' || event.type === 'test:fail') && !--state.open) state.idle?.()
    }
    if (event.type === 'test:pass') state.tests++
    if (event.type === 'test:fail') {
      state.failures++
      const failure = event.data.details?.error
      if (failure)
        yield `Failed test: ${event.data.name}\n${inspect(origin(failure.cause ?? failure))}\n`
    }
    spec.write(event)
    while (text.length) yield text.shift()
  }
}
