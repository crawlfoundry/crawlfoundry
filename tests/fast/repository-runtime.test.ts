import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { test } from 'node:test'
import { build } from 'esbuild'
import type { Installation } from '../../deploy/config.ts'
import type * as Runtime from '../../deploy/sandbox/runtime.ts'

// Keep the Docker inventory, identity checks and rollback in the bundle.
// The journal, Compose operations and image probes have independent coverage.
const code = await build({
  stdin: {
    contents: "export * from './deploy/sandbox/runtime.ts';export {lab} from './fixture.ts'",
    resolveDir: process.cwd(),
  },
  platform: 'node',
  format: 'esm',
  bundle: true,
  write: false,
  plugins: [
    {
      name: 'repository-runtime',
      setup(b) {
        b.onResolve({ filter: /^\.{1,2}\/(fixture|prepare|agent|config|docker)\.ts$/ }, () => ({
          path: 'test',
          namespace: 'fixture',
        }))
        b.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
          contents: `
      const rows = new Map()
      export const lab = { trace:[], phase:'idle', fail:'', rows, restart:false, interrupt:'' }
      export const repositoryPhase = () => lab.phase
      export const restoreAppPending = () => lab.restart
      export const prepareRepositoryHost = () => {
        lab.phase='prepared'
        return {agent:'agent.yaml', repository:'overlay'}
      }
      export const markRepository = (_, phase, restore = false) => {
        lab.phase = phase
        lab.restart = restore
      }
      export const rememberRepositorySocket = (_, key) => lab.trace.push('socket '+key)
      export const releaseRepositoryHost = () => {
        if (lab.restart || lab.interrupt==='release') throw Error('Pending release')
        lab.phase = 'idle'
      }
      export const startAgent = (_, launch) => launch(['up','agent'])
      export const checkProviderFiles = () => {}
      export const runningImage = () => true
      export function compose(i, args, stdin) {
        const name = args.at(-1)
        if (!stdin) {
          if (!args.includes('--wait') || args.includes('--force-recreate')) throw Error('Unsafe restart')
          if (lab.interrupt==='normal') throw Error('Normal app unavailable')
          return lab.trace.push('normal '+name)
        }
        if (stdin !== 'overlay' || args[3] !== '-') throw Error('profile')
        const id = ['app','github','agent'].indexOf(name).toString().repeat(64)
        lab.trace.push(name)
        if (name==='app' && !lab.restart) throw Error('Missing restore intent')
        if (name==='app' && lab.fail==='create') throw Error('App creation interrupted')
        rows.set(id,[id,i.id,i.home,name,i.epoch,true,lab.fail===name?'unhealthy':'healthy','+'])
      }
      export function execute(args){
        const id=args.at(-1)
        if (args[1]==='ls') return [...rows.keys()].join('\\n')
        if (args[1]==='inspect') return [...rows.values()].map(r=>JSON.stringify(r)).join('\\n')
        const row=rows.get(id)
        lab.trace.push(args[1]+' '+row[3])
        if (lab.interrupt===args[1]+' '+row[3]) throw Error('Interrupted stop')
        if (args[1]==='stop') row[5]=false
        else if (args[1]==='rm'&&!row[5]) rows.delete(id)
        else throw Error('Unexpected change')
      }`,
        }))
      },
    },
  ],
})
const { lab, startRepository, stopRepository } = (await import(
  'data:text/javascript;base64,' + Buffer.from(code.outputFiles[0]!.contents).toString('base64')
)) as typeof Runtime & {
  lab: {
    trace: string[]
    phase: string
    fail: string
    rows: Map<string, unknown[]>
    restart: boolean
    interrupt: string
  }
}
const installation = {
  id: 'cf0',
  epoch: randomUUID(),
  home: realpathSync('.'),
  images: {},
  agentKeyMode: 'isolated',
} as Installation

