import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { checkLabImage, labCapacity, labImage, sampledLoad } from '../../deploy/lab.ts'
import { installerManifest, Published } from '../../deploy/manifest.ts'
import {
  automaticRenderer,
  checkRendererImage,
  defaultRenderer,
  launchRenderer,
  rendererCapacity,
  rendererUpgrade,
  removeRenderer,
  rendererReady,
  rendererSelection,
  startRenderer,
} from '../../deploy/renderer.ts'

const image = 'sha256:' + 'd'.repeat(64)
const config = { Labels: { 'org.crawlfoundry.renderer': '1' } }
const metadata = { Id: image, Os: 'linux', Architecture: 'amd64', Config: config }
const local = JSON.stringify(metadata)
const running = image + ' healthy none private true false 1000:1000 unless-stopped'
const container = 'e'.repeat(64)

await test('only amd64 adds the renderer to the previous installer manifest', () => {
  const ref = (name: string) => 'registry.example/team/' + name + '@' + image
  const previous = Published.parse({
    platforms: ['linux/amd64', 'linux/arm64'],
    images: Object.fromEntries(
      ['app', 'worker', 'browser', 'postgres', 'valkey', 'caddy'].map((name) => [name, ref(name)]),
    ),
  })
  const next = { ...previous, renderer: ref('renderer'), rendererSource: 'a'.repeat(64) }
  assert.deepEqual(installerManifest('linux/amd64', previous), previous)
  assert.deepEqual(installerManifest('linux/amd64', next), next)
  assert.deepEqual(installerManifest('linux/arm64', next), previous)
  assert.throws(() => installerManifest('linux/amd64', { ...next, renderer: 'registry/team:latest' }))
})

await test('the optional lab is pinned on amd64 and requires its own image', () => {
  const ref = (name: string) => 'registry.example/team/' + name + '@' + image
  const base = Published.parse({
    platforms: ['linux/amd64', 'linux/arm64'],
    images: Object.fromEntries(
      ['app', 'worker', 'browser', 'postgres', 'valkey', 'caddy'].map((name) => [name, ref(name)]),
    ),
  })
  const lab = { ...base, lab: ref('lab'), labSource: 'f'.repeat(64) }
  assert.deepEqual(installerManifest('linux/arm64', lab), base)
  assert.deepEqual(installerManifest('linux/amd64', lab), lab)
  assert.throws(() => checkLabImage(image, () => local))
  const Labels = { 'org.crawlfoundry.lab': '1', 'org.crawlfoundry.source': lab.labSource }
  const inspect = () => JSON.stringify({ ...metadata, Config: { Labels } })
  checkLabImage(image, inspect, lab.labSource)
  assert.throws(() => checkLabImage(image, inspect, 'b'.repeat(64)))
})

await test('lab requires one free core and 1.5 GiB before it can pull or start', () => {
  const bytes = 1536 * 1024 ** 2
  assert.equal(labCapacity('linux/amd64', 2, 1, bytes), undefined)
  assert.equal(labCapacity('linux/amd64', 2, 1, bytes - 1), 'memory')
  assert.equal(labCapacity('linux/amd64', 2, 1.1, bytes), 'cpu')
  assert.equal(labCapacity('linux/arm64', 2, 1, bytes), 'platform')
  const calls: string[] = []
  assert.throws(
    () =>
      labImage('auto', undefined, ([command]) => {
        calls.push(String(command))
        return command === 'version' ? 'linux/amd64' : '32 1000000'
      }),
    /free memory|free CPU core/,
  )
  assert.deepEqual(calls, ['version', 'info'])
})

await test('Windows CPU samples count busy cores and fail closed without elapsed ticks', () => {
  const times = (idle: number, user: number) => ({ idle, user, nice: 0, sys: 0, irq: 0 })
  const first = [times(0, 0), times(0, 0)]
  assert.equal(sampledLoad(first, first), Infinity)
  assert.equal(sampledLoad(first, [times(100, 0), times(0, 100)]), 1)
  assert.equal(sampledLoad(first, [times(0, 100), times(0, 100)]), 2)
})

