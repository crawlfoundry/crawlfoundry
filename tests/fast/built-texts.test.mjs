// The build replaces the catalog by one finished text per language (apps/web/texts.mjs). An
// installation that pays from its balance must read its own words there as well, or a dialog
// for a purchase names the wrong payer in the built app only.
import assert from 'node:assert/strict'
import { basename, resolve } from 'node:path'
import { test } from 'node:test'
import { build } from 'esbuild'
import ts from 'typescript'
import { missingValues } from '../../tools/translation-rule.mjs'
import { balanceWording } from '../../apps/web/src/balance-wording.ts'
import { translator as fromSource } from '../../apps/web/src/messages.ts'
import { texts } from '../../apps/web/texts.mjs'

const directory = resolve('apps/web/src')

// Runs the same steps the build of the web app runs, without the rest of the app.
async function built() {
  const { resolveId, load } = texts()
  const replaced = []
  const { outputFiles } = await build({
    stdin: {
      resolveDir: directory,
      contents: `
        export { language, loadLanguage } from './language.ts'
        export { translator } from './messages.ts'`,
    },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    plugins: [
      {
        name: 'texts',
        setup({ onResolve, onLoad }) {
          onResolve({ filter: /^\.\/texts-\w+\.js$/ }, ({ path }) => ({ path: resolveId(path) }))
          onLoad({ filter: /[\\/]web[\\/]src[\\/][\w-]+\.[jt]s$/ }, async ({ path }) => {
            const contents = await load(path.replaceAll('\\', '/'))
            if (contents === undefined) return undefined
            replaced.push(basename(path))
            return { contents, loader: 'js' }
          })
        },
      },
    ],
  })
  // Without these the bundle holds the source and proves nothing about the build.
  assert.deepEqual(replaced.sort(), ['messages.ts', 'texts-de.js', 'texts-en.js', 'texts.ts'])
  return import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'))
}

await test('the built texts name the payer of a linked installation in both languages', async () => {
  const { language, loadLanguage, translator } = await built()
  for (const locale of ['de', 'en']) {
    await loadLanguage(locale)
    // Placeholders of the message format, given as text wherever a key wants one.
    const values = new Proxy({}, { get: () => '1', has: () => true })
    const own = fromSource(locale)
    const linked = fromSource(locale, true)
    const cloud = fromSource(locale, 'cloud')
    assert.equal(language(locale, 'cloud')('mlDirectBilling'), own('mlCloudBilling'))
    assert.notEqual(language(locale, true)('koOwn'), language(locale)('koOwn'))
    for (const key of [...Object.keys(balanceWording), 'overview']) {
      assert.equal(language(locale)(key, values), own(key, values), key)
      assert.equal(language(locale, true)(key, values), linked(key, values), key)
      assert.equal(translator(locale, true)(key, values), linked(key, values), key)
      assert.equal(language(locale, 'cloud')(key, values), cloud(key, values), key)
      assert.equal(translator(locale, 'cloud')(key, values), cloud(key, values), key)
    }
  }
})

await test('translation calls supply every ICU value, also through aliases and alternative keys', () => {
  const file = 'src/messages.ts'
  const code = `
    type Translate = (key: string, values?: object) => string
    declare const page: { t: Translate }
    declare const first: boolean
    const say = page.t
    page.t('overview')
    say('rows')
    say('count', { sites: 1 })
    say(first ? 'overview' : 'rows')
    say('count', { sites: 1, orgs: 2 })
    say('rows', { count: 0 })
    function unrelated(key: string) {}
    unrelated('rows')
  `
  const options = { noLib: true, types: [] }
  const host = ts.createCompilerHost(options)
  host.getSourceFile = (name) =>
    name === file ? ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true) : undefined
  const program = ts.createProgram([file], options, host)
  const checker = program.getTypeChecker()
  const missing = []
  function visit(node) {
    if (ts.isCallExpression(node)) missing.push(...missingValues(checker, node))
    ts.forEachChild(node, visit)
  }
  visit(program.getSourceFile(file))
  assert.deepEqual(missing, ['rows.count', 'count.orgs', 'rows.count'])
})
