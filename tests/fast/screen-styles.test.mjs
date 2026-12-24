// A screen loads on its own, so its styles arrive only when it or something it imports asks
// for them. A class whose file nobody on the way imports works by accident, after another
// screen was open. The package @crawlfoundry/ui comes with every page.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'

const read = (file) => readFileSync(file, 'utf8')
const classes = (css) =>
  [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/\.([a-zA-Z][\w-]*)(?=[^{}]*\{)/g)].map(
    ([, name]) => name,
  )

const modules = new Map()
function load(file) {
  const known = modules.get(file)
  if (known) return known
  const code = read(file)
  const paths = (pattern) => [...code.matchAll(pattern)].map(([, path]) => resolve(dirname(file), path))
  const used = [...code.matchAll(/className(?:=|: )(?:"[^"]*"|'[^']*'|\{(?:[^{}]|\{[^{}]*\})*\})/g)]
  const module = {
    static: paths(/^(?:import|export)\s(?!type\s)(?:[^'"]*?\sfrom\s)?'(\.[^']+)'/gm),
    screens: paths(/\bimport\('(\.[^']+)'\)/g),
    words: used.flatMap(([text]) =>
      [...text.matchAll(/["'`}]([^"'`$]*)/g)].flatMap(([, part]) => part.split(/\s+/)),
    ),
  }
  modules.set(file, module)
  return module
}
function reach(file, seen = new Set()) {
  if (seen.has(file)) return seen
  seen.add(file)
  if (!file.endsWith('.css')) for (const next of load(file).static) reach(next, seen)
  return seen
}

await test('every screen brings the styles of the classes it uses', () => {
  const shell = reach(resolve('apps/web/src/main.tsx'))
  const theme = resolve('packages/ui/src/theme.css')
  const always = new Set(
    [...read(theme).matchAll(/@import '(\.[^']+)'/g)].flatMap(([, path]) =>
      classes(read(resolve(dirname(theme), path))),
    ),
  )
  const screens = new Set()
  const visit = (file) => {
    if (screens.has(file)) return
    screens.add(file)
    for (const part of reach(file)) if (!part.endsWith('.css')) load(part).screens.forEach(visit)
  }
  for (const part of shell) if (!part.endsWith('.css')) load(part).screens.forEach(visit)
  assert.ok(screens.size > 25 && always.size > 1000, `${screens.size} screens, ${always.size} classes`)

  const files = new Set(
    [...screens].flatMap((file) => [...reach(file)]).filter((file) => file.endsWith('.css')),
  )
  const styles = new Map([...files].map((file) => [file, new Set(classes(read(file)))]))
  const missing = new Set()
  for (const screen of screens) {
    const here = new Set([...shell, ...reach(screen)])
    const styled = new Set([...always, ...[...here].flatMap((file) => [...(styles.get(file) ?? [])])])
    for (const file of here)
      if (!file.endsWith('.css'))
        for (const word of load(file).words)
          if (!styled.has(word))
            for (const [css, names] of styles)
              if (names.has(word))
                missing.add([screen, file, word, css].map((x) => x.split(/[\\/]/).at(-1)).join(' '))
  }
  assert.deepEqual([...missing], [])
})
