// Every state and reason of an own AI has a sentence and a next step in both languages.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { gunzipSync } from 'node:zlib'
import { starterCommand, starterPath } from '@crawlfoundry/contracts/computer'
import { PersonalAi, type PersonalWay } from '@crawlfoundry/contracts/ai-payer'
import { message } from '../../apps/external-agent/src/starter/messages.ts'
import { aiConnectMessages } from '../../apps/web/src/ai-connect-messages.ts'
import { caseOf, leaving, offered, payerOf, sightOf, ways } from '../../apps/web/src/ai-connect-state.ts'

const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }
const reopen = starterCommand('https://garden.example')

await test('the starter is a reproducible npm tarball for this installation', async () => {
  const url = new URL('../../apps/external-agent/src/starter/build.mjs', import.meta.url)
  const { buildStarter } = (await import(url.href)) as {
    buildStarter: () => Promise<{ fileName: string; source: Buffer }>
  }
  const { fileName, source } = await buildStarter()
  assert.equal(fileName, `starter-${version}.tgz`)
  assert.equal(starterPath, '/' + fileName)
  const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
  assert.equal(sha((await buildStarter()).source), sha(source))
  const tar = gunzipSync(source)
  let offset = 0
  for (const name of ['package.json', 'starter.mjs', 'LICENSE']) {
    const header = tar.subarray(offset, offset + 512)
    const octal = (start: number, length: number) =>
      Number.parseInt(header.toString('ascii', start, start + length), 8)
    assert.equal(header.toString('ascii', 0, header.indexOf(0)), 'package/' + name)
    assert.equal(header.toString('ascii', 257, 263), 'ustar\0')
    assert.equal(header.toString('ascii', 263, 265), '00')
    assert.equal(header[156], 48)
    assert.equal(octal(100, 8), name === 'starter.mjs' ? 0o755 : 0o644)
    assert.equal(octal(136, 12), 0)
    const checksum = Buffer.from(header)
      .fill(32, 148, 156)
      .reduce((sum, byte) => sum + byte, 0)
    assert.equal(octal(148, 8), checksum)
    const size = octal(124, 12)
    const data = tar.subarray(offset + 512, offset + 512 + size)
    if (name === 'package.json') {
      const pkg = JSON.parse(data.toString()) as Record<string, unknown>
      assert.equal(pkg.name, 'crawlfoundry-starter')
      assert.equal(pkg.private, true)
      assert.equal(pkg.version, version)
      assert.deepEqual(pkg.bin, { 'cf-starter': './starter.mjs' })
    } else if (name === 'starter.mjs') assert.match(data.toString(), /^#!\/usr\/bin\/env node\n/)
    else assert.deepEqual(data, readFileSync('LICENSE'))
    offset += 512 + Math.ceil(size / 512) * 512
  }
  assert.deepEqual(tar.subarray(offset), Buffer.alloc(1024))
})

await test('the starter says what is missing before it connects', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'starter-'))
  try {
    const url = new URL('../../apps/external-agent/src/starter/build.mjs', import.meta.url)
    const { buildStarter } = (await import(url.href)) as {
      buildStarter: (output: string) => Promise<unknown>
    }
    await buildStarter(dir)
    const home = { HOME: dir, USERPROFILE: dir, APPDATA: dir }
    const start = (...args: string[]) => {
      const run = spawnSync(process.execPath, [join(dir, 'starter.mjs'), ...args], {
        ...{ cwd: dir, encoding: 'utf8', timeout: 20_000, env: { ...process.env, ...home } },
      })
      return [run.status, run.stderr.trim()]
    }
    assert.deepEqual(start(), [1, message.unpaired])
    assert.deepEqual(start('http://127.0.0.1:9', 'OLD'), [1, message.code])
    await mkdir(join(dir, '.crawl-foundry'))
    await writeFile(join(dir, '.crawl-foundry', 'starter.json'), '{}')
    assert.deepEqual(start(), [1, message.unpaired])
  } finally {
    await rm(dir, { recursive: true })
  }
})

await test('each installation supplies its own command', () => {
  for (const origin of ['http://127.0.0.1:3100', 'https://garden.example', 'https://team.example:8443'])
    assert.equal(starterCommand(origin), `npx --yes --allow-remote=all ${origin}/starter-${version}.tgz`)
})

