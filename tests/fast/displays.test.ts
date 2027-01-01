import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { globSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { z } from 'zod'
import { frame } from '@crawlfoundry/contracts/agent/common'
import { Rule } from '@crawlfoundry/contracts/evidence'
import { CheckPart } from '@crawlfoundry/contracts/agent/backlinks'
import { soldParts } from '@crawlfoundry/contracts/agent/market-data'
import { PurchaseGroup } from '@crawlfoundry/contracts/agent/purchases'
import { serpNames } from '@crawlfoundry/contracts/shared-reports'
import { VisibilityProvider } from '@crawlfoundry/contracts/visibility'
import { capabilities } from '@crawlfoundry/core/capabilities'
import { displayOf } from '@crawlfoundry/core/capabilities/displays'
import { cases as purchases } from '../displays/purchase.ts'
import { buildDisplays, displayLimit, rules } from '../../apps/web/displays.mjs'
import { ruleCatalog } from '../../apps/web/src/display/rules.ts'
import type { Display } from '../../apps/web/src/display/spec.ts'
import { commonWords, fill } from '../../apps/web/src/display/words.ts'
import { understands } from '../../apps/web/src/displays/purchase.ts'
import { messages } from '../../apps/web/src/messages.ts'
import { providerName } from '../../apps/web/src/provider-names.ts'
import { itemLabels, kindLabel, kindLabels, soldItems } from '../../apps/web/src/sold-names.ts'

const web = new URL('../../apps/web/src/', import.meta.url)
const names = globSync('*.ts', { cwd: new URL('displays/', web) }).map((file) => file.slice(0, -3))
const load = async <T>(address: string) => (await import(new URL(address, web).href)) as T
const displays = await Promise.all(
  names.map(async (name) => {
    const { default: display } = await load<{ default: Display }>(`displays/${name}.ts`)
    return { ...display, name }
  }),
)
const tools = new Map(capabilities.tools.map((tool) => [tool.name, tool]))
// Tools other areas bring. A name leaves this list as soon as its tool exists.
const coming = new Set<string>()

const theme = readFileSync(new URL('../../../packages/ui/src/theme-base.css', web), 'utf8')
// The display of AI answers builds these names from the names of the assistants.
await test('what an assistant sells has the same name in the display and in the app', () => {
  for (const provider of VisibilityProvider.options) {
    const label =
      itemLabels.find((name) => name === `vaItem_answers_${provider}`) ?? assert.fail(provider)
    const { answersOf } = displays.find(({ name }) => name === 'ai')?.words ?? {}
    const named = (['de', 'en'] as const).map((locale, at) =>
      fill(answersOf?.[at] ?? '', { assistant: providerName(provider) }, locale),
    )
    assert.deepEqual(named, [...messages[label]])
  }
})
await test('every color of the stylesheet exists', () => {
  const style = globSync('display/*.css', { cwd: web })
    .map((name) => readFileSync(new URL(name, web), 'utf8'))
    .join('\n')
  // Set by a display for one element, such as the size of a mark.
  const set = globSync(['display/*.ts', 'displays/*.ts'], { cwd: web })
    .map((file) => readFileSync(new URL(file.replaceAll('\\', '/'), web), 'utf8'))
    .join()
  for (const [, color = ''] of style.matchAll(/var\((--[\w-]+)/g))
    assert.ok(
      [theme, style].some((text) => text.includes(`${color}:`)) || set.includes(`'${color}'`),
      color,
    )
})
await test('a display is one small page that loads and connects to nothing', async () => {
  const built = await buildDisplays()
  assert.deepEqual(
    built.map(({ name }) => name),
    [...names].sort(),
  )
  for (const { name, html } of built) {
    assert.ok(Buffer.byteLength(html) <= displayLimit, name)
    if (['local', 'ai'].includes(name)) assert.ok(Buffer.byteLength(html) <= 55_000, name)
    if (['keywords', 'audit', 'rankings'].includes(name))
      assert.ok(Buffer.byteLength(html) <= 54_000, name)
    const [, policy = ''] = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html) ?? []
    const [, style = ''] = /<style>([\s\S]*?)<\/style>/.exec(html) ?? []
    const [, script = ''] = /<script>([\s\S]*?)<\/script>/.exec(html) ?? []
    const sum = (text: string) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`
    assert.deepEqual(policy.split('; '), [
      "default-src 'none'",
      `script-src ${sum(script)}`,
      `style-src ${sum(style)}`,
      "base-uri 'none'",
      "form-action 'none'",
    ])
    assert.equal(html.match(/<script/g)?.length, 1, name)
    assert.doesNotMatch(style, /@import|url\(/, name)
    for (const [, color = ''] of (style + script).matchAll(/var\((--[\w-]+)/g))
      if (theme.includes(`${color}:`))
        assert.match(style, new RegExp(`:root\\{[^}]*${color}:`), `${name} ${color}`)
  }
})
await test('text never becomes HTML and nothing is stored or fetched', () => {
  const sources = globSync(['display/*.ts', 'displays/*.ts'], { cwd: web })
  assert.ok(sources.length > names.length)
  for (const file of sources) {
    const source = readFileSync(new URL(file.replaceAll('\\', '/'), web), 'utf8')
    // The build finds the colors by their full name.
    assert.doesNotMatch(source, /var\(--[\w-]*\$\{/, file)
    assert.doesNotMatch(
      source,
      /innerHTML|outerHTML|insertAdjacentHTML|document\.write|createContextualFragment|DOMParser|srcdoc|\beval\(|new Function|\bfetch\(|XMLHttpRequest|WebSocket|sendBeacon|localStorage|sessionStorage|indexedDB|document\.cookie/,
      file,
    )
  }
})
await test('a display answers to tools that exist and calls only such tools', () => {
  const shown = new Map<string, string>()
  const named = new Set<string>()
  for (const { name, shows, calls } of displays) {
    for (const tool of shows) {
      assert.equal(shown.get(tool), undefined, `${tool} has two displays`)
      shown.set(tool, name)
    }
    for (const tool of [...shows, ...calls]) {
      if (tool === 'previews') continue
      named.add(tool)
      assert.ok(tools.has(tool) || coming.has(tool), `${name} names ${tool}`)
    }
    // Only this tool spends money, and it needs a price a person has seen.
    for (const tool of calls)
      if (
        tools.get(tool)?.right === 'buy' &&
        ![...(tools.get(tool)?.uses.values() ?? [])].every((use) => use.prices)
      )
        assert.equal(tool, 'purchases_confirm')
  }
  assert.deepEqual(
    [...coming].filter((tool) => tools.has(tool) || !named.has(tool)),
    [],
    'These tools exist now or nothing names them. Remove them from the list above.',
  )
  assert.equal(shown.get('previews'), 'purchase')
})
await test('every text is there in both languages with the same fields', () => {
  const fields = (text: string) =>
    [...text.matchAll(/\{\s*(\w+)\s*[,}]/g)].map(([, name]) => name).sort()
  const all = [{ name: 'shared', words: commonWords }, ...displays]
  for (const { name, words } of all)
    for (const [key, [german, english]] of Object.entries(words)) {
      const place = `${name} ${key}`
      assert.ok(german.trim() && english.trim(), place)
      assert.doesNotMatch(german + english, /;|<\w|\bundefined\b/, place)
      assert.deepEqual([...new Set(fields(german))], [...new Set(fields(english))], place)
      for (const [text, locale] of [
        [german, 'de'],
        [english, 'en'],
      ] as const) {
        const values = Object.fromEntries(fields(text).map((field) => [String(field), 2]))
        assert.doesNotMatch(fill(text, values, locale), /[{}]/, place)
      }
    }
})
await test('the small message format reads what the catalogs use', () => {
  const text = '{count, plural, =0 {Keine Seite} one {# Seite} other {# Seiten}} in {place}'
  assert.equal(fill(text, { count: 0, place: 'Kiel' }, 'de'), 'Keine Seite in Kiel')
  assert.equal(fill(text, { count: 1, place: 'Kiel' }, 'de'), '1 Seite in Kiel')
  assert.equal(fill(text, { count: 1200, place: '{count}' }, 'de'), '1.200 Seiten in {count}')
  assert.equal(fill('{count, number}', { count: 1200 }, 'en'), '1,200')
})
// The answers the displays are drawn and tested with fit the contracts of their tools.
type Sample = { tool: string; input?: Record<string, unknown>; answered?: Record<string, unknown> }
// The use a program means, and what it sends along. Without a choice it is the first one.
function useOf({ tool, input = {} }: Sample) {
  const entry = tools.get(tool)
  const { [entry?.choice ?? '']: chosen = [...(entry?.uses.keys() ?? [])][0], ...sent } = input
  return { use: entry?.uses.get(typeof chosen === 'string' ? chosen : ''), sent }
}
await test('sample questions and answers fit the contract of their tool', async () => {
  for (const { name } of displays.filter(({ name }) => name === 'serp')) {
    const { cases } = await load<{ cases: Record<string, Sample> }>(`../../../tests/displays/${name}.ts`)
    assert.ok(Object.keys(cases).length, name)
    for (const [title, sample] of Object.entries(cases)) {
      if (coming.has(sample.tool) || !sample.answered) continue
      const { data, ...rest } = sample.answered
      const { use, sent } = useOf(sample)
      assert.ok(use, `${name} ${title} names no tool`)
      const wrong = [
        sample.input && use.input.mcp.safeParse(sent),
        use.output.safeParse(data),
        ...Object.entries(rest).map(
          ([field, value]) =>
            (frame as Record<string, z.ZodType>)[field]?.safeParse(value) ?? {
              error: { issues: [{ message: 'unknown field', field }] },
            },
        ),
      ].flatMap((result): object[] => result?.error?.issues ?? [])
      assert.deepEqual(wrong, [], `${name} ${title}`)
    }
  }
})
// A new tool that names a price needs an example here. Otherwise a person would see no price.
await test('the display of purchases understands every tool that names a price', () => {
  const pages = displays.map(({ name, shows, calls }) => ({
    ...{ name, shows: [...shows], calls: [...calls] },
    ...{ uri: '', html: '' },
  }))
  const samples: Sample[] = Object.values(purchases)
  for (const sample of samples)
    assert.ok(sample.answered && understands(sample.answered.data as object), sample.tool)
  const priced = capabilities.tools.flatMap((tool) =>
    [...tool.uses].filter(([, use]) => use.prices).map(([, use]) => ({ tool, use })),
  )
  assert.ok(priced.length >= 10)
  for (const { tool, use } of priced) {
    const prices = [...tool.uses.values()].every((entry) => entry.prices)
    assert.equal(displayOf(pages, { ...tool, prices })?.name, 'purchase', `${tool.name} has no display`)
    const shown = samples.some((sample) => useOf(sample).use === use)
    assert.ok(shown, `tests/displays/purchase.ts has no answer of ${use.id}`)
  }
})
// The app and the displays name what a purchase sells with the same words.
await test('names of purchased data and of parts of a result page are complete', () => {
  const inCatalog = (start: string) =>
    Object.keys(messages)
      .filter((key) => key.startsWith(start))
      .sort()
  assert.deepEqual([...itemLabels].sort(), inCatalog('vaItem_'))
  assert.deepEqual([...kindLabels].sort(), inCatalog('vaSold_'))
  for (const group of PurchaseGroup.options) assert.ok(kindLabel(`${group}.data`), group)
  const items = new Set<string>(soldItems)
  const parts = [...Object.values(soldParts).flatMap(({ all }) => [...all]), ...CheckPart.options]
  for (const part of parts) assert.ok(items.has(part), part)
  const core = new URL('../../../packages/core/src/', web)
  assert.equal(kindLabel('content.comparison'), 'vaSold_content_comparison')
  const own = ['answer-lab-orders.ts', 'competitor-study-text.ts', 'comparison-text-price.ts']
  for (const file of [...globSync('purchases/*.ts', { cwd: core }), ...own]) {
    const source = readFileSync(new URL(file, core), 'utf8')
    for (const [, item = ''] of source.matchAll(/\bitem: (?:[^'\n]*\? )?'(\w+)'(?! \+)/g))
      assert.ok(items.has(item), `${file} ${item}`)
  }
  const serp = readFileSync(new URL('displays/serp.ts', web), 'utf8')
  for (const [type, label] of Object.entries(serpNames))
    assert.match(serp, new RegExp(`\\b${type}: '${label}'`), type)
})
await test('the names of the audit rules are complete', () => {
  assert.deepEqual([...ruleCatalog].sort(), [...Rule.options].sort())
})
await test('a page takes only the styles of its own elements', () => {
  const style =
    'p,.a b,.c{x:1}.a:not(.d){x:2}.n-1{x:3}.m-1{x:4}@media (w){.d{x:5}.a{x:6}}@container (w){.d{x:7}}@keyframes k{0%{x:8}}'
  assert.equal(
    rules(style, 'h("a") `n-${i}`'),
    'p,.a b{x:1}.a:not(.d){x:2}.n-1{x:3}@media (w){.a{x:6}}@keyframes k{0%{x:8}}',
  )
})