await test('lab firewall blocks private networks before starting the unprivileged browser', async () => {
  const lab = await readFile('deploy/templates/lab.yaml', 'utf8')
  const firewall = await readFile('deploy/templates/lab-firewall.yaml', 'utf8')
  assert.match(lab, /network_mode: service:lab-firewall/)
  assert.match(lab, /lab-firewall: \{ condition: service_healthy \}/)
  assert.doesNotMatch(lab, /cap_add|privileged:/)
  assert.equal(lab.match(/env_file: \[\.\/secrets\/lab\.env\]/g)?.length, 2)
  assert.doesNotMatch(firewall, /CF_LAB_SECRET|env_file:|volumes:|ports:|privileged:/)
  assert.match(firewall, /policy drop/)
  assert.match(firewall, /init: true/)
  assert.match(firewall, /meta skuid 0 meta l4proto \{ tcp, udp \} th dport 53 accept/)
  assert.doesNotMatch(firewall, /ip daddr 127\.0\.0\.11 accept/)
  // A failed resolver must not end the namespace the browser shares.
  assert.match(
    firewall,
    /nft -f[\s\S]*while :; do\s+dnsmasq[\s\S]*--port=5353[\s\S]*\|\| :\s+sleep 1\s+done/,
  )
  assert.match(lab, /CF_LAB_FIREWALL: '1'/)
  for (const address of ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '169.254.0.0/16'])
    assert.ok(firewall.includes(address))
})

await test('renderer validates the local image ID and rejects combined choices', () => {
  assert.equal(rendererSelection({ home: 'install', image }), image)
  assert.equal(rendererSelection({ disable: true }), undefined)
  for (const invalid of [
    {},
    { image, disable: true },
    { image, offline: true },
    { image: 'registry.example/renderer:latest' },
    { image: 'renderer@' + image },
    { image: image.slice(0, -1) },
    { image: image + '\n' },
  ])
    assert.throws(() => rendererSelection(invalid))
  checkRendererImage(image, () => local)
  checkRendererImage(image, () =>
    JSON.stringify({ ...metadata, Config: { ...config, Volumes: {}, ExposedPorts: null } }),
  )
  for (const wrong of [
    local.replace('amd64', 'arm64'),
    local.replace('"1"', '"2"'),
    local.replace(image, 'sha256:' + container),
    JSON.stringify({ ...metadata, Config: { ...config, Volumes: { '/data': {} } } }),
    JSON.stringify({ ...metadata, Config: { ...config, ExposedPorts: { '4040/tcp': {} } } }),
  ])
    assert.throws(() => checkRendererImage(image, () => wrong))
})

await test('automatic rendering requires spare resources and a pinned release image', () => {
  const linux = 'linux/amd64'
  const gib = 1024 ** 3
  assert.equal(rendererCapacity(linux, 4, 2, gib), undefined)
  assert.equal(rendererCapacity('linux/arm64', 4, 0, gib), 'platform')
  assert.equal(rendererCapacity('windows/amd64', 4, 0, gib), 'platform')
  assert.equal(rendererCapacity(linux, 4, 2.1, gib), 'cpu')
  assert.equal(rendererCapacity(linux, 2, 0, gib - 1), 'memory')
  assert.equal(rendererCapacity(linux, NaN, 0, gib), 'cpu')
  const steps: string[][] = []
  for (const ref of [undefined, 'registry.example/renderer:latest', image]) {
    const choice = defaultRenderer(ref, false, (args) => {
      steps.push(args)
      return ''
    })
    assert.deepEqual(choice, { rendererState: 'missing' })
  }
  assert.deepEqual(steps, [])
})

await test('updates keep an explicit renderer decision and reconsider automatic choices', () => {
  assert.equal(rendererSelection({ enable: true }), 'auto')
  assert.throws(() => rendererSelection({ enable: true, image }))
  assert.equal(automaticRenderer(rendererUpgrade({})), true)
  assert.deepEqual(rendererUpgrade({ renderer: image }), { rendererLocal: image })
  assert.equal(automaticRenderer({ rendererLocal: image }), false)
  const off = { rendererState: 'off' } as const
  assert.deepEqual(rendererUpgrade(off), off)
  assert.deepEqual(rendererUpgrade(off, true), off)
  assert.deepEqual(rendererUpgrade({ renderer: image }, true), {})
  const failed = { rendererLocal: image, rendererState: 'sandbox' } as const
  assert.deepEqual(rendererUpgrade(failed), failed)
  assert.deepEqual(rendererUpgrade(failed, true), {})
  assert.deepEqual(rendererUpgrade({ rendererState: 'sandbox' }), {})
  assert.equal(automaticRenderer(off), false)
  assert.deepEqual(rendererUpgrade({ rendererState: 'auto', renderer: image }), {})
  assert.deepEqual(rendererUpgrade({ rendererState: 'cpu' }), {})
})

await test('three failed launches stop the isolated service', () => {
  const steps: string[] = []
  const result = launchRenderer(
    image,
    ([step]) => {
      steps.push(step!)
      if (step === 'up') throw new Error('Sandbox unavailable')
      return ''
    },
    () => local,
  )
  assert.equal(result, false)
  assert.deepEqual(steps, ['up', 'stop', 'up', 'stop', 'up', 'stop'])
})

