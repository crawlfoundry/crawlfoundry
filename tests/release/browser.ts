import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { createHash, randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { createInterface } from 'node:readline'
import { dirname, join, resolve } from 'node:path'
import { readdirSync, unlinkSync } from 'node:fs'
import { connect } from 'node:tls'
import type { WorkPackage } from '@crawlfoundry/contracts/evidence'

const browserImage = 'sha256:4a2f204daed3246485dcb89b1acf670414e59dbd51aa4e8a49471e9eebcf15bd'
async function certificateKey() {
  const tls = connect({
    host: '127.0.0.1',
    port: 3410,
    servername: 'localhost',
    rejectUnauthorized: true,
    timeout: 30000,
  })
  try {
    await once(tls, 'secureConnect')
    const key = tls.getPeerX509Certificate()?.publicKey
    assert.ok(key && tls.authorized)
    return createHash('sha256')
      .update(key.export({ format: 'der', type: 'spki' }))
      .digest('base64')
  } finally {
    tls.destroy()
  }
}
export async function openTabs(email: string, password: string, source: string, previous = '0.0.0') {
  const cert = await certificateKey()
  const req = createRequire(import.meta.url)
  const pw = req.resolve('playwright/package.json')
  const core = createRequire(pw).resolve('playwright-core/package.json')
  const name = 'cf-tabs-' + randomUUID()
  const child = spawn(
    'docker',
    [
      'run',
      '--rm',
      '--name',
      name,
      '--pull=never',
      '-i',
      '--network=host',
      '--cap-drop=ALL',
      '--security-opt=no-new-privileges',
      '--read-only',
      '--shm-size=512m',
      '--tmpfs',
      '/tmp:rw,nosuid,nodev,size=512m,mode=1777',
      '--user=1001:1001',
      '-e',
      'HOME=/tmp',
      '-v',
      resolve('tests/release/tabs.ts') + ':/test/tabs.ts:ro',
      '-v',
      dirname(pw) + ':/test/node_modules/playwright:ro',
      '-v',
      dirname(core) + ':/test/node_modules/playwright-core:ro',
      '-w',
      '/test',
      browserImage,
      'node',
      '--experimental-strip-types',
      'tabs.ts',
    ],
    { stdio: ['pipe', 'pipe', 'pipe'], timeout: 1800000 },
  )
  const output = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const done = once(child, 'close')
  let error = ''
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (s: string) => {
    if (!error)
      error =
        s.match(
          /Error \[[A-Z_]+\]|unknown option|bad option|Permission denied|read-only file system|not found|Cannot find module|exec format error/,
        )?.[0] ?? ''
  })
  const close = async () => {
    child.stdin.end()
    if (child.exitCode === null && child.signalCode === null)
      spawnSync('docker', ['rm', '-f', name], { stdio: 'ignore', timeout: 30000 })
    await done
  }
  async function waitFor(expected: string) {
    const timeout = setTimeout(() => {
      child.kill()
    }, 300000)
    try {
      const result = await output.next()
      if (result.done) throw new Error('Browser stopped before ' + expected + ' ' + error)
      if (result.value !== expected) {
        const reason = /^FAILED [a-z A-Z]+$/.test(result.value)
          ? result.value
          : 'Unexpected browser output'
        throw new Error(reason)
      }
    } finally {
      clearTimeout(timeout)
    }
  }
  try {
    child.stdin.write(cert + '\n' + email + '\n' + password + '\n' + previous + '\n')
    await waitFor('OPEN')
    return {
      async upgrade(version: string) {
        if (previous !== '0.0.0') {
          child.stdin.end(version + '\n')
          await waitFor('RELOADED')
          await done
          assert.equal(child.exitCode, 0)
          return
        }
        child.stdin.write(version + '\n')
        await waitFor('RETAINED')
        // Simulate an explicit revocation in this fixture only. The other
        // isolated context has never seen the optional settings code.
        const assets = join(source, 'web', 'assets')
        const old = readdirSync(assets).filter((s) => /^previous-settings-[A-Za-z0-9_-]+\.js$/.test(s))
        assert.equal(old.length, 1)
        assert.ok(old[0])
        unlinkSync(join(assets, old[0]))
        child.stdin.write('RETIRED\n')
        await waitFor('RELOADED')
      },
      async evidence(task: WorkPackage) {
        // The guest reads commands with readline. Send EOF with the final
        // command so it can exit before the controller waits for close.
        child.stdin.end('/#/action?site=' + task.workspaceId + '&task=' + task.packageId + '\n')
        await waitFor('PROOF')
        await done
        assert.equal(child.exitCode, 0)
      },
      [Symbol.asyncDispose]: close,
    }
  } catch (e) {
    await close()
    throw e
  }
}
