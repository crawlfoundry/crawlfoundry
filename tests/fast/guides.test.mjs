import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { z } from 'zod'
import { frame } from '../../packages/contracts/src/agent/common.ts'
import { ConflictReason } from '../../packages/contracts/src/errors.ts'
import { guides, listSkills, origins, readSkill } from '../../packages/knowledge/src/index.ts'
import { capabilities } from '@crawlfoundry/core/capabilities'
import { knowledge } from '../../apps/server/src/seo-knowledge.ts'
import { packed } from '../../tools/pack-guides.mjs'

const all = Object.entries(guides)
// Everything a tool takes, answers and calls its views.
const words = ({ uses, choice }) =>
  [...uses].flatMap(([name, { input, output }]) => [
    ...[name, choice ?? ''],
    ...[z.toJSONSchema(input.mcp, { io: 'input', unrepresentable: 'any' })]
      .concat(z.toJSONSchema(output, { unrepresentable: 'any' }))
      .flatMap((schema) => JSON.stringify(schema).match(/[\w-]+/g)),
  ])
const tools = new Map(capabilities.tools.map((tool) => [tool.name, new Set(words(tool))]))
const quoted = (text) =>
  [...text.matchAll(/`([^`\n]+)`/g)].flatMap(([, code]) => code.match(/(?<!\w)[A-Za-z][\w-]*/g) ?? [])

await test('server and plugin hold the texts of the guides', () => {
  for (const [path, text] of packed())
    assert.equal(
      readFileSync(path, 'utf8').replaceAll('\r\n', '\n'),
      text,
      'Run node tools/pack-guides.mjs',
    )
  assert.ok(all.length >= 9)
})
await test('every program can load a guide', () => {
  for (const [name, text] of all) {
    const [, head = ''] = /^---\n([\s\S]+?)\n---\n/.exec(text) ?? []
    assert.match(name, /^crawlfoundry-[a-z]+(-[a-z]+)*$/)
    assert.ok(name.length <= 64, name)
    assert.equal(/^name: (.+)$/m.exec(head)?.[1], name)
    const about = /^description: (.+)$/m.exec(head)?.[1] ?? ''
    // A colon followed by a space would end the text for a YAML reader.
    assert.ok(about.length > 80 && about.length <= 1024 && !about.includes(': '), name)
    assert.ok(Buffer.byteLength(text) <= 6000, `${name} is no short guide any more`)
    const listed = listSkills().find(({ skill }) => skill === name)
    assert.equal(listed?.description, about)
    assert.equal(readSkill(name)?.markdown, text)
  }
})
await test('own guides name Crawl Foundry and its license, copied texts their collection', async () => {
  const read = (path) => readFileSync(new URL('../../' + path, import.meta.url), 'utf8')
  const { license } = JSON.parse(read('package.json'))
  assert.match(read('LICENSE'), /^GNU AFFERO GENERAL PUBLIC LICENSE\s+Version 3/)
  assert.match(license, /^AGPL-3\.0/)
  assert.deepEqual([origins.own.name, origins.own.license], ['Crawl Foundry', license])
  assert.equal(origins.collection.license, 'CC-BY-4.0')
  assert.match(origins.collection.repository, /seo-evidence-skills$/)

  const { uses } = capabilities.tools.find(({ name }) => name === 'seo_knowledge')
  const call = { knowledge, page: { limit: 100, after: null } }
  const ask = async (view, input) => {
    const { run, output } = uses.get(view)
    return output.parse((await run(call, input)).data)
  }
  const { skills, ownReference, reference } = await ask('skills', {})
  assert.deepEqual([ownReference, reference], [origins.own, origins.collection])
  assert.deepEqual(
    skills.filter(({ own }) => own).map(({ skill }) => skill),
    Object.keys(guides),
  )
  for (const { skill, own } of skills)
    assert.deepEqual((await ask('skill', { skill })).reference, own ? ownReference : reference, skill)
  assert.deepEqual((await ask('topic', { topic: 'cannibalization' })).reference, reference)
  const { items } = await ask('search', { search: 'seo' })
  assert.ok(items.some(({ own }) => own) && items.some(({ kind, own }) => kind === 'skill' && !own))
  for (const { kind, id, own } of items) assert.equal(own, kind === 'skill' && id in guides, id)
})
await test('a guide names its tools, the costs and when a person decides', () => {
  const skills = new Set(listSkills().map(({ skill }) => skill))
  for (const [name, text] of all) {
    // The guide for tasks has an order of its own.
    if (name !== 'crawlfoundry-tasks')
      for (const part of ['Before you start', 'Steps', 'Costs', 'Ask a person', 'Hand over'])
        assert.ok(text.includes(`\n## ${part}\n`), `${name} lacks ${part}`)
    // What is true about SEO stays in the knowledge, the guide only points there.
    assert.doesNotMatch(text, /\b[A-Z]{3}-\d{3}\b/, name)
    const used = new Set(quoted(text))
    const own = [...used].filter((word) => tools.has(word))
    assert.ok(own.length >= 5, name)
    const known = new Set([
      ...Object.keys(frame),
      ...ConflictReason.options,
      ...own.flatMap((tool) => [...(tools.get(tool) ?? [])]),
    ])
    for (const word of used) {
      if (/^(seo|crawlfoundry)-/.test(word)) assert.ok(skills.has(word), `${name} names ${word}`)
      else assert.ok(tools.has(word) || known.has(word), `${name} names ${word}`)
    }
    // Whoever buys saw the price first.
    if (used.has('purchases_confirm')) assert.match(text, /_preview`/)
  }
})