await test('automatic restarts and failed checks share the three-start limit', () => {
  for (const [states, expected, stops] of [
    [['restarting 3 starting'], false, 1],
    [['running 3 healthy'], false, 1],
    [['running 2 unhealthy'], false, 1],
    [['exited 1 unhealthy', 'running 0 unhealthy'], false, 2],
    [['running 2 healthy'], true, 0],
  ] as const) {
    const commands: string[][] = []
    const answers: string[] = [...states]
    const ready = launchRenderer(
      image,
      (args) => {
        commands.push(args)
        return args[0] === 'ps' ? container : ''
      },
      (args) => {
        if (args[0] === 'image') return local
        if (args[3]?.includes('.RestartCount')) return answers.shift() ?? ''
        return running
      },
    )
    assert.equal(ready, expected)
    assert.equal(answers.length, 0)
    assert.equal(commands.filter(([step]) => step === 'up').length, states.length)
    assert.deepEqual(
      commands.filter(([step]) => step === 'stop'),
      Array.from({ length: stops }, () => ['stop', '--timeout', '45', 'renderer']),
    )
  }
})

await test('only an isolated healthy renderer enables the socket and disabling removes it', () => {
  const steps: string[][] = []
  const compose = (args: string[]) => {
    steps.push(args)
    return args[0] === 'ps' ? container : ''
  }
  const docker = (args: string[]) => {
    assert.equal(args[1], 'inspect')
    assert.equal(args.at(-1), args[0] === 'image' ? image : container)
    if (args[3]?.includes('.RestartCount')) return 'running 0 healthy'
    return args[0] === 'image' ? local : running
  }
  assert.equal(startRenderer(image, compose, docker), true)
  assert.deepEqual(steps[0], ['up', '-d', '--force-recreate', '--no-deps', 'renderer'])
  removeRenderer(compose)
  assert.deepEqual(steps.slice(-2), [
    ['stop', '--timeout', '45', 'renderer'],
    ['rm', '-f', 'renderer'],
  ])
  for (const mismatch of [
    running.replace('unless-stopped', 'no'),
    running.replace('none', 'bridge'),
    running.replace('private', 'host'),
    running.replace('healthy', 'unhealthy'),
    running.replace('true false', 'false true'),
    running.replace('1000:1000', '0:0'),
    running.replace(image, 'sha256:' + container),
  ])
    assert.equal(
      rendererReady(image, compose, () => mismatch),
      false,
    )
  assert.equal(
    rendererReady(image, () => container + '\n' + container, docker),
    false,
  )
})

await test('missing image or sandbox failure stops rendering without pulling or starting peers', () => {
  for (const missing of [true, false]) {
    const steps: string[][] = []
    const enabled = startRenderer(
      image,
      (args) => {
        steps.push(args)
        if (args[0] === 'up') throw new Error('Sandbox unavailable')
        return ''
      },
      (args) => {
        steps.push(args)
        if (missing) throw new Error('Image missing')
        return local
      },
    )
    assert.equal(enabled, false)
    assert.deepEqual(
      steps.map(([step]) => step),
      missing ? ['image', 'stop'] : ['image', 'up', 'stop'],
    )
    assert.equal(steps[0]?.[1], 'inspect')
    for (const command of steps.slice(1)) assert.equal(command.at(-1), 'renderer')
  }
})

await test('only the worker receives read-only access to the private socket', async () => {
  const base = await readFile('deploy/templates/compose.yaml', 'utf8')
  assert.doesNotMatch(base, /renderer|CF_RENDER|\/srv\/crawl\/render/)
  const overlay = await readFile('deploy/templates/renderer.yaml', 'utf8')
  const [service = '', worker = '', app = ''] = overlay.split(/\n {2}(?:worker|app):\s*\n/)
  assert.doesNotMatch(overlay, /secrets:|ports:|networks:|bridge|docker\.sock|privileged:|cap_add:/)
  for (const required of [
    'restart: unless-stopped',
    'pull_policy: never',
    'network_mode: none',
    'ipc: private',
    'init: true',
    "user: '1000:1000'",
    'read_only: true',
    'no-new-privileges:true',
    'seccomp=./renderer.seccomp',
    'cap_drop: [ALL]',
    'shm_size:',
    'tmpfs:',
    'pids_limit:',
    'mem_limit:',
    'cpus:',
    'volumes: [render:/srv/crawl/render]',
    '/srv/crawl/render/render.sock',
    '- CMD-SHELL',
    'test -S /srv/crawl/render/render.sock && exec node ',
    "path:'/health'",
    'statusCode===204',
  ])
    assert.ok(service.includes(required), required)
  assert.match(worker, /source: render\s+target: \/srv\/crawl\/render\s+read_only: true/)
  assert.doesNotMatch(app, /\/srv\//)
  for (const consumer of [worker, app]) assert.match(consumer, /CF_RENDER_ENABLED: '1'/)
})
