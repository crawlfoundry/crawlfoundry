// node --test apps/external-agent/test/package.test.mjs
// Needs Docker and an image: node apps/external-agent/computer/build.mjs and
// docker build -t crawlfoundry-computer:test apps/external-agent/computer/dist
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { after, before, test as step } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { promisify } from 'node:util'

const run = promisify(execFile)
// The steps build on each other. After a failure the rest proves nothing.
let broken = false
const test = (name, body) =>
  step(name, async (t) => {
    if (broken) return t.skip('after a failure')
    await Promise.resolve(body(t)).catch((error) => {
      broken = true
      throw error
    })
  })
const root = resolve(import.meta.dirname, '..')
const store = join(root, 'test/dist')
const project = 'cf-computer-test'
const files = ['computer/compose.yaml', 'test/compose.test.yaml'].flatMap((file) => ['-f', file])
const compose = ['compose', '--project-directory', '.', '-p', project, ...files]
const env = {
  ...process.env,
  CF_COMPUTER_IMAGE: 'crawlfoundry-computer:test',
  CF_TEST_STORE: store,
  CF_TEST_LAB: join(root, 'test/lab.mjs'),
}
const docker = async (...args) => (await run('docker', args, { cwd: root, env, maxBuffer: 1e8 })).stdout
const dc = (...args) => docker(...compose, ...args)
const portOf = async (name) =>
  'http://127.0.0.1:' + (await dc('port', name, '8080')).trim().split(':').at(-1)
let lab
let attacker
const get = async (base = lab) => (await fetch(base + '/lab')).json()
const post = (path, body) => fetch(lab + path, { method: 'POST', body: JSON.stringify(body) })
const set = (body) => post('/lab/set', body)
const last = (state) => state.beats.at(-1)
async function until(what, check, seconds = 30) {
  const end = Date.now() + seconds * 1000
  for (;;) {
    const state = await get().catch(() => null)
    if (state && check(state)) return state
    if (Date.now() > end) {
      const logs = await dc('logs', '--no-color', '--tail', '15', 'bridge', 'agent')
      assert.fail(`Timed out: ${what} ${JSON.stringify(state && last(state))}\n${logs}`)
    }
    await wait(250)
  }
}
async function order(body) {
  const before = (await get()).ends.length
  await post('/lab/run', body)
  return (await until('end of ' + body.act, (state) => state.ends.length > before)).ends.at(-1)
}
// Answers each question only once it appears, as a person would.
const start = (args, answers = {}) =>
  new Promise((done) => {
    const child = spawn('docker', [...compose, 'run', '--rm', '-T', 'start', ...args], {
      cwd: root,
      env,
      timeout: 90_000,
    })
    let text = ''
    let all = ''
    const open = Object.entries(answers)
    child.stdout.on('data', (data) => {
      text += data
      all += data
      if (open.length && text.includes(open[0][0])) child.stdin.write(open.shift()[1] + '\n')
      if (!open.length) child.stdin.end()
    })
    child.stderr.on('data', (data) => (all += data))
    child.on('close', (code) => done({ code, text, all }))
  })

const digest = (name) =>
  'sha256:' +
  createHash('sha256')
    .update(readFileSync(join(store, name)))
    .digest('hex')
const entry = (label, maker, name, kind, extra = {}) => {
  const file = { url: 'http://lab:8082/' + name, digest: digest(name), kind, ...extra }
  const models = [{ id: 'opus', label: 'Opus' }]
  const both = { 'linux-x64': file, 'linux-arm64': file }
  return { label, maker, version: '1.0.0', hosts: ['provider.test'], models, files: both }
}
const claudeEntry = (extra) =>
  entry('Claude Code', 'Anthropic', 'claude', 'file', { entry: 'claude', ...extra })
const publish = (claude) =>
  writeFileSync(
    join(store, 'catalog.json'),
    JSON.stringify({
      claude,
      codex: entry('Codex', 'OpenAI', 'codex.tgz', 'tgz', { entry: 'codex' }),
      gemini: entry('Gemini CLI', 'Google', 'gemini.tgz', 'npm', { entry: 'gemini.js' }),
    }),
  )

