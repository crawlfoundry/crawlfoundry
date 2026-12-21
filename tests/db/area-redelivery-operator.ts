import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { chmodSync, copyFileSync, cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import type * as Config from '../../deploy/config.ts'
import { signedBundle } from '../fast/signed-bundle.ts'
import type { TestSystem } from '../setup.ts'

// Real CLI and operator. Substitute the Compose endpoint with the disposable
// cluster. Stop at the market process boundary, before any provider can open.
export async function areaOperator(ctx: TestContext, t: TestSystem) {
  const { home, bundle, manifest } = signedBundle(ctx)
  chmodSync(home, 0o700)
  const db = new URL(t.urls.migrate)
  assert.equal(db.hostname, '127.0.0.1')
  assert.match(t.name, /^cf_test_[0-9a-f]{24}$/)
  const secrets = join(home, 'secrets')
  mkdirSync(secrets, { mode: 0o700 })
  writeFileSync(join(secrets, 'migrate'), db.password, { mode: 0o400 })
  writeFileSync(join(secrets, 'providers-key'), randomBytes(32).toString('hex'), { mode: 0o400 })
  const templates = join(bundle, 'templates')
  cpSync('deploy/templates', templates, { recursive: true })
  for (const file of ['compose.yaml', 'nginx.yaml', 'providers.yaml', 'market-installation.yaml'])
    copyFileSync(join(templates, file), join(home, file))

  const common = {
    platform: 'node',
    bundle: true,
    target: 'node24',
    format: 'esm',
    outdir: bundle,
    outExtension: { '.js': '.mjs' },
    banner: {
      js: "import {createRequire as _cfRequire} from 'node:module'; const require=_cfRequire(import.meta.url);",
    },
  } as const
  await build({
    ...common,
    entryPoints: ['apps/server/src/operator.ts'],
    plugins: [
      {
        name: 'test-cluster',
        setup(ctx) {
          ctx.onLoad({ filter: /[/\\]database[/\\]src[/\\]runtime\.ts$/ }, ({ path }) => {
            const source = readFileSync(path, 'utf8')
            assert.match(source, /:5432\/crawl/)
            return {
              contents: source.replace(':5432/crawl', ':' + db.port + '/' + t.name),
              loader: 'ts',
            }
          })
        },
      },
    ],
  })
  const engine = join(bundle, 'engine.mjs')
  const trace = join(home, 'trace')
  writeFileSync(
    engine,
    `
    import {appendFileSync} from 'node:fs'
    import {join} from 'node:path'
    export function spawn(){throw new Error('Unexpected spawn')}
    export function spawnSync(command,args,opts){
      if(command!=='docker')throw new Error('Unexpected command')
      const ok=(stdout='')=>({status:0,stdout})
      if(args[0]==='context')return ok('unix:///mock')
      if(args[0]==='version')return ok('linux/amd64')
      if(args[0]==='compose' && args[1]==='version')return ok()
      if(args[0]==='container' && args[1]==='inspect' && args[2]==='--format' && args.at(-1)==='cf0000000000000000-operator')return {status:1}
      if(args[0]==='run' && args.at(-1)==='src/operator.mjs'){
        if(args[args.indexOf('--name')+1]!=='cf0000000000000000-operator'||args[args.indexOf('--label')+1]!=='io.crawlfoundry.operator-epoch='+process.env.TEST_EPOCH)throw new Error('Missing operator scope')
        appendFileSync(process.env.TEST_TRACE,opts.input+'\\n')
        return process.getBuiltinModule('node:child_process').spawnSync(process.execPath,[join(import.meta.dirname,'operator.mjs')],{
          input:opts.input,timeout:30000,windowsHide:true,encoding:'utf8',
          env:{CF_DB_HOST:'127.0.0.1', CF_SECRET_DIR:process.env.TEST_SECRETS,CF_EPOCH:process.env.TEST_EPOCH},
        })
      }
      if(args[0]!=='compose'||args.at(-1)!=='market')throw new Error('Unexpected Docker operation')
      appendFileSync(process.env.TEST_TRACE,JSON.stringify(args)+'\\n')
      return ok(JSON.stringify({checked:1,saved:0,partial:0,unavailable:1}))
    }
  `,
  )
  await build({
    ...common,
    entryPoints: ['deploy/cf.ts', 'deploy/config.ts'],
    alias: { 'node:child_process': engine },
  })
  const config = (await import(pathToFileURL(join(bundle, 'config.mjs')).href)) as typeof Config
  const tag = 'crawlfoundry.local/test:' + 'a'.repeat(20)
  config.configure(
    home,
    config.Instance.parse({
      id: 'cf0000000000000000',
      epoch: t.epoch,
      mode: 'nginx',
      origin: 'https://test.example',
      port: 3120,
      version: manifest.version,
      providers: { id: randomUUID(), external: true, google: false, suggestions: false },
      images: {
        CF_APP_IMAGE: tag,
        CF_POSTGRES_IMAGE: tag,
        CF_BROWSER_IMAGE: tag,
        CF_WORKER_IMAGE: tag,
        CF_VALKEY_IMAGE: tag,
      },
    }),
  )
  config.checkProviderFiles(config.open(home))
  return (order: string, ok: boolean, ...flags: string[]) => {
    writeFileSync(trace, '')
    const result = spawnSync(
      process.execPath,
      [
        join(bundle, 'cf.mjs'),
        'redeliver',
        '--home',
        home,
        '--email',
        'owner@demo.example',
        '--organization',
        t.fixture.org,
        '--workspace',
        t.fixture.a,
        '--order',
        order,
        '--area',
        ...flags,
      ],
      {
        timeout: 45000,
        windowsHide: true,
        encoding: 'utf8',
        env: { TEST_TRACE: trace, TEST_SECRETS: secrets, TEST_EPOCH: t.epoch },
      },
    )
    assert.equal(result.status, ok ? 0 : 1, result.stderr)
    if (!ok && flags.length === 1 && flags[0] === '--confirm')
      assert.match(result.stderr, /No matching settled order/)
    if (ok)
      assert.deepEqual(JSON.parse(result.stdout), { checked: 1, saved: 0, partial: 0, unavailable: 1 })
    else assert.equal(result.stdout, '')
    return readFileSync(trace, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as unknown)
  }
}
