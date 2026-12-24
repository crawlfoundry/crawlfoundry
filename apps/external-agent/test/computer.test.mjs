import assert from 'node:assert/strict'
import { test } from 'node:test'
import { adapters, classify, resets, toolName } from '../src/computer/programs.ts'
import { looksSecret, Status } from '../src/computer/protocol.ts'
import { originOf } from '../src/computer/remote.ts'

// Rules of the computer package without Docker. The whole package runs in
// package.test.mjs.

// Wednesday, 23 December 2026, 14:00 UTC
const now = Date.UTC(2026, 11, 23, 14)

test('a provider message becomes one of our codes and never leaves as text', () => {
  const cases = [
    ['Not logged in · Please run /login', 'signed_out'],
    ['Invalid API key · Fix external API key', 'signed_out'],
    ["You've hit your session limit · resets 3:45pm", 'limit'],
    ['You exceeded your current quota, please check your plan', 'limit'],
    ['This model requires a newer version of Codex', 'outdated'],
    ['Something nobody documented', 'error'],
  ]
  for (const [message, code] of cases) {
    const found = classify(message, now)
    assert.equal(found.code, code, message)
    assert.deepEqual(Object.keys(found).sort(), ['code', 'until'])
  }
})

test('the end of a limit is the next matching time in UTC', () => {
  assert.equal(resets('resets 3:45pm', now), Date.UTC(2026, 11, 23, 15, 45))
  assert.equal(resets('resets 9am', now), Date.UTC(2026, 11, 24, 9))
  assert.equal(resets('resets Mon 12:00am', now), Date.UTC(2026, 11, 28))
  assert.equal(resets('try again later', now), null)
})

test('every program starts without its own tools and only with those of the run', () => {
  const run = {
    system: 'System',
    input: 'Input',
    model: 'some-model',
    tools: [{ name: 'read_task' }, { name: 'finish' }],
    limits: { rounds: 30, runMs: 60_000 },
  }
  const files = { system: '/work/system.txt', mcp: '/work/mcp.json' }
  const claude = adapters.claude.args(run, files)
  assert.equal(claude[claude.indexOf('--tools') + 1], '')
  assert.equal(
    claude[claude.indexOf('--allowedTools') + 1],
    [toolName('read_task'), toolName('finish')].join(','),
  )
  assert.ok(claude.includes('--strict-mcp-config'))
  const codex = adapters.codex.args(run, files)
  for (const value of ['features.shell_tool=false', 'web_search="disabled"', 'approval_policy="never"'])
    assert.ok(codex.includes(value), value)
  for (const [name, adapter] of Object.entries(adapters)) {
    const args = adapter.args(run, files)
    assert.equal(args[args.indexOf('--model') + 1], 'some-model', name)
    assert.ok(!adapter.args({ ...run, model: null }, files).includes('--model'), name)
    // The order travels through the input stream, never on the command line.
    assert.ok(!args.some((value) => value.includes('Input')), name)
    assert.ok(!/bypass|yolo|dangerously/i.test(args.join(' ')), name)
  }
  // Google allows keys only.
  assert.equal(adapters.gemini.signIn, null)
})

test('credentials are recognized before they could leave the computer', () => {
  for (const text of [
    'sk-ant-' + 'a'.repeat(40),
    'AIza' + 'b'.repeat(35),
    'cfc_' + 'c'.repeat(64),
    '{"refresh_token":"x"}',
  ])
    assert.equal(looksSecret(text), true, text.slice(0, 8))
  assert.equal(looksSecret('Shorten the title of https://garden.example/roses'), false)
  const status = { signIn: { state: 'in', method: 'key', until: null }, problem: null }
  assert.equal(Status.safeParse(status).success, true)
  assert.equal(Status.safeParse({ ...status, email: 'person@garden.example' }).success, false)
})

test('the package talks to https or to an installation on this very computer', () => {
  assert.equal(originOf('https://app.garden.example/path'), 'https://app.garden.example')
  assert.equal(originOf('http://localhost:3101'), 'http://localhost:3101')
  for (const raw of ['http://app.garden.example', 'https://user:pass@garden.example', 'ftp://localhost'])
    assert.throws(() => originOf(raw), raw)
})