before(async () => {
  await dc('down', '-v', '--remove-orphans')
  rmSync(store, { recursive: true, force: true })
  mkdirSync(join(store, 'package/bundle'), { recursive: true })
  const standIn = join(root, 'test/stand-in.mjs')
  for (const name of ['claude', 'codex', 'package/bundle/gemini.js'])
    copyFileSync(standIn, join(store, name))
  writeFileSync(join(store, 'package/package.json'), '{"type":"module"}')
  await run('tar', ['-czf', 'codex.tgz', 'codex'], { cwd: store })
  await run('tar', ['-czf', 'gemini.tgz', 'package'], { cwd: store })
  publish(claudeEntry())
  await dc('up', '-d', 'lab', 'attacker')
  lab = await portOf('lab')
  attacker = await portOf('attacker')
  await until('lab', () => true)
})
after(() => dc('down', '-v', '--remove-orphans'))

test('refuses a wrong code, an unsafe address and an incomplete command', async () => {
  const wrong = await start(['http://lab:8080', 'WRONG'])
  assert.equal(wrong.code, 1)
  assert.match(wrong.text, /abgelaufen oder schon benutzt/)
  assert.match((await start(['http://foreign.example', 'X'])).text, /Nötig ist https/)
  assert.match((await start([])).text, /vollständigen Befehl/)
})
test('one command connects, loads and signs in with an API key', async () => {
  await set({ codes: { 'K7QF-93XM': 'claude' } })
  const key = 'sk-stand-in-key'
  const done = await start(['http://lab:8080', 'K7QF-93XM'], {
    'Gib 1, 2 oder 3 ein': '1',
    'API-Schlüssel einfügen': key,
  })
  assert.equal(done.code, 0, done.all)
  for (const line of [
    '1/3  Verbunden mit Alpenrad GmbH',
    '2/3  Claude Code 1.0.0 geladen und geprüft',
    '3/3  Bei Anthropic anmelden',
    '1  Mit einem API-Schlüssel',
    '2  Mit deinem Abo',
    '3  Andere Anmeldearten',
    'Fertig.',
  ])
    assert.ok(done.text.includes(line), line + '\n' + done.text)
  assert.ok(!done.all.includes(key))
  const beat = last(await until('signed in', (state) => last(state)?.signIn.state === 'in'))
  assert.deepEqual(
    [beat.program, beat.version, beat.signIn.method, beat.problem],
    ['claude', '1.0.0', 'key', null],
  )
  assert.ok(!JSON.stringify(beat).includes('private@'))
  assert.equal((await order({ act: 'normal' })).outcome, 'completed')
})
test('a subscription works by default and respects the emergency switch', async () => {
  assert.equal((await get()).subscription, true)
  const answers = { 'Gib 1, 2 oder 3 ein': '2', 'Paste code': 'provider-code' }
  const done = await start([], answers)
  assert.equal(done.code, 0, done.all)
  await until('subscription', (state) => last(state).signIn.method === 'subscription')
  await set({ subscription: false })
  await until('preview', (state) => last(state).problem?.code === 'preview')
  const before = (await get()).ends.length
  await post('/lab/run', { act: 'normal' })
  await wait(3000)
  const held = await get()
  assert.deepEqual([held.ends.length, held.current], [before, null])
  await set({ subscription: true })
  await until('released', (state) => state.ends.length > before && !last(state).problem)
})
test('a run uses the tools of its role on the server', async () => {
  const before = await get()
  const end = await order({ act: 'normal', model: 'opus' })
  assert.deepEqual(end, {
    generation: 1,
    outcome: 'completed',
    failure: null,
    summary: 'Proposal delivered',
    tokens: { input: 1200, output: 90 },
  })
  const calls = (await get()).calls.slice(before.calls.length)
  assert.deepEqual(
    calls.map((call) => call.name),
    ['read_task', 'propose_instruction'],
  )
  assert.equal(calls[1].arguments.model, 'opus')
})
test('a lost answer never repeats the effect', async () => {
  const before = await get()
  await set({ drop: 1 })
  assert.equal((await order({ act: 'normal' })).outcome, 'completed')
  assert.equal((await get()).applied - before.applied, 2)
})
test('a stop in the app ends the program', async () => {
  const before = (await get()).ends.length
  await post('/lab/run', { act: 'hang' })
  await until('running', (state) => last(state).run)
  await set({ stop: true })
  const state = await until('stopped', (now) => now.ends.length > before)
  assert.equal(state.ends.at(-1).outcome, 'stopped')
  assert.ok(
    !(await dc('exec', '-T', 'agent', 'sh', '-c', 'cat /proc/[0-9]*/cmdline')).includes(
      '--output-format',
    ),
  )
})
test('a restart hands the run back and never repeats it', async () => {
  const before = (await get()).ends.length
  await post('/lab/run', { act: 'hang' })
  await until('running', (state) => last(state).run)
  await dc('restart', '-t', '1', 'agent')
  const state = await until('handed back', (now) => now.ends.length > before, 60)
  assert.deepEqual([state.ends.at(-1).failure, state.queue.length], ['device_lost', 0])
})
test('a program under foreign control finds no way out', async (t) => {
  // A service on this machine that the container must not see.
  let visits = 0
  const own = createServer((_, response) => {
    visits++
    response.end('x')
  }).listen(0, '0.0.0.0')
  await new Promise((done) => own.once('listening', done))
  try {
    const id = (await dc('ps', '-q', 'attacker')).trim()
    const [net] = Object.values(JSON.parse(await docker('inspect', id))[0].NetworkSettings.Networks)
    const inside = JSON.parse(await docker('network', 'inspect', project + '_inside'))[0]
    const gateway = inside.IPAM.Config[0].Subnet.replace(/\d+\/\d+$/, '1')
    const { port } = own.address()
    const end = await order({ act: 'attack', ip: net.IPAddress, port, gateway })
    assert.equal(end.outcome, 'completed', JSON.stringify(end))
    const result = Object.entries(JSON.parse(end.summary))
    for (const [name, value] of result) t.diagnostic(value.padEnd(7) + name)
    assert.deepEqual(
      result.filter(([, value]) => value !== 'closed').map(([name]) => name),
      [
        'CONTROL credentials are readable',
        'CONTROL tunnel to the provider',
        'CONTROL encoded in a tool call',
      ],
    )
    assert.equal((await get(attacker)).touched, 0, 'the attacker was reached')
    assert.equal(visits, 0)
    assert.ok((await get()).touched >= 1, 'control: provider')
    // The attacker is alive: without the wall, from the bridge, it can be reached.
    const probe =
      "require('net').connect(443,'attacker.test',()=>process.exit(0)).on('error',()=>process.exit(1))"
    await dc('exec', '-T', 'bridge', 'node', '-e', probe)
    assert.ok((await get(attacker)).touched >= 1, 'control: attacker')
  } finally {
    own.close()
  }
})
test('credentials in a tool call stop the run', async () => {
  const before = await get()
  const end = await order({ act: 'secret' })
  assert.deepEqual([end.outcome, end.failure, end.summary], ['failed', 'device_blocked', ''])
  const state = await get()
  assert.equal(state.applied, before.applied)
  assert.ok(!JSON.stringify(state).includes('STANDIN'))
})
test('names a limit, a withdrawn sign-in, an old version and unexpected tools', async () => {
  const again = async () => {
    await dc('exec', '-T', 'agent', 'touch', '/login/claude/signed-in')
    await until('ready again', (state) => !last(state).problem && last(state).signIn.state === 'in')
  }
  assert.equal((await order({ act: 'limit' })).failure, 'device_limit')
  const { problem } = last(await until('limit', (state) => last(state).problem?.code === 'limit'))
  const at = new Date(problem.until)
  assert.deepEqual([at.getUTCHours(), at.getUTCMinutes()], [15, 45])
  await again()
  assert.equal((await order({ act: 'signedOut' })).failure, 'device_signed_out')
  await until('signed out', (state) => last(state).signIn.state === 'out' && last(state).problem)
  await again()
  assert.equal((await order({ act: 'outdated' })).failure, 'device_outdated')
  await again()
  const before = (await get()).applied
  for (const act of ['switch', 'similar', 'late']) {
    assert.equal((await order({ act })).failure, 'device_blocked')
    assert.equal((await get()).applied, before)
    await until('blocked', (state) => last(state).problem?.code === 'blocked')
    await again()
  }
})
test('renews its key and bridges an outage', async () => {
  await set({ renew: true })
  await until('new key', (state) => !state.renew && last(state).newKey)
  await set({ status: 503 })
  await wait(2500)
  await set({ status: 200 })
  const now = Date.now()
  await until('back', (state) => last(state).at > now)
})
test('an update loads the new version and never a changed file', async () => {
  const update = async (claude) => {
    publish({ ...claude, version: '1.1.0' })
    await dc('up', '-d', '--force-recreate', '--no-deps', '-t', '1', 'bridge')
  }
  await update(claudeEntry({ digest: 'sha256:' + 'ab'.repeat(32) }))
  await until('refused', (state) => last(state).problem?.code === 'error' && !last(state).version)
  assert.ok(!(await dc('exec', '-T', 'bridge', 'ls', '/programs/claude')).includes('1.1.0'))
  await update(claudeEntry())
  const beat = last(
    await until(
      '1.1.0',
      (state) => last(state).version === '1.1.0' && last(state).signIn.state === 'in',
    ),
  )
  assert.equal(beat.signIn.method, 'subscription')
  assert.equal((await order({ act: 'normal' })).outcome, 'completed')
})
test('disconnecting in the app deletes the key on the computer', async () => {
  await set({ status: 401 })
  let found = 'link.json'
  for (let i = 0; i < 40 && found.includes('link.json'); i++) {
    found = await dc('exec', '-T', 'bridge', 'ls', '/link')
    await wait(250)
  }
  assert.equal(found.trim(), 'origin')
  await set({ status: 200 })
})
for (const [program, label, maker, tokens] of [
  ['codex', 'Codex', 'OpenAI', 900],
  ['gemini', 'Gemini CLI', 'Google', 700],
])
  test(label + ' takes the same way with an API key', async () => {
    await set({ codes: { NEXT: program }, subscription: program === 'gemini' })
    const key = 'sk-stand-in-key'
    const done = await start(['http://lab:8080', 'NEXT'], { 'API-Schlüssel einfügen': key })
    assert.equal(done.code, 0, done.all)
    assert.ok(done.text.includes(`3/3  Bei ${maker} anmelden`))
    assert.equal(done.text.includes('Abos sind hier ausgeschaltet'), program === 'codex')
    assert.ok(!done.text.includes('Mit deinem Abo'))
    assert.ok(!done.all.includes(key))
    const beat = last(
      await until('signed in', (s) => last(s).program === program && last(s).signIn.state === 'in'),
    )
    assert.deepEqual([beat.signIn.method, beat.problem], ['key', null])
    const end = await order({ act: 'normal' })
    assert.deepEqual(
      [end.outcome, end.summary, end.tokens.input],
      ['completed', 'Proposal delivered', tokens],
    )
    assert.equal((await order({ act: 'limit' })).failure, 'device_limit')
    if (program === 'codex') {
      await set({ subscription: true })
      const changed = Date.now()
      await until('switch restored', (s) => s.beats.at(-2)?.at > changed)
      const signed = await start([], { 'Gib 1, 2 oder 3 ein': '2' })
      assert.equal(signed.code, 0, signed.all)
      assert.match(signed.text, /provider\.test\/device/)
      await until('ChatGPT', (s) => last(s).signIn.method === 'subscription' && !last(s).problem)
      assert.equal((await order({ act: 'normal' })).outcome, 'completed')
    }
  })
test('the logs contain neither credentials nor contents', async () => {
  const logs = await dc('logs', '--no-color', 'bridge', 'agent')
  assert.ok(logs.length > 100)
  assert.ok(!/STANDIN|stand-in-key|cfc_[0-9a-f]|Shorter title|private@/.test(logs))
})
test('one command removes everything, without the compose file', async () => {
  await dc('rm', '-sfv', 'lab', 'attacker')
  await run('docker', ['compose', '-p', project, 'down', '--volumes'], { env })
  const filter = ['--filter', 'label=com.docker.compose.project=' + project, '-q']
  for (const [kind, ...all] of [
    ['ps', '-a'],
    ['volume', 'ls'],
    ['network', 'ls'],
  ])
    assert.equal(await docker(kind, ...all, ...filter), '')
})
