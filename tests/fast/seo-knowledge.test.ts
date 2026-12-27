import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RuleHint, TextCheck } from '@crawlfoundry/contracts/agent/content'
import { checkRules } from '@crawlfoundry/core/capabilities/seo-knowledge'
import { knowledge } from '../../apps/server/src/seo-knowledge.ts'

const { findRules, findSkills, rulesForChecks } = knowledge

await test('rules are found by words, topic and tier, the best proven first', () => {
  const all = findRules({})
  assert.ok(all.length > 100)
  assert.equal(new Set(all.map(({ id }) => id)).size, all.length)
  assert.equal(all[0]?.tier, 'A')
  const titles = findRules({ q: 'title link', tier: 'A' })
  assert.ok(titles.length > 0 && titles.length < all.length)
  assert.ok(titles.every(({ tier, sourceDetails }) => tier === 'A' && sourceDetails.length > 0))
  const [{ topic }] = titles as [(typeof titles)[number]]
  assert.ok(findRules({ topic }).every((rule) => rule.topic === topic))
  assert.deepEqual(findRules({ q: 'nosuchword' }), [])
})

await test('a task narrows the skills down to the fitting ones', () => {
  const all = findSkills()
  const fitting = findSkills('internal links')
  assert.ok(all.length >= 23)
  assert.ok(fitting.length > 0 && fitting.length < all.length)
  assert.deepEqual(findSkills('nosuchword'), [])
  for (const task of ['briefing', 'Briefing für einen Ratgeber'])
    assert.equal(findSkills(task)[0]?.skill, 'seo-content-plan', task)
})

await test('every check of a text has a rule that exists', () => {
  const checks = TextCheck.shape.check.options
  assert.deepEqual(Object.keys(checkRules).sort(), [...checks].sort())
  for (const check of checks) {
    const hints = rulesForChecks([check])
    assert.equal(hints.length, checkRules[check].length, check)
    for (const hint of hints) RuleHint.parse(hint)
  }
  // Two checks with the same rule name it once.
  assert.deepEqual(
    rulesForChecks(['keyword_in_title', 'keyword_in_intro']).map(({ id }) => id),
    ['TTL-049', 'CON-079'],
  )
})
