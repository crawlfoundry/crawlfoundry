// The build wraps the schemas of all contracts (apps/web/lazy-schemas.mjs) and finds them by
// the look of their source. A wrapped number or text would be wrong in the built app only.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { build } from 'esbuild'
import { lazyContracts } from '../../apps/web/lazy-schemas.mjs'

const directory = resolve('packages/contracts/src')
const contracts = readdirSync(directory).filter((name) => /^[\w-]+\.ts$/.test(name))

// Builds every wrapped value at once and keeps the source of those that are no schema.
const recorder = `
  export let wrapped = 0
  export const wrong = []
  export function lazySchema(build) {
    const value = build()
    wrapped++
    if (!value?._zod) wrong.push(String(build))
    return value
  }
`

async function wrap(files) {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: directory,
      contents:
        files.map((name) => `import ${JSON.stringify('./' + name)}\n`).join('') +
        `export { wrapped, wrong } from ${JSON.stringify(resolve('apps/web/src/lazy-schema.ts'))}`,
    },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    // Unused schemas stay in, they are what this is about.
    ignoreAnnotations: true,
    plugins: [
      {
        name: 'lazy-contracts',
        setup({ onLoad }) {
          onLoad({ filter: /[\\/]web[\\/]src[\\/]lazy-schema\.ts$/ }, () => ({ contents: recorder }))
          onLoad({ filter: /[\\/]contracts[\\/]src[\\/][\w-]+\.ts$/ }, ({ path }) => {
            const code = readFileSync(path, 'utf8')
            return { contents: lazyContracts(code, path) ?? code, loader: 'ts' }
          })
        },
      },
    ],
  })
  return import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'))
}

await test('the build wraps every schema of the contracts and nothing else', async () => {
  const { wrapped, wrong } = await wrap(contracts)
  assert.ok(contracts.length > 100 && wrapped > 1500, `${wrapped} of ${contracts.length} files`)
  assert.deepEqual(wrong, [])
  // Counts what the source shows, so a new way to write a schema does not slip past.
  const eager = contracts.flatMap((name) => {
    const code = lazyContracts(readFileSync(join(directory, name), 'utf8'), join(directory, name)) ?? ''
    return [...code.matchAll(/^export const (\w+) =\s+z\b/gm)].map(([, schema]) => name + ' ' + schema)
  })
  assert.deepEqual(eager, [])
})
