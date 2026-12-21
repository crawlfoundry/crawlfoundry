import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempDisposableSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { SandboxStopped } from '@crawlfoundry/core/agent-sandbox'
import {
  RepositoryFiles,
  RepositoryPaths,
  RepositoryPermit,
} from '@crawlfoundry/contracts/repository-source'
import { checkedReply, jobDigest, Request } from '../../apps/worker/src/sandboxd/protocol.ts'
import { withRepository } from '../../apps/worker/src/sandboxd/repository.ts'
import { buildSandbox } from '../../deploy/sandbox/build.ts'
import { container } from '../../deploy/sandbox/engine.ts'
import { bindOnce, once, owned, type Host } from '../../deploy/sandbox/lifecycle.ts'

const request = Request.parse({ v: 1, runId: randomUUID(), generation: 1, program: 'print(5)' })
const file = {
  path: 'web/pages/About.tsx',
  type: 'blob',
  mode: '100644',
  content: 'export default "About"',
} as const
const permit = RepositoryPermit.parse({
  organizationId: randomUUID(),
  workspaceId: randomUUID(),
  packageId: randomUUID(),
  grantId: randomUUID(),
  runId: request.runId,
  generation: 1,
  revision: 1,
  repositoryId: 7,
  commit: 'a'.repeat(40),
  expiresAt: Date.now() + 60_000,
  paths: [file.path],
})
const newTemp = async () => {
  await mkdir('.agent-work/staging', { recursive: true })
  return mkdtempDisposableSync('.agent-work/staging/sandbox-')
}

await test('repository text accepts bounded UTF-8 regular blobs and rejects paths, credentials and oversized snapshots', () => {
  assert.ok(RepositoryFiles.safeParse([file]).success)
  for (const path of [
    '/file.ts',
    'src/../file.ts',
    'src\\entry.ts',
    'secret.ts',
    'id_rsa.txt',
    '.git/config.ts',
    'auth.js',
    'config.js',
    'a/b/.env.txt',
    'assets/logo.png',
    'index.html\0.css',
  ])
    assert.ok(!RepositoryPaths.safeParse([path]).success)
  assert.ok(!RepositoryPaths.safeParse(['Ab.ts', 'ab.ts']).success)
  for (const fields of [
    { type: 'tree' },
    { mode: '120000' },
    { mode: '100755' },
    { content: '\0' },
    { content: 'ä'.repeat(8193) },
    { content: 'password="synthetic"' },
  ])
    assert.ok(!RepositoryFiles.safeParse([{ ...file, ...fields }]).success)
  const many = Array.from({ length: 5 }, (_, i) => ({
    ...file,
    path: i + '.txt',
    content: 'x'.repeat(16384),
  }))
  assert.ok(!RepositoryFiles.safeParse(many).success)
  assert.ok(RepositoryFiles.safeParse(many.slice(0, 4)).success)
})

await test('repository checks bind the run, generation, grant, commit and ordered paths until return', async () => {
  const task = { runId: permit.runId, generation: 1 }
  const signal = new AbortController().signal
  for (const change of [
    { commit: 'b'.repeat(40) },
    { paths: ['other.txt'] },
    { grantId: randomUUID() },
    { generation: 2 },
    { expiresAt: 1 },
  ]) {
    let active = permit
    let sent = false
    await assert.rejects(
      withRepository(
        {
          authorize: () => Promise.resolve(active),
          read: () => {
            active = { ...permit, ...change }
            return Promise.resolve({ permit, files: [file] })
          },
        },
        task,
        signal,
        () => {
          sent = true
          return Promise.resolve({ status: 'failed' })
        },
      ),
    )
    assert.equal(sent, false)
  }
  const result = await withRepository(
    {
      authorize: () => Promise.resolve(permit),
      read: () => Promise.resolve({ permit, files: [file] }),
    },
    task,
    signal,
    (snapshot) => {
      assert.deepEqual(snapshot, { binding: jobDigest(permit), files: [file] })
      const body = { ...request, snapshot }
      const reply = {
        v: 1,
        runId: task.runId,
        generation: 1,
        job: jobDigest(body),
        result: { status: 'ok', output: 'pass' },
      }
      assert.throws(() =>
        checkedReply(body, { ...reply, result: { status: 'ok', output: file.content } }),
      )
      assert.throws(() => checkedReply({ ...body, program: 'other' }, reply))
      return Promise.resolve(checkedReply(body, reply).result)
    },
  )
  assert.deepEqual(result, { status: 'ok', output: 'pass' })
})

