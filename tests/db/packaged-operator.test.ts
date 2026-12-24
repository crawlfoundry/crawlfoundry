import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { supplierCommand } from '../../deploy/supplier-contract.ts'
import {
  mkdir,
  mkdtemp,
  readFile,
  writeFile,
  copyFile,
  appendFile,
  rm,
  unlink,
  realpath,
} from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { test } from 'node:test'
import { build } from 'esbuild'
import { operatorRefusal } from '@crawlfoundry/contracts/operator-refusal'
import { seed } from '@crawlfoundry/database/testing'
import { files } from '../../packages/database/src/history.ts'
import { compactFile } from '../../packages/database/src/compact.ts'
import { databasePackage } from '../../tools/package-database.ts'
import { root } from '../../tools/postgres.ts'
import { sharedPostgres } from '../../tools/shared-postgres.ts'
import { sourceDigest } from '../../deploy/hash.ts'

await test('packaged operator verifies the full Docker migration plan and quarantines a database copy', async () => {
  await using pg = await sharedPostgres()
  const fresh = await pg.create()
  const staging = await realpath(join(root, '.agent-work/staging'))
  const home = await mkdtemp(join(staging, 'operator-'))
  const image = join(home, 'app')
  const secrets = join(home, 'secrets')
  const database = await databasePackage(files)
  try {
    await mkdir(image)
    await mkdir(secrets)
    await writeFile(join(secrets, 'migrate'), new URL(fresh.urls.migrate).password, { mode: 0o600 })
    await copyFile(join(root, 'deploy/Dockerfile'), join(image, 'Dockerfile'))
    await database.copy(image)
    async function operator(target: typeof fresh) {
      const db = new URL(target.urls.migrate)
      assert.equal(db.hostname, '127.0.0.1')
      assert.match(target.name, /^cf_test_[0-9a-f]{24}$/)
      // Only substitute the fixed Compose endpoint with the disposable
      // loopback port and database. Use the actual operator and secret reader.
      await build({
        entryPoints: { operator: join(root, 'apps/server/src/operator.ts') },
        outdir: join(image, 'src'),
        outExtension: { '.js': '.mjs' },
        platform: 'node',
        target: 'node24',
        format: 'esm',
        bundle: true,
        splitting: true,
        minifyWhitespace: true,
        define: database.define,
        banner: {
          js: "import {createRequire as _cfRequire} from 'node:module'; const require=_cfRequire(import.meta.url);",
        },
        plugins: [
          {
            name: 'disposable-endpoint',
            setup(ctx) {
              ctx.onLoad({ filter: /[/\\]database[/\\]src[/\\]runtime\.ts$/ }, async ({ path }) => {
                const source = await readFile(path, 'utf8')
                assert.match(source, /:5432\/crawl/)
                return {
                  contents: source.replace(':5432/crawl', ':' + db.port + '/' + target.name),
                  loader: 'ts',
                }
              })
            },
          },
        ],
      })
      return (
        action: string,
        other: Record<string, unknown> = {},
        refused?: keyof typeof operatorRefusal,
      ) => {
        const child = spawnSync(process.execPath, ['src/operator.mjs'], {
          cwd: image,
          windowsHide: true,
          timeout: 30000,
          encoding: 'utf8',
          input: JSON.stringify({ action, ...other }),
          env: { CF_DB_HOST: db.hostname, CF_EPOCH: target.epoch, CF_SECRET_DIR: secrets },
        })
        assert.equal(child.status, refused ? 1 : 0, child.stderr)
        if (refused) {
          assert.equal(child.stderr, operatorRefusal[refused])
          assert.equal(child.stdout, '')
          return {}
        }
        return JSON.parse(child.stdout) as Record<string, unknown>
      }
    }
    const run = await operator(fresh)
    const expected = sourceDigest(image)
    const extra = join(image, 'migrations', 'unregistered.sql')
    await writeFile(extra, 'SELECT 1;')
    assert.notEqual(sourceDigest(image), expected)
    run('migrate', {}, 'unknown')
    await unlink(extra)
    const last = join(image, 'migrations', files.at(-1)!)
    const original = await readFile(last)
    await appendFile(last, '\n-- changed after packaging')
    run('migrate', {}, 'unknown')
    await writeFile(last, original)
    assert.equal(sourceDigest(image), expected)
    assert.equal(run('migrate').ok, true)
    run('private-unknown-command', {}, 'unknown')
    assert.equal(run('status').schema, files.length)
    const snapshot = join(image, 'migrations', compactFile)
    const trusted = await readFile(snapshot)
    await appendFile(snapshot, '\n-- changed after install')
    run('migrate', {}, 'unknown')
    await unlink(snapshot)
    run('migrate', {}, 'unknown')
    await writeFile(snapshot, trusted)
    assert.equal(sourceDigest(image), expected)
    const seedData = await seed(fresh.urls.migrate, fresh.epoch)
    const evidence = join(home, 'approval.txt')
    await writeFile(evidence, 'Only an offline operator test')
    const approval = supplierCommand(
      'approve-supplier',
      { home, confirm: true, receipt: [evidence] },
      fresh.epoch,
      JSON.stringify({
        epoch: fresh.epoch,
        mode: 'selfhost',
        organizationId: seedData.org,
        workspaceId: seedData.a,
        supplier: 'dataforseo',
        accountHash: 'a'.repeat(64),
        product: 'marketLinks',
        channel: 'export',
        recipient: seedData.customerA,
        reference: randomUUID(),
        expiresAt: Date.now() + 3600000,
      }),
    )
    const { id } = run(approval.action, approval)
    assert.equal(typeof id, 'string')
    const at = Date.now()
    run('backup', { at })
    assert.equal(Number(run('status').backupAt), at)
    // A real PostgreSQL template copy exercises the database side of restore.
    // The encrypted backup stream is covered separately in archive.test.ts.
    const copy = await pg.create(fresh.name)
    const revoke = supplierCommand('revoke-supplier', { home, confirm: true, grant: id }, fresh.epoch)
    assert.equal(run(revoke.action, revoke).revoked, true)
    const restore = await operator(copy)
    assert.equal(restore('restore').ok, true)
    const state = restore('status')
    assert.equal(state.schema, files.length)
    assert.equal(state.paused, true)
    assert.equal(state.backupAt, null)
    restore(approval.action, approval, 'recovery')
  } finally {
    if (dirname(home) === staging && (await realpath(home)) === home)
      await rm(home, { recursive: true, maxRetries: 4 })
  }
})
