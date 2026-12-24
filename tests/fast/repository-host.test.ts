import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import type { Installation } from '../../deploy/config.ts'
import type * as Host from '../../deploy/sandbox/prepare.ts'

// Bundle the real journal and systemd state transitions. Redirect the host
// paths into the fixture and replace the process, owner and service boundary.
async function fixture(root: string) {
  const mock = join(root, 'test-host.mjs')
  const bundle = join(root, 'host.mjs')
  writeFileSync(
    mock,
    `
    import * as fs from 'fs'
    import { join } from 'node:path'
    import { createHash } from 'node:crypto'
    const dir=import.meta.dirname
    const unit=join(dir, 'cf-sandboxd.service')
    fs.writeFileSync(unit,'fixture')
    export const state = { invocation:'', starts:0, stops:0, plain:true, fail:false, live:false, down:null }
    export const directories = {
      github:{path:join(dir,'github'),uid:10001,mode:0o750,socket:'broker.sock'},
      repository:{path:join(dir,'repository'),uid:1000,mode:0o700,socket:'worker.sock'},
    }
    const map = (path) => {
      if (path === '/run/cf-repository.owner') return join(dir,'lease')
      if (path === '/etc/systemd/system/cf-sandboxd.service') return unit
      if (!path.startsWith(dir)) throw Error('Outside the fixture')
      return path
    }
    export const readFileSync=p=>fs.readFileSync(map(p),'utf8')
    export const writeFileSync=(p,...args)=>fs.writeFileSync(map(p),...args)
    export const unlinkSync=p=>fs.unlinkSync(map(p))
    export const chmodSync=p=>map(p)
    export const chownSync=p=>map(p)
    export {closeSync,fsyncSync,mkdirSync,realpathSync,renameSync,rmdirSync} from 'fs'
    export const openSync=(p,...args)=>fs.openSync(map(p),...args)
    export const linkSync=(src,dest)=>fs.linkSync(map(src),map(dest))
    export function lstatSync(p,opts) {
      const file=fs.lstatSync(map(p),opts)
      if (file) Object.assign(file,{uid:0,mode:0o100600})
      return file
    }
    export function requirePlainApp(){ if(!state.plain)throw Error('Broker still present') }
    export function requireReady(_, services) {
      if (services.includes(state.down)) throw Error('Stopped service')
    }
    export function requireRepositoryHost() {}
    export function repositoryProfile() {
      requirePlainApp()
      return {unit:createHash('sha256').update('fixture').digest('hex')}
    }
    export function socketDirectory(name,missing,endpoint) {
      const path=directories[name].path
      const dir=fs.lstatSync(path,{bigint:true,throwIfNoEntry:false})
      if(!dir)return
      if(fs.readdirSync(path).some(n=>!endpoint||n!==directories[name].socket))throw Error('Occupied directory')
      return [dir.dev,dir.ino,dir.birthtimeNs].join(':')
    }
    export function socketIdentity(name) {
      const endpoint=join(directories[name].path,directories[name].socket)
      const file=fs.lstatSync(endpoint,{bigint:true,throwIfNoEntry:false})
      if(file)return {endpoint,id:[file.dev,file.ino,file.birthtimeNs].join(':')}
    }
    export async function assertStale(){if(state.live)throw Error('Active socket')}
    export async function ready(){if(state.fail)throw Error('Socket unavailable')}
    export function spawnSync(command,args) {
      if(command!=='systemctl'||args.at(-1)!=='cf-sandboxd.service')throw Error('Unexpected service')
      if(args.includes('start')) state.invocation=(++state.starts).toString().padStart(32,'0')
      else if(args.includes('stop')) {state.stops++; state.invocation=''}
      else if (!args.includes('show')) throw Error('Unexpected command')
      return {status:0,stdout:['LoadState=loaded','DropInPaths=','NeedDaemonReload=no',
        'FragmentPath=/etc/systemd/system/cf-sandboxd.service','ActiveState='+(state.invocation?'active':'inactive'),
        'InvocationID='+state.invocation].join('\\n')}
    }
  `,
  )
  await build({
    stdin: {
      contents: "export * from './deploy/sandbox/prepare.ts';export {state} from 'host-fixture'",
      resolveDir: process.cwd(),
    },
    platform: 'node',
    format: 'esm',
    target: 'node24',
    bundle: true,
    outfile: bundle,
    plugins: [
      {
        name: 'disposable-host',
        setup(builder) {
          builder.onResolve(
            { filter: /^(host-fixture|node:fs|node:child_process|\.\/(active|host|check)\.ts)$/ },
            () => ({ path: mock }),
          )
        },
      },
    ],
  })
  return (await import(pathToFileURL(bundle).href)) as typeof Host & {
    state: {
      invocation: string
      starts: number
      stops: number
      plain: boolean
      down: string | null
      fail: boolean
      live: boolean
    }
  }
}

function installation(root: string): Installation {
  const home = join(root, randomUUID())
  mkdirSync(home)
  return {
    home,
    id: 'cf0000000000000000',
    epoch: randomUUID(),
    agentKeyMode: 'isolated',
    version: '1.0.0',
    mode: 'nginx',
    origin: 'https://test.example',
    port: 3120,
    images: {
      CF_APP_IMAGE: 'app',
      CF_WORKER_IMAGE: 'worker',
      CF_BROWSER_IMAGE: 'browser',
      CF_POSTGRES_IMAGE: 'postgres',
      CF_VALKEY_IMAGE: 'valkey',
    },
  }
}

