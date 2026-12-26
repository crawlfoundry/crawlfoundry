import type { TestContext } from 'node:test'

// Ends a loop over days that would otherwise take the memory of the whole process. Each call of
// the returned function starts to count again.
export function brake(t: TestContext) {
  const written = Object.getOwnPropertyDescriptor(Date.prototype, 'toISOString')
  const text = written?.value as (this: Date) => string
  let calls = 0
  t.mock.method(Date.prototype, 'toISOString', function (this: Date) {
    if (++calls > 20_000) throw new Error('this loop never ends')
    return text.call(this)
  })
  return () => {
    calls = 0
  }
}
