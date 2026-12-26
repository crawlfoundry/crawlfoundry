import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import {
  KNOWLEDGE_MAX_PARTS,
  getChapter,
  getRule,
  knowledgeVersion,
  listSkills,
  listTopics,
  readSkill,
  readTopic,
  searchKnowledge,
} from '../src/index.ts'
import corpus from '../src/corpus.json' with { type: 'json' }

const pkg = resolve(import.meta.dirname, '..')
const tool = resolve(pkg, '../../tools/sync-seo-evidence.mjs')

function runCheck(target: string) {
  return spawnSync(process.execPath, [tool, '--check', '--target', target], {
    encoding: 'utf8',
    windowsHide: true,
  })
}

function copyPackage(): string {
  const dir = mkdtempSync(join(tmpdir(), 'knowledge-'))
  for (const path of ['content', 'src/corpus.json', 'lock.json', 'NOTICE', 'LICENSE-CONTENT']) {
    cpSync(join(pkg, path), join(dir, path), { recursive: true })
  }
  return dir
}

await test('the knowledge version is set, pinned and stable', () => {
  const lock = JSON.parse(readFileSync(join(pkg, 'lock.json'), 'utf8')) as Record<string, unknown>
  const version = knowledgeVersion()
  assert.match(version.version, /^\d+\.\d+\.\d+\+[0-9a-f]{7}$/)
  assert.equal(version.version, lock['version'])
  assert.equal(version.version, `${version.upstreamVersion}+${version.commit.slice(0, 7)}`)
  assert.match(version.commit, /^[0-9a-f]{40}$/)
  assert.equal(version.license, 'CC-BY-4.0')
  assert.deepEqual(knowledgeVersion(), version)
  assert.equal(readTopic('cannibalization')?.version, version.version)
})

await test('all topics and skills are readable in at most 20 parts', () => {
  const topics = listTopics()
  assert.equal(topics.length, 19)
  assert.ok(topics.some((t) => t.topic === 'update-policy' && t.prefix === 'POL'))
  for (const topic of topics) {
    assert.ok(topic.title && topic.summary && topic.lastReviewed, topic.topic)
    assert.ok(topic.partCount >= 1 && topic.partCount <= KNOWLEDGE_MAX_PARTS, topic.topic)
    let joined = ''
    for (let n: number | null = 1; n !== null; n = readTopic(topic.topic, n)?.nextPart ?? null) {
      joined += readTopic(topic.topic, n)?.markdown ?? ''
    }
    assert.equal(joined, corpus.files[`knowledge/${topic.topic}.md`])
    assert.equal(readTopic(topic.topic, topic.partCount + 1), null)
  }
  const skills = listSkills()
  assert.ok(skills.length >= 24)
  assert.ok(skills.some((s) => s.skill === 'seo-knowledge'))
  assert.ok(skills.some((s) => s.skill === 'crawlfoundry-tasks' && s.version && s.description))
  assert.ok(!skills.some((s) => ['conductor', 'maker', 'reviewer', 'watcher'].includes(s.skill)))
  for (const skill of skills) {
    assert.ok(skill.partCount >= 1 && skill.partCount <= KNOWLEDGE_MAX_PARTS, skill.skill)
    assert.ok(readSkill(skill.skill)?.markdown.startsWith('---\nname: ' + skill.skill))
    for (const id of skill.ruleIds) assert.ok(getRule(id), `${skill.skill} cites unknown ${id}`)
  }
  assert.equal(readTopic('unknown'), null)
})

await test('a rule is found by its ID', () => {
  const rule = getRule('CAN-001')
  assert.equal(rule?.topic, 'cannibalization')
  assert.equal(rule?.tier, 'C')
  assert.equal(rule?.chapterTitle, 'What it is and when it matters')
  assert.deepEqual(
    rule?.sourceDetails.map((s) => s.id),
    ['S13', 'S15', 'S16', 'S20'],
  )
  assert.match(rule?.statement ?? '', /^Cannibalization means /)
  assert.equal(getRule(' can-001 ')?.id, 'CAN-001')
  assert.equal(getRule('CAN-999'), null)
  const [first] = searchKnowledge('CAN-001')
  assert.equal(first?.kind, 'rule')
  assert.equal(first?.id, 'CAN-001')
  assert.equal(searchKnowledge('can-001')[0]?.id, 'CAN-001')
})

await test('search covers titles and text and needs every word', () => {
  assert.equal(searchKnowledge('cannibalization')[0]?.id, 'cannibalization')
  const hits = searchKnowledge('canonical redirect', { limit: 50 })
  assert.ok(hits.length > 0)
  for (const hit of hits.filter((h) => h.kind === 'rule')) {
    const statement = getRule(hit.id)?.statement.toLowerCase() ?? ''
    assert.ok(statement.includes('canonical') && statement.includes('redirect'), hit.id)
  }
  assert.ok(searchKnowledge('seo-review').some((h) => h.kind === 'skill' && h.id === 'seo-review'))
  assert.deepEqual(searchKnowledge('   '), [])
  assert.equal(searchKnowledge('the', { limit: 5 }).length, 5)
})

await test('a chapter is read by its ID', () => {
  const topic = listTopics().find((t) => t.topic === 'cannibalization')
  const chapter = topic?.chapters.find((c) => c.title === 'Choosing the fix')
  assert.equal(chapter?.id, 'choosing-the-fix')
  const detail = getChapter('cannibalization', 'choosing-the-fix')
  assert.match(detail?.markdown ?? '', /^## Choosing the fix\n/)
  assert.ok((detail?.ruleIds.length ?? 0) > 0)
  assert.equal(getChapter('cannibalization', 'missing'), null)
})

await test('--check accepts the copy and fails on a hand edit, a missing or an extra file', () => {
  const ok = runCheck(pkg)
  assert.equal(ok.status, 0, ok.stderr)
  const dir = copyPackage()
  try {
    assert.equal(runCheck(dir).status, 0)
    const file = join(dir, 'content/knowledge/cannibalization.md')
    const original = readFileSync(file, 'utf8')
    writeFileSync(file, original.replace('`CAN-001` Cannibalization', '`CAN-001` Edited'))
    const edited = runCheck(dir)
    assert.notEqual(edited.status, 0)
    assert.match(edited.stderr, /changed by hand content\/knowledge\/cannibalization\.md/)
    assert.match(edited.stderr, /out of date src\/corpus\.json/)
    writeFileSync(file, original)
    writeFileSync(join(dir, 'content/knowledge/extra.md'), 'extra\n')
    assert.match(runCheck(dir).stderr, /not in lock\.json content\/knowledge\/extra\.md/)
    rmSync(join(dir, 'content/knowledge/extra.md'))
    rmSync(join(dir, 'NOTICE'))
    assert.notEqual(runCheck(dir).status, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
