import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import {
  checkRendererImage,
  removeRenderer,
  rendererReady,
  rendererSelection,
  startRenderer,
} from '../../deploy/renderer.ts'

const image = 'sha256:' + 'd'.repeat(64)
const config = { Labels: { 'org.crawlfoundry.renderer': '1' } }
const metadata = { Id: image, Os: 'linux', Architecture: 'amd64', Config: config }
const local = JSON.stringify(metadata)
const running = image + ' healthy none private true false 1000:1000'
const container = 'e'.repeat(64)

await test('renderer accepts only one explicit local image ID or disable', () => {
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

await test('only an isolated healthy renderer enables the socket and disabling removes it', () => {
  const steps: string[][] = []
  const compose = (args: string[]) => {
    steps.push(args)
    return args[0] === 'ps' ? container : ''
  }
  const docker = (args: string[]) => {
    assert.equal(args[1], 'inspect')
    assert.equal(args.at(-1), args[0] === 'image' ? image : container)
    return args[0] === 'image' ? local : running
  }
  assert.equal(startRenderer(image, compose, docker), true)
  assert.deepEqual(steps[0], ['up', '-d', '--wait', '--wait-timeout', '120', '--no-deps', 'renderer'])
  removeRenderer(compose)
  assert.deepEqual(steps.slice(-2), [
    ['stop', '--timeout', '45', 'renderer'],
    ['rm', '-f', 'renderer'],
  ])
  for (const mismatch of [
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
