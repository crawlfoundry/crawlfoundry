import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import { browserBoundary } from '../../tools/boundary.mjs'

// Displays for chat programs (docs/public/mcp-displays.md). Every file in src/displays becomes
// one page that needs nothing else: its own code, the shared parts, both languages and the
// colors of the app. The web build writes them beside the app, the server reads them there.
const path = (name) => fileURLToPath(new URL(name, import.meta.url)).replaceAll('\\', '/')
const folder = path('src/displays')
const base = path('../../packages/ui/src/theme-base.css')
// Programs keep every display of a conversation in memory.
export const displayLimit = 60_000

const names = () =>
  readdirSync(folder)
    .filter((file) => file.endsWith('.ts'))
    .map((file) => file.slice(0, -3))
    .sort()

// The colors of the app that this page uses, with the ones they are mixed from.
export function colors(theme, used) {
  const found = (selector) => {
    const values = new Map()
    for (let at = theme.indexOf(selector); at >= 0; at = theme.indexOf(selector, at + 1)) {
      const block = theme.slice(theme.indexOf('{', at) + 1, theme.indexOf('}', at))
      for (const [, name, value] of block
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .matchAll(/(--[\w-]+):([^;]+);/g))
        values.set(name, value.replace(/\s+/g, ' ').trim())
    }
    return values
  }
  const light = found(':root {')
  const dark = found(":root[data-theme='dark'] {")
  const needed = new Set()
  const need = (text) => {
    for (const [name] of text.matchAll(/--[a-z][\w-]*/g))
      if (light.has(name) && !needed.has(name)) {
        needed.add(name)
        need(light.get(name) + ' ' + (dark.get(name) ?? ''))
      }
  }
  need(used)
  const block = (selector, values) =>
    `${selector}{${[...needed]
      .filter((name) => values.has(name))
      .map((name) => `${name}:${values.get(name)}`)
      .join(';')}}`
  return block(':root', light) + block(':root[data-theme=dark]', dark)
}

// The rules of the shared stylesheet this page has elements for. A class ends with a number
// where a display counts it up, such as band-1 from `band-${n}`.
export function rules(style, script) {
  const has = new Map()
  const used = (name) => {
    if (!has.has(name)) {
      const counted = name.replace(/-\d+$/, '-${')
      // Class names stand in strings, not in calls such as list.map().
      const word = new RegExp(`[\`'" ]${name}[\`'" $]`)
      has.set(name, word.test(script) || (counted !== name && script.includes(counted)))
    }
    return has.get(name)
  }
  let result = ''
  for (let at = 0; at < style.length;) {
    const open = style.indexOf('{', at)
    if (open < 0) return result + style.slice(at)
    let end = open + 1
    for (let depth = 1; depth; end++) depth += { '{': 1, '}': -1 }[style[end]] ?? 0
    const head = style.slice(at, open)
    const body = style.slice(open + 1, end - 1)
    at = end
    if (/^@(media|container|supports)/.test(head)) {
      const inner = rules(body, script)
      if (inner) result += `${head}{${inner}}`
      continue
    }
    const kept = head.startsWith('@')
      ? head
      : head
          .split(/,(?![^(]*\))/)
          .filter((selector) =>
            [...selector.replace(/:not\([^)]*\)/g, '').matchAll(/\.([a-z][\w-]*)/g)].every(([, name]) =>
              used(name),
            ),
          )
          .join(',')
    if (kept) result += `${kept}{${body}}`
  }
  return result
}

const sum = (text) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`
// Only this script and this style may run. Everything else is refused: other code, pictures,
// frames, forms and every connection.
function page(script, style) {
  const policy = [
    "default-src 'none'",
    `script-src ${sum(script)}`,
    `style-src ${sum(style)}`,
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ')
  return [
    '<!doctype html><html lang="en"><head><meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${policy}">`,
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    // The page follows the program. Anything else would give it a background of its own.
    '<meta name="color-scheme" content="light dark"><title>Crawl Foundry</title>',
    `<style>${style}</style></head><body><main></main><script>${script}</script></body></html>`,
  ].join('')
}

