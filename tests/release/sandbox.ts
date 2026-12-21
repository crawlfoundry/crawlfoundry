// Explicit offline lab probe. Only the dedicated lab supervisor may start a VM.
// No database, worker credentials, model, customer data or caller code.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createConnection } from 'node:net'
import { setTimeout as wait } from 'node:timers/promises'
import {
  endpoint,
  exchange,
  privateEndpoint,
  Request,
  checkedReply,
  jobDigest,
} from '../../apps/worker/src/sandboxd/protocol.ts'

if (process.env.CF_SANDBOX_LAB !== '1') throw new Error('Requires disposable sandbox lab')
const mode = process.argv[2]
const samples = {
  // Importing socket probes epoll. Prove that import succeeds before testing denial.
  calculation: `import os, resource, socket
assert os.geteuid() == os.getegid() == 65534
assert not any(k.startswith("CF_") for k in os.environ)
assert not any(os.path.exists(p) for p in ("/dev/kvm", "/run", "/proc", "/sys", "/source"))
for kind, bound in ((resource.RLIMIT_AS, 128 << 20), (resource.RLIMIT_NPROC, 1), (resource.RLIMIT_CPU, 3)):
    assert resource.getrlimit(kind) == (bound, bound)
print(sum(range(10)))`,
  socket: 'import socket\nsocket.socket()',
  fork: 'import os\nos.fork()',
  memory: 'print(len(bytearray(256 << 20)))',
  cpu: 'while True: pass',
  binary: 'import os\nos.write(1, b"\\xff")',
  limit: 'print("x"*8193)',
  timeout: 'import time\ntime.sleep(9)',
  repository:
    'import os\np="/source/About.tsx"\nprint("pass" if open(p).read()=="About" and not os.access(p,os.W_OK) else "fail")',
  repositoryWrite: 'open("/source/About.tsx", "w").write("changed")\nprint("pass")',
  repositoryOutput: 'print(open("/source/About.tsx").read())',
  replay: 'print(5)',
}
if (!mode || (!['all', 'disconnect', 'interrupt'].includes(mode) && !Object.hasOwn(samples, mode)))
  throw new Error('Unknown sandbox probe')
const files = [{ path: 'About.tsx', mode: '100644', type: 'blob', content: 'About' }]
await privateEndpoint(true)
// The isolated systemd test interrupts this exact run, then repeats the request
// after recovery. Neither call may receive a result from the guest.
if (mode === 'interrupt') {
  const request = Request.parse({
    v: 1,
    runId: process.argv[3],
    generation: 1,
    program: samples.timeout,
  })
  await assert.rejects(exchange(endpoint, request, AbortSignal.timeout(22_000)), /Invalid socket frame/)
}
// Inspect the supervisor's inventory before stopping it. A shutdown sweep would
// otherwise hide containers created after a cancelled Docker request.
if (mode === 'disconnect') {
  for (const delay of [1, 2, 4, 8, 12, 16, 24, 32, 48, 64, 96, 128]) {
    const request = Request.parse({ v: 1, runId: randomUUID(), generation: 1, program: samples.timeout })
    const socket = createConnection(endpoint)
    try {
      await once(socket, 'connect')
      socket.write(JSON.stringify(request) + '\n')
      await wait(delay)
      assert.equal(socket.destroyed, false)
      assert.equal(socket.readableLength, 0)
    } finally {
      socket.destroy()
    }
    await wait(400)
  }
  console.log('Disconnected during provisioning. Check host cleanup before shutdown.')
}
for (const [name, program] of Object.entries(samples)) {
  if (mode !== 'all' && mode !== name) continue
  const snapshot = name.startsWith('repository') ? { files, binding: jobDigest(files) } : undefined
  const request = Request.parse({ v: 1, runId: randomUUID(), generation: 1, program, snapshot })
  const run = (generation = 1) =>
    exchange(endpoint, { ...request, generation }, AbortSignal.timeout(22_000))
  const { result } = checkedReply(request, await run())
  if (name === 'calculation') assert.deepEqual(result, { status: 'ok', output: '45\n' })
  else if (name === 'repository') assert.deepEqual(result, { status: 'ok', output: 'pass' })
  else if (name === 'replay') {
    assert.deepEqual(result, { status: 'ok', output: '5\n' })
    await assert.rejects(run(), /Invalid socket frame/)
    await assert.rejects(run(2), /Invalid socket frame/)
  } else assert.equal(result.status, name === 'limit' || name === 'timeout' ? name : 'failed', name)
  console.log('PASS', name)
}
