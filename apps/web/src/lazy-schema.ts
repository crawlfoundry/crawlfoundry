// Stands in for a schema until something reads it. The build wraps every contract in it
// (apps/web/lazy-schemas.mjs), because a page needs few of the thousands of schemas, and
// building them all cost more than any other part of its start.
export function lazySchema<T extends object>(build: () => T): T {
  let schema: T | undefined
  const real = () => (schema ??= build())
  return new Proxy({} as T, {
    get: (_, key) => Reflect.get(real(), key),
    has: (_, key) => Reflect.has(real(), key),
    set: (_, key, value) => Reflect.set(real(), key, value),
    getPrototypeOf: () => Reflect.getPrototypeOf(real()),
  })
}