async function bundle(name, catalog, compact) {
  const entry = '\0display'
  const { output } = await build({
    configFile: false,
    root: path('.'),
    logLevel: 'error',
    build: {
      write: false,
      cssMinify: true,
      cssCodeSplit: false,
      modulePreload: false,
      rolldownOptions: { input: 'display', output: { format: 'iife' } },
    },
    plugins: [
      browserBoundary(),
      {
        name: 'display',
        resolveId: (id) => (id === 'display' ? entry : undefined),
        load: (id) =>
          id === entry
            ? compact
              ? `import '${path('src/display/charts.css')}'
                 import '${path('src/display/compact.css')}'
                 import { compact } from '${folder}/${name}.ts'
                 import { startCompact } from '${path('src/display/compact.ts')}'
                 startCompact(compact)`
              : `import '${path('src/display/charts.css')}'
               import '${path('src/display/display.css')}'
               import '${path('src/display/report.css')}'
               import '${path('src/display/measure.css')}'
               import display from '${folder}/${name}.ts'
               import { start } from '${path('src/display/start.ts')}'
               void start(display, ${JSON.stringify(catalog)})`
            : undefined,
      },
    ],
  })
  const code = output.filter(({ type }) => type === 'chunk')
  if (code.length !== 1) throw new Error('A display must be one file')
  const style = output.find(({ fileName }) => fileName.endsWith('.css'))
  return {
    // The end of a script inside its own text would end it early.
    script: code[0].code.trim().replaceAll('</', '<\\/'),
    style: String(style?.source ?? '').trim(),
  }
}

export async function buildDisplays(wanted = names(), mode = 'inline') {
  const theme = readFileSync(base, 'utf8')
  const { messages } = await import(new URL('src/messages.ts', import.meta.url).href)
  return Promise.all(
    wanted.map(async (name) => {
      const { default: display } = await import(new URL(`src/displays/${name}.ts`, import.meta.url).href)
      const { shows, calls, catalog = [] } = display
      const words = catalog.map((key) => messages[key])
      const { script, style: shared } = await bundle(name, words, mode === 'compact')
      const style = rules(shared, script)
      // The minifier keeps the space after a comma. No text in a rule contains one.
      const css = (colors(theme, style + script) + style).replaceAll(', ', ',')
      const html = page(script, css)
      const limit = mode === 'compact' ? displayLimit - 1 : displayLimit
      if (Buffer.byteLength(html) > limit) throw new Error('A display is too large')
      return { name, shows, calls, html }
    }),
  )
}

// Writes displays/<name>.html and their list into the web build.
export function displays() {
  return {
    name: 'displays',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const name = /^\/displays\/compact\/([a-z]+)$/.exec(req.url ?? '')?.[1]
        if (!name || !names().includes(name)) return next()
        try {
          const [page] = await buildDisplays([name], 'compact')
          res.setHeader('Content-Type', 'text/html; charset=utf-8')
          res.setHeader('Content-Security-Policy', "frame-ancestors 'self'; sandbox allow-scripts")
          res.end(page.html)
        } catch (error) {
          next(error)
        }
      })
    },
    async generateBundle() {
      const built = await buildDisplays()
      const list = built.map(({ name, shows, calls }) => ({ name, shows, calls }))
      this.emitFile({ type: 'asset', fileName: 'displays/index.json', source: JSON.stringify(list) })
      for (const { name, html } of built)
        this.emitFile({ type: 'asset', fileName: `displays/${name}.html`, source: html })
      for (const { name, html } of await buildDisplays(names(), 'compact'))
        this.emitFile({ type: 'asset', fileName: `displays/compact/${name}.html`, source: html })
    },
  }
}