await test('host ownership survives retries, failed units and lost volatile state without adopting foreign resources', async () => {
  const stage = resolve('.agent-work/staging')
  mkdirSync(stage, { recursive: true })
  using tmp = mkdtempDisposableSync(join(stage, 'repository-host-'))
  const s = await fixture(tmp.path)
  const i = installation(tmp.path)
  const other = installation(tmp.path)
  const broker = join(tmp.path, 'github')
  const socket = join(tmp.path, 'repository')
  mkdirSync(broker)
  await s.prepareRepositoryHost(i)
  await s.prepareRepositoryHost(i)
  assert.equal(s.state.starts, 1)
  await assert.rejects(s.prepareRepositoryHost(other), /Another installation/)
  assert.equal(s.repositoryPhase(other), 'idle')
  await assert.rejects(s.releaseRepositoryHost({ ...i, epoch: other.epoch }), /another installation/)
  assert.throws(() => s.requireRepositoryIdle(i), /repository-stop/)
  s.state.invocation = ''
  assert.equal(s.repositoryStatus(i)?.hostReady, false)
  await s.prepareRepositoryHost(i)
  assert.equal(s.state.starts, 2)
  s.markRepository(i, 'starting')
  const brokerEndpoint = join(broker, 'broker.sock')
  writeFileSync(brokerEndpoint, 'broker socket')
  s.rememberRepositorySocket(i, 'github')
  s.markRepository(i, 'starting', true)
  assert.equal(s.restoreAppPending(i), true)
  assert.throws(() => s.markRepository(i, 'active'), /sockets changed/)
  const endpoint = join(socket, 'worker.sock')
  writeFileSync(endpoint, 'own socket')
  s.rememberRepositorySocket(i, 'repository')
  s.markRepository(i, 'active')
  assert.equal(s.restoreAppPending(i), false)
  const active = { phase: 'active', hostReady: true, servicesReady: true }
  assert.deepEqual(s.repositoryStatus(i), active)
  for (const service of ['github', 'app', 'agent']) {
    s.state.down = service
    assert.deepEqual(s.repositoryStatus(i), { ...active, servicesReady: false })
  }
  s.state.down = null
  unlinkSync(brokerEndpoint)
  assert.equal(s.repositoryStatus(i)?.hostReady, false)
  s.state.plain = false
  s.markRepository(i, 'stopping', true)
  await assert.rejects(s.releaseRepositoryHost(i), /regular app/)
  s.markRepository(i, 'stopping')
  await assert.rejects(s.releaseRepositoryHost(i), /Broker/)
  s.state.plain = true
  s.state.live = true
  await assert.rejects(s.releaseRepositoryHost(i), /Active socket/)
  s.state.live = false
  renameSync(endpoint, join(tmp.path, 'our-socket'))
  writeFileSync(endpoint, 'foreign')
  await assert.rejects(s.releaseRepositoryHost(i), /Unrecognized/)
  assert.equal(s.state.stops, 0)
  unlinkSync(endpoint)
  renameSync(join(tmp.path, 'our-socket'), endpoint)
  await s.releaseRepositoryHost(i)
  await s.releaseRepositoryHost(i)
  assert.equal(s.state.stops, 1)
  assert.ok(existsSync(broker))
  assert.ok(!existsSync(socket))
  s.state.fail = true
  await assert.rejects(s.prepareRepositoryHost(i), /Socket unavailable/)
  assert.equal(s.repositoryPhase(i), 'preparing')
  await s.releaseRepositoryHost(i)
  assert.equal(s.state.stops, 2)
  s.state.fail = false
  s.state.invocation = 'e'.repeat(32)
  await s.prepareRepositoryHost(i)
  await s.releaseRepositoryHost(i)
  assert.equal(s.state.stops, 2)
  s.state.invocation = ''
  await s.prepareRepositoryHost(i)
  s.state.invocation = 'f'.repeat(32)
  await s.releaseRepositoryHost(i)
  assert.equal(s.state.stops, 2)
  s.state.invocation = ''
  await s.prepareRepositoryHost(i)
  renameSync(socket, socket + '-old')
  mkdirSync(socket)
  await assert.rejects(s.releaseRepositoryHost(i), /replaced/)
  unlinkSync(join(tmp.path, 'lease'))
  assert.equal(s.repositoryStatus(i)?.hostReady, false)
  s.state.plain = false
  await assert.rejects(s.releaseRepositoryHost(i), /Broker/)
  s.state.plain = true
  await s.releaseRepositoryHost(i)
  assert.equal(s.repositoryPhase(i), 'idle')
  assert.ok(existsSync(socket))
  assert.equal(s.state.stops, 2)
  s.markRepository(i, 'stopping', true)
  assert.equal(s.restoreAppPending(i), true)
  await assert.rejects(s.releaseRepositoryHost(i), /regular app/)
  s.markRepository(i, 'stopping', false)
  await s.releaseRepositoryHost(i)
  assert.equal(s.repositoryPhase(i), 'idle')
  assert.ok(existsSync(socket))
})