const common = ['daily_limit', 'blocked', 'disconnected', 'not_known_yet']
const reasons: Record<PersonalWay, string[]> = {
  claude_computer: [
    ...common,
    ...['offline', 'working', 'expired', 'signed_out', 'limit', 'outdated', 'error'],
  ],
  chatgpt_plan: [
    ...common,
    ...[
      'cloud',
      'public_address',
      'operator',
      'setup',
      'reconnect',
      'quota',
      'ineligible',
      'unavailable',
    ],
  ],
  gemini_key: [...common, 'setup', 'reconnect', 'quota', 'unavailable'],
}
const words = aiConnectMessages as Record<string, readonly [string, string]>
const view = (way: PersonalWay, reason: string | null, wallet = false) => {
  const payer = { way, provider: way, ready: !reason, reason }
  return PersonalAi.parse({
    ...{ preferred: null, models: [], wallet, chat: payer, text: payer },
    ways: ways.map((name) => ({
      ...{ way: name, model: null, next: 'none' },
      connected: name === way && reason !== 'disconnected',
      state:
        name !== way || reason === 'disconnected' ? 'disconnected' : reason ? 'unavailable' : 'ready',
      reason: name === way ? reason : 'disconnected',
    })),
  })
}
const link = (way: PersonalWay, reason: string | null) =>
  view(way, reason).ways.find((item) => item.way === way)!

await test('every reason says what it is and what helps', () => {
  for (const way of ways)
    for (const reason of [null, ...reasons[way]]) {
      const name = way + ' ' + String(reason)
      const item = link(way, reason)
      const sight = sightOf(item, caseOf(item, undefined, false), true, reopen)
      const labels = [
        ...[sight.title, sight.text, ...(sight.note ? [sight.note[1]] : [])],
        ...(sight.facts ?? []).flat(),
        ...(sight.steps ?? []).flatMap((step) => ('label' in step ? [step.label] : [])),
      ]
      for (const label of labels) assert.equal(words[label]?.length, 2, name + ' ' + label)
      assert.ok(sight.steps?.length || sight.facts?.length, name + ' has a next step')
      // The card has room for three lines.
      assert.ok((sight.steps ?? sight.facts ?? []).length <= 3, name)
      const payer = payerOf(view(way, reason), 'chat')
      assert.ok(words[payer.who] && words[payer.state], name)
      assert.equal(payer.tone === 'good', reason === null, name)
      if (reason && !['not_known_yet', 'unavailable', 'error'].includes(reason))
        assert.notEqual(payer.state, 'myTrouble', name)
    }
  for (const sight of Object.values(leaving)) assert.equal(sight.facts?.length, 3)
})

await test('what only the starter or the device knows', () => {
  const claude = link('claude_computer', 'blocked')
  const starter = (state: 'blocked' | 'ready') => ({
    ...{ enabled: true, reopenCommand: reopen, orders: [], failures: [] },
    device: {
      ...{ id: '00e2312d-cd30-47d7-ad10-4d09695cadcf', platform: 'linux' as const, state },
      ...{ seenAt: 1, expiresAt: 2 },
    },
  })
  const refused = { ...starter('ready'), reopenCommand: null }
  assert.equal(caseOf(link('claude_computer', 'disconnected'), refused, false), 'setup')
  for (const state of ['unsafe', 'offline', 'error', 'unavailable']) {
    const step = sightOf(claude, state, true, reopen).steps?.[0]
    assert.deepEqual(step, { kind: 'command', value: reopen })
    assert.equal(sightOf(claude, state, true, null).steps, undefined)
  }
  assert.equal(caseOf(claude, starter('blocked'), false), 'unsafe')
  assert.equal(caseOf(claude, starter('ready'), false), 'blocked')
  assert.equal(caseOf(link('claude_computer', 'disconnected'), undefined, true), 'phone')
  assert.equal(caseOf(link('claude_computer', 'offline'), undefined, true), 'offline')
})

await test('ChatGPT is only offered to the operator, and never in the Cloud', () => {
  const names = (reason: string, operator: boolean) =>
    offered(view('chatgpt_plan', reason), operator).map(({ way }) => way)
  assert.ok(names('disconnected', true).includes('chatgpt_plan'))
  assert.ok(names('public_address', true).includes('chatgpt_plan'))
  const reading = view('chatgpt_plan', 'cloud')
  for (const item of reading.ways) item.connected = false
  assert.ok(!offered(reading, true).some(({ way }) => way === 'chatgpt_plan'))
  assert.ok(!names('disconnected', false).includes('chatgpt_plan'))
})

await test('a text waits for the own computer, a question does not', () => {
  const offline = view('claude_computer', 'offline')
  offline.text = { ...offline.text, ready: true, reason: null }
  assert.deepEqual(
    [payerOf(offline, 'text').ready, payerOf(offline, 'text').state, payerOf(offline, 'chat').ready],
    [true, 'myWaits', false],
  )
  const none = view('claude_computer', 'disconnected', true)
  none.chat = { way: 'wallet', provider: 'OpenRouter', ready: true, reason: null }
  assert.deepEqual([payerOf(none, 'chat').who, payerOf(none, 'chat').own], ['myNone', null])
})