await test('start only after both sockets, stop on a specific epoch and never restart on full shutdown', async () => {
  await startRepository(installation)
  assert.deepEqual(lab.trace, ['github', 'socket github', 'app', 'socket repository', 'agent'])
  assert.equal(lab.phase, 'active')
  lab.trace = []
  await assert.rejects(startRepository(installation))
  await assert.rejects(stopRepository({ ...installation, epoch: randomUUID() }))
  await assert.rejects(stopRepository({ ...installation, id: 'cf1' }))
  assert.deepEqual(lab.trace, [])
  await stopRepository(installation)
  assert.deepEqual(lab.trace, [
    'stop agent',
    'rm agent',
    'stop app',
    'rm app',
    'stop github',
    'rm github',
    'normal app',
  ])
  assert.deepEqual(await stopRepository(installation), { status: 'idle' })
  for (const full of [true, false]) {
    await startRepository(installation)
    lab.trace = []
    if (!full) for (const row of lab.rows.values()) row[5] = false
    await stopRepository(installation, !full)
    assert.equal(lab.trace.includes('normal app'), false)
    assert.equal(lab.rows.size, 0)
  }
})
await test('only the regular GitHub service of this installation is no leftover of this profile', async () => {
  const own = installation.id + '_github-socket'
  const plain = (id: string, name: string, mounts: string, owner = '') =>
    lab.rows.set(id.repeat(64), [
      id.repeat(64),
      installation.id,
      installation.home,
      name,
      owner,
      true,
      'healthy',
      mounts,
    ])
  plain('8', 'app', own)
  plain('9', 'github', own)
  lab.trace = []
  assert.deepEqual(await stopRepository(installation), { status: 'idle' })
  assert.deepEqual(lab.trace, [])
  assert.equal(lab.rows.size, 2)
  // The name alone proves nothing: host folders, no volume, one of another project,
  // two at once, another service or a container marked by an earlier profile.
  for (const [name, mounts, owner] of [
    ['github', '+'],
    ['github', ''],
    ['github', 'other_github-socket'],
    ['github', own + own],
    ['agent', own],
    ['github', own, randomUUID()],
  ] as const) {
    plain('9', name, mounts, owner)
    await assert.rejects(stopRepository(installation), /repository service binding/, name + mounts)
  }
  // A leftover of the profile itself is still stopped and removed.
  plain('9', 'github', '+', installation.epoch)
  lab.trace = []
  await stopRepository(installation, true)
  assert.ok(lab.trace.includes('stop github') && lab.trace.includes('rm github'))
  assert.deepEqual(
    [...lab.rows.values()].map((row) => row[3]),
    ['app'],
  )
  lab.rows.clear()
})
await test('credential service, app and agent failures roll back without starting any later service', async () => {
  for (const name of ['github', 'app', 'agent']) {
    lab.trace = []
    lab.fail = name
    await assert.rejects(startRepository(installation), /service and image/)
    assert.equal(lab.trace.includes('agent'), name === 'agent')
    assert.equal(lab.trace.includes('normal app'), name !== 'github')
    assert.equal(lab.rows.size, 0)
    assert.equal(lab.phase, 'idle')
  }
  lab.trace = []
  lab.fail = 'create'
  await assert.rejects(startRepository(installation), /App creation interrupted/)
  assert.equal(lab.trace.at(-1), 'normal app')
  assert.equal(lab.phase, 'idle')
  lab.fail = ''
})

await test('a retry restores the previous running app once after a partially completed stop', async () => {
  for (const step of ['rm app', 'rm github', 'normal', 'release']) {
    await startRepository(installation)
    assert.equal(lab.restart, false)
    lab.trace = []
    lab.interrupt = step
    await assert.rejects(stopRepository(installation))
    assert.equal(lab.phase, 'stopping')
    assert.equal(lab.restart, step !== 'release')
    lab.interrupt = ''
    await stopRepository(installation)
    assert.equal(lab.phase, 'idle')
    assert.equal(lab.rows.size, 0)
    assert.equal(lab.trace.filter((call) => call === 'normal app').length, 1)
  }
})

await test('explicit shutdown cancels a pending app restart, including orphan cleanup without a prior journal', async () => {
  for (const orphan of [false, true]) {
    await startRepository(installation)
    if (orphan) lab.phase = 'idle'
    lab.trace = []
    lab.interrupt = 'normal'
    await assert.rejects(stopRepository(installation), /Normal app unavailable/)
    assert.equal(lab.restart, true)
    lab.interrupt = ''
    await stopRepository(installation, false)
    assert.equal(lab.phase, 'idle')
    assert.equal(lab.restart, false)
    assert.equal(lab.trace.includes('normal app'), false)
  }
})