await test('revocation cancels the running repository check and discards late output', async () => {
  const outer = AbortSignal.timeout(3000)
  let grant: RepositoryPermit | null = permit
  await assert.rejects(
    withRepository(
      {
        authorize: () => Promise.resolve(grant),
        read: () => Promise.resolve({ permit, files: [file] }),
      },
      { runId: permit.runId, generation: 1 },
      outer,
      async (_snapshot, live) => {
        grant = null
        await new Promise<void>((resolve) =>
          live.addEventListener('abort', () => resolve(), { once: true }),
        )
        return { status: 'ok', output: 'pass' }
      },
    ),
    SandboxStopped,
  )
  assert.equal(grant, null)
  assert.equal(outer.aborted, false)
})

await test('one persistent marker per job even across cancellation, replay and crash cleanup', async () => {
  using dir = await newTemp()
  for (const mode of ['ok', 'abort', 'lost', 'cleanup'] as const) {
    const active = { ...request, runId: randomUUID() }
    let starts = 0
    let cleanups = 0
    const abort = new AbortController()
    const host: Host = {
      bind: (run, job) => bindOnce(dir.path, run, job),
      start: () => {
        starts++
        if (mode === 'abort') abort.abort()
        return Promise.resolve()
      },
      submit: (job) =>
        Promise.resolve(
          mode === 'lost'
            ? {}
            : {
                v: 1,
                runId: job.runId,
                generation: job.generation,
                job: jobDigest(job),
                result: { status: 'ok', output: '5' },
              },
        ),
      cleanup: async (run) => {
        cleanups++
        assert.equal(await owned(dir.path, '/cf-offline-' + run, jobDigest(active)), run)
        if (mode === 'cleanup') throw new Error('Unconfirmed teardown')
      },
    }
    const work = once(host, active, abort.signal)
    if (mode === 'ok') assert.equal((await work).result.status, 'ok')
    else await assert.rejects(work)
    await assert.rejects(once(host, { ...active, generation: 2 }, new AbortController().signal))
    await assert.rejects(owned(dir.path, '/cf-offline-' + active.runId, '0'.repeat(64)))
    assert.deepEqual([starts, cleanups], [1, 1])
  }
})

await test('the fixed container has only KVM, a private socket and read-only images', () => {
  const config = container(
    { image: 'pinned', kvmGroup: 104, seccomp: 'policy' },
    request.runId,
    jobDigest(request),
  )
  assert.equal(config.NetworkDisabled, true)
  assert.equal(config.HostConfig.NetworkMode, 'none')
  assert.equal(config.HostConfig.ReadonlyRootfs, true)
  assert.deepEqual(config.HostConfig.CapDrop, ['ALL'])
  assert.deepEqual(
    config.HostConfig.Mounts.map((m) => m.Target),
    ['/opt/cf-vm', '/run/cf-sandboxd'],
  )
  assert.deepEqual(
    config.HostConfig.Devices.map((m) => m.PathOnHost),
    ['/dev/kvm'],
  )
  assert.doesNotMatch(JSON.stringify(config), /docker\.sock|print\(5\)|credentials|secret|password/)
})

await test('two offline builds from pinned synthetic artifacts agree byte for byte, changed input is refused', async () => {
  using root = await newTemp()
  const source = join(root.path, 'input')
  await mkdir(join(source, 'root/usr/bin'), { recursive: true })
  await mkdir(join(source, 'root/usr/lib'), { recursive: true })
  const artifact = async (name: string, value: Buffer | string) => {
    await writeFile(join(source, name), value)
    return createHash('sha256').update(value).digest('hex')
  }
  // Only header fixtures. No generated payload is executed.
  const elf = Buffer.alloc(64)
  elf.set([127, 69, 76, 70, 2, 1])
  elf.writeUInt16LE(62, 18)
  const lock = await artifact(
    'artifacts.json',
    JSON.stringify({
      firecracker: await artifact('firecracker', elf),
      vmlinux: await artifact('vmlinux', elf),
      seccomp: await artifact('seccomp.json', await readFile('deploy/sandbox/container.seccomp')),
      guest: {
        'usr/bin/python3': await artifact('root/usr/bin/python3', elf),
        'usr/lib/libseccomp.so.2': await artifact('root/usr/lib/libseccomp.so.2', elf),
      },
    }),
  )
  const create = (name: string) => buildSandbox(source, lock, join(root.path, name))
  await create('first')
  await create('second')
  const read = (name: string, file: string) => readFile(join(root.path, name, file))
  assert.deepEqual(await read('first', 'manifest.json'), await read('second', 'manifest.json'))
  assert.ok((await read('first', 'vm/guest.cpio')).includes(Buffer.from('TRAILER!!!')))
  assert.ok(!(await read('first', 'vm/main.mjs')).includes(Buffer.from('/var/run/docker.sock')))
  await artifact('vmlinux', 'different')
  await assert.rejects(create('tampered'), /checksum/)
})
