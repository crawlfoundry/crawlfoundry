import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { compileFunction } from 'node:vm'
import { transformSync } from 'esbuild'
import { dirname, join } from 'node:path'
import { unlock } from '../../deploy/archive.ts'
import { serviceDigest } from '../../deploy/hash.ts'
import { installerManifest, Published, Release } from '../../deploy/manifest.ts'
import { checkPostgresIndex, compatibleWeb, imagePredecessors } from '../../tools/release-package.ts'
import { installation } from './update-installation.ts'
import { runInstaller } from './run-installer.ts'
import { recover as recoverInstallation } from '../release/recover.ts'
import { test, type TestContext } from 'node:test'
import { survives } from '../../deploy/kept-path.ts'
import { published } from '../../tools/check-unpublished.ts'

const volume = '/var/lib/docker/volumes/'
const table = [
  '600 500 0:90 / / rw,relatime master:1 - overlay overlay rw,lowerdir=/a',
  '601 600 0:93 / /proc rw,nosuid - proc proc rw',
  '602 600 0:94 / /dev rw,nosuid - tmpfs tmpfs rw,size=65536k',
  '603 600 0:95 / /memory rw - tmpfs tmpfs rw',
  '604 600 8:1 /home/user/My\\040backups /backups rw,relatime - ext4 /dev/sda1 rw',
  '605 600 8:1 /home/user/x /with\\040space rw,relatime - ext4 /dev/sda1 rw',
  '606 600 8:1 ' + volume + 'crawlfoundry/_data ' + volume + 'crawlfoundry/_data rw - ext4 /dev/sda1 rw',
  '607 600 8:1 ' + volume + 'a'.repeat(64) + '/_data /unnamed rw - ext4 /dev/sda1 rw',
  '608 604 0:96 / /backups/cache rw - tmpfs tmpfs rw',
  '',
].join('\n')

await test('only a mounted host directory or a named volume outlives the installer container', () => {
  for (const path of [
    '/backups',
    '/backups/new/folder',
    '/with space/a',
    volume + 'crawlfoundry/_data/instance',
  ])
    assert.equal(survives(path, table), true, path)
  for (const path of [
    '/',
    '/tmp',
    '/backups-2',
    '/proc/a',
    '/dev/shm',
    '/memory',
    '/unnamed/a',
    '/backups/cache/a',
  ])
    assert.equal(survives(path, table), false, path)
  assert.equal(survives('/backups', ''), false)
})

await test('publishing continues only after a definite answer that the version does not exist', () => {
  const ref = 'ghcr.io/crawlfoundry/crawlfoundry:0.0.2'
  assert.equal(published(ref, { status: 0, stderr: '' }), true)
  assert.equal(published(ref, { status: 1, stderr: 'ERROR: ' + ref + ': not found\n' }), false)
  for (const stderr of [
    '',
    'ERROR: failed to authorize: failed to fetch anonymous token: 403 Forbidden',
    'ERROR: failed to do request: Head "https://ghcr.io/v2/": dial tcp: lookup ghcr.io: no such host',
    'ERROR: ghcr.io/crawlfoundry/other:0.0.2: not found',
    'ERROR: docker-credential-helper: not found',
  ])
    assert.throws(() => published(ref, { status: 1, stderr }), /Could not check/)
  assert.throws(() => published(ref, { status: null, stderr: '' }), /Could not check/)
})

await test('the image workflow signs in and prepares the scanner before building', () => {
  const workflow = readFileSync('.github/workflows/images.yml', 'utf8')
  const at = [
    'docker/login-action@',
    'tools/check-unpublished.ts',
    'gitleaks/gitleaks/releases/download/',
    'sha256sum --check',
    'tar -xzf "$RUNNER_TEMP/scan.tgz" -C "$RUNNER_TEMP" gitleaks',
    'export PATH="$RUNNER_TEMP:$PATH"',
    'node tools/inspect-source.mjs',
    'corepack pnpm package',
    'tools/release-images.mjs',
  ].map((part) => workflow.indexOf(part))
  assert.ok(at.every((n) => n > 0))
  assert.deepEqual(
    at,
    at.toSorted((a, b) => a - b),
  )
})

const issuer = 'https://token.actions.githubusercontent.com'
const repository = 'crawlfoundry/crawlfoundry'
const workflow =
  'https://github.com/crawlfoundry/crawlfoundry/.github/workflows/images.yml@refs/heads/main'
const digest = 'a'.repeat(64)
const ref = (name: string, hash = digest) => 'ghcr.io/crawlfoundry/' + name + '@sha256:' + hash
function publication(hash: string) {
  return {
    platforms: ['linux/amd64', 'linux/arm64'],
    images: {
      app: ref('app', hash),
      worker: ref('worker', hash),
      browser: ref('browser', hash),
      postgres: ref('postgres', hash),
      valkey: ref('valkey', hash),
      caddy: ref('caddy', hash),
    },
  }
}

await test('the computer image and Compose package are pinned and signed for both platforms', () => {
  const prior = Published.parse(publication(digest))
  const computer = { image: ref('computer'), package: ref('computer-package'), source: digest }
  for (const platform of prior.platforms) {
    assert.deepEqual(installerManifest(platform, prior), prior)
    const next = { ...prior, computer }
    assert.deepEqual(installerManifest(platform, next), next)
    for (const key of ['image', 'package'])
      for (const value of [
        'registry/team:latest',
        ref('app'),
        ref('computer').replace('ghcr.io', 'foreign.test'),
      ])
        assert.throws(() =>
          installerManifest(platform, { ...next, computer: { ...computer, [key]: value } }),
        )
  }
  const publish = readFileSync('tools/release-images.mjs', 'utf8')
  const images = readFileSync('.github/workflows/images.yml', 'utf8')
  assert.match(
    publish,
    /build\('computer', computerDir, \['BASE=' \+ base\], platforms, computerSource\)/,
  )
  assert.match(publish, /published-images\.txt[\s\S]*computer\.image,\s+computer\.package,/)
  assert.match(images, /for name in crawlfoundry computer computer-package; do/)
  assert.match(images, /cosign sign --yes < dist\/published-images\.txt/)
  assert.match(images, /cosign verify "\$image"/)
})

await test('only read the immutable installer after checking its signer, repository and workflow', () => {
  const first = { name: 'one.sql', digest }
  const history = [first, { name: 'two.sql', digest: 'b'.repeat(64) }]
  const listing = '0.0.5\tsha256:' + digest + '\n0.0.6\tsha256:' + 'b'.repeat(64)
  const reads: string[] = []
  function verify(signer = issuer, repo = repository, identity = workflow, hash = digest, lab?: string) {
    let verified = ''
    return (tool: string, args: string[]) => {
      if (tool === 'cosign') {
        const image = args.at(-1)
        if (
          !image ||
          args[0] !== 'verify' ||
          args[args.indexOf('--certificate-oidc-issuer') + 1] !== signer ||
          args[args.indexOf('--certificate-github-workflow-repository') + 1] !== repo ||
          args[args.indexOf('--certificate-identity') + 1] !== identity ||
          ![ref('crawlfoundry', hash), ref('crawlfoundry', 'b'.repeat(64))].includes(image)
        )
          throw new Error('Rejected signature')
        verified = image
        return ''
      }
      assert.equal(tool, 'docker')
      assert.ok(verified && args.includes(verified))
      reads.push(verified)
      const older = verified === ref('crawlfoundry')
      const migrations = older ? [first] : history
      if (args.at(-1)?.endsWith('published.json'))
        return JSON.stringify({ ...publication(digest), ...(lab && { lab, labSource: digest }) })
      if (lab && args.at(-1)?.startsWith('/srv/crawl/templates/')) return 'signed template'
      return JSON.stringify({
        version: older ? '0.0.5' : '0.0.6',
        schema: migrations.length,
        migrations,
        predecessors: [],
        platform: 'linux/amd64',
        postgres: 18,
        queueSchema: 49,
        keyVersion: 1,
        minimumFreeMiB: 2048,
        web: digest,
        images: { app: digest, worker: digest, browser: digest },
      })
    }
  }
  for (const run of [
    verify('other'),
    verify(issuer, 'other/repository'),
    verify(issuer, repository, workflow.replace('images.yml', 'other.yml')),
    verify(issuer, repository, workflow, 'c'.repeat(64)),
  ])
    assert.throws(
      () => imagePredecessors('0.0.7', history, listing.split('\n')[0]!, run),
      /Rejected signature/,
    )
  for (const target of ['0.0.5', '0.0.6'])
    assert.throws(() => imagePredecessors(target, history, listing, verify()))
  assert.throws(() => imagePredecessors('0.0.7', history, '', verify()))
  assert.deepEqual(reads, [])
  const sources = imagePredecessors('0.0.7', history, listing, verify())
  assert.deepEqual(
    sources.map((p) => [p.version, p.schema]),
    [
      ['0.0.6', 2],
      ['0.0.5', 1],
    ],
  )
  assert.equal(sources[1]?.publication.installer, ref('crawlfoundry'))
  assert.equal(compatibleWeb(sources), '')
  const withLab = (lab: string) =>
    imagePredecessors('0.0.7', history, listing, verify(issuer, repository, workflow, digest, lab))
  assert.throws(() => withLab(ref('app')), /Unexpected published installer/)
  assert.equal(withLab(ref('lab'))[0]?.publication.lab, ref('lab'))
  assert.equal(
    withLab(ref('lab'))[0]?.publication.labFiles?.['lab-firewall.yaml'],
    serviceDigest('signed template'),
  )
  const checked = { version: '0.0.4', schema: 1, fixture: false, webCompatible: true }
  assert.equal(compatibleWeb([...sources, checked, { ...checked, webCompatible: false }]), '0.0.4')
  checkPostgresIndex(sources, ref('postgres'))
  assert.throws(() => checkPostgresIndex(sources, ref('postgres', 'c'.repeat(64))), /0\.0\.6/)
  sources[1].publication.images.postgres = ref('postgres', 'd'.repeat(64))
  assert.throws(() => checkPostgresIndex(sources, ref('postgres')), /0\.0\.5/)
  for (const changed of [
    history.toReversed(),
    [first],
    [{ ...first, digest: 'c'.repeat(64) }, history[1]!],
  ])
    assert.throws(() => imagePredecessors('0.0.7', changed, listing, verify()), /migration history/)
})

async function publishedInstallation(t: TestContext, suggestions = false) {
  const setup = await installation(t, 'caddy', 'patch', suggestions)
  const { caller, home, instance } = setup
  const folder = join(dirname(caller), 'images')
  const file = join(folder, 'release.json')
  const manifest = Release.parse(JSON.parse(readFileSync(file, 'utf8')))
  const previous = publication(manifest.images.worker)
  const target = publication(manifest.images.worker)
  target.images.app = ref('app', manifest.images.app)
  writeFileSync(join(folder, 'published.json'), JSON.stringify(target))
  const predecessor = {
    version: '0.0.5',
    schema: 1,
    fixture: false,
    webCompatible: true,
    publication: { installer: ref('crawlfoundry'), images: previous.images },
  }
  const write = (version: string) =>
    writeFileSync(file, JSON.stringify({ ...manifest, version, predecessors: [predecessor] }))
  const images = Object.fromEntries(
    Object.entries(previous.images).map(([name, value]) => [
      'CF_' + name.toUpperCase() + '_IMAGE',
      value,
    ]),
  )
  const config = join(home, 'instance.json')
  const before = {
    ...instance,
    version: predecessor.version,
    images,
    ...(suggestions && { github: true }),
  }
  const save = (data: object) => writeFileSync(config, JSON.stringify(data))
  save(before)
  write('0.0.7')
  if (suggestions) {
    for (const dir of [home, join(dirname(caller), 'templates')])
      writeFileSync(join(dir, 'github.yaml'), 'github.yaml')
    const file = join(home, '.env')
    writeFileSync(
      file,
      readFileSync(file, 'utf8').replace(
        /^(CF_\w+_IMAGE)=.+$/gm,
        (_, name: string) => name + '=' + images[name],
      ),
    )
  }
  return { ...setup, before, images, config, target, save, write }
}

await test('published updates skip a version, reject drift and resume only the verified backup', async (t) => {
  const { run, marker, archive, recover, before, images, config, target, save, write } =
    await publishedInstallation(t)
  const attempt = (status: number, failure = '') =>
    run(['update', '--archive', archive, '--key', recover], status, {
      CF_RELEASE_PUBLIC_KEY: undefined,
      CF_RELEASE_EVIDENCE: undefined,
      UPDATE_FAIL: failure,
      UPDATE_PUBLISHED: 'yes',
    })
  save(before)
  write('0.0.4')
  assert.match((await attempt(1)).err, /Downgrades are not supported/)
  write('0.0.7')
  for (const [name, image] of Object.entries(images)) {
    save({
      ...before,
      images: { ...images, [name]: image.replace(/@[\w:]+$/, '@sha256:' + 'c'.repeat(64)) },
    })
    assert.match((await attempt(1)).err, /signed predecessor/)
  }
  save(before)
  for (const failure of ['drift', 'history', 'busy']) {
    assert.doesNotMatch((await attempt(1, failure)).log, /drain|dump|migrate/)
    assert.equal(existsSync(marker), false)
  }
  const stopped = await attempt(1, 'migrate')
  assert.match(stopped.log, /dump[\s\S]*restore[\s\S]*operator.migrate/)
  assert.equal(existsSync(marker), true)
  assert.deepEqual(JSON.parse(readFileSync(config, 'utf8')), before)
  write('0.0.8')
  assert.doesNotMatch((await attempt(1)).log, /operator.migrate/)
  write('0.0.7')
  assert.doesNotMatch((await attempt(1, 'history')).log, /operator.migrate/)
  const resumed = await attempt(0)
  assert.doesNotMatch(resumed.log, /dump/)
  assert.match(resumed.log, /operator.migrate[\s\S]*operator.restart/)
  assert.equal(existsSync(marker), false)
  assert.equal(existsSync(archive), true)
  assert.ok(readFileSync(config, 'utf8').includes(target.images.app))
  assert.ok(resumed.out.includes('"from":"0.0.5","version":"0.0.7"'))
})

await test('installer update validates language, immutable image and interrupted controller status offline', () => {
  const { code } = transformSync(readFileSync('deploy/installer/main.mjs', 'utf8'), { format: 'cjs' })
  const entry = compileFunction(code, ['require', 'process', 'console']) as (...scope: unknown[]) => void
  function invoke(
    lang: string,
    image: string,
    status: number | null,
    pending = false,
    subscription?: string,
  ) {
    const output: string[] = []
    const local = {
      argv: ['node', 'main.mjs', 'update', '--name', 'lab', '--lang', lang],
      env: { CF_COMPUTER_SUBSCRIPTION: subscription },
      on: () => undefined,
      exitCode: 0,
    }
    let controller: string[] = []
    const child = {
      spawnSync(command: string, args: string[]) {
        assert.equal(command, 'docker')
        if (args[0] === 'run') {
          assert.ok(args.includes('type=volume,source=lab,target=/check,readonly'))
          assert.match(args.at(-1)!, /instance\/update\.json/)
          return { status: 0, stdout: String(pending) }
        }
        const stdout =
          args[0] === 'info' ? 'Linux' : args[0] === 'volume' ? '/lab' : 'sha256:' + digest + ' ' + image
        return { status: 0, stdout }
      },
      spawn(command: string, args: string[]) {
        assert.equal(command, 'docker')
        controller = args
        return {
          on: (event: string, callback: (code: number | null) => void) => {
            if (event === 'error') return
            assert.equal(event, 'exit')
            callback(status)
          },
        }
      },
    }
    const fs = { existsSync: () => true, readFileSync: () => '/containers/' + digest + '/' }
    const log = (line: string) => output.push(line)
    entry((id: string) => (id === 'node:fs' ? fs : child), local, { log, error: log })
    return { status: local.exitCode, text: output.join('\n'), controller }
  }
  const image = ref('crawlfoundry')
  for (const invalid of ['ghcr.io/crawlfoundry/crawlfoundry:0.0.7', ref('app'), image.slice(0, -1)]) {
    const denied = invoke('de', invalid, 0)
    assert.equal(denied.status, 1)
    assert.match(denied.text, /vollständigen Kennung/)
    assert.deepEqual(denied.controller, [])
  }
  assert.equal(invoke('fr', image, 0).status, 1)
  const done = invoke('de', image, 0)
  assert.equal(done.status, 0)
  assert.match(done.text, /deine Sicherung/)
  assert.ok(done.controller.includes('--env=CRAWLFOUNDRY_UPDATE_LANG=de'))
  assert.deepEqual(done.controller.slice(-3), ['update', '--home', '/lab/instance'])
  const flag = '--env=CF_COMPUTER_SUBSCRIPTION=0'
  assert.ok(!done.controller.includes(flag))
  const disabled = invoke('de', image, 0, false, '0')
  assert.equal(disabled.status, 0)
  assert.deepEqual(
    disabled.controller,
    done.controller.flatMap((arg) =>
      arg === '--env=CRAWLFOUNDRY_UPDATE_LANG=de' ? [flag, arg] : [arg],
    ),
  )
  const failed = invoke('en', image, 1)
  assert.equal(failed.status, 1)
  assert.match(failed.text, /Update failed/)
  assert.match(invoke('en', image, 2).text, /Update unfinished/)
  for (const code of [null, 137, 1]) {
    const stopped = invoke('de', image, code, true)
    assert.equal(stopped.status, 2)
    assert.match(stopped.text, /Aktualisierung ist offen/)
    assert.equal(invoke('en', image, code).status, 1)
  }
})

async function volumeUpdate(t: TestContext) {
  const setup = await publishedInstallation(t, true)
  const { caller, home, instance, environment, recover } = setup
  const folder = join(dirname(home), 'updates')
  mkdirSync(folder)
  copyFileSync(recover, join(dirname(recover), instance.id + '.key'))
  const mount = realpathSync(folder).replaceAll(' ', '\\040')
  const mounts = '600 500 8:1 /data ' + mount + ' rw - ext4 /dev/sda1 rw'
  async function attempt(
    status: number,
    failure = '',
    extra: string[] = [],
    language = 'de',
    drained = false,
  ) {
    const trace = String(environment.UPDATE_TRACE)
    writeFileSync(trace, '')
    const result = await runInstaller(caller, ['update', '--offline', ...extra, '--home', home], {
      env: {
        ...environment,
        CRAWLFOUNDRY_IMAGE: ref('crawlfoundry'),
        CRAWLFOUNDRY_UPDATE_LANG: language,
        UPDATE_DRAINED: drained ? 'yes' : 'no',
        UPDATE_EPOCH: instance.epoch,
        CF_RELEASE_PUBLIC_KEY: undefined,
        CF_RELEASE_EVIDENCE: undefined,
        UPDATE_PUBLISHED: 'yes',
        UPDATE_FAIL: failure,
      },
      mounts,
    })
    assert.equal(result.status, status, result.stderr + result.stdout)
    return { ...result, log: readFileSync(trace, 'utf8') }
  }
  return { ...setup, attempt, folder, mounts }
}

type Volume = Awaited<ReturnType<typeof volumeUpdate>>

// Both predecessors must match a different prefix of the same migration history.
function releasesFor(setup: Volume, source: string, platform: string) {
  const { caller, save, before, environment } = setup
  const file = join(dirname(caller), 'images/release.json')
  const release = Release.parse(JSON.parse(readFileSync(file, 'utf8')))
  const prior = release.predecessors[0]!
  const images = prior.publication!.images
  const migrations = [
    ...release.migrations,
    { name: 'two.sql', digest: '2'.repeat(64) },
    { name: 'three.sql', digest: '3'.repeat(64) },
  ]
  const predecessors = ['0.0.6', '0.0.5'].map((version, index) => ({
    ...prior,
    version,
    schema: 2 - index,
    publication: {
      installer: ref('crawlfoundry', String(index + 1).repeat(64)),
      images: version === source ? images : { ...images, app: ref('app') },
    },
  }))
  const previous = predecessors.find((p) => p.version === source)!
  writeFileSync(file, JSON.stringify({ ...release, schema: 3, migrations, predecessors }))
  save({ ...before, version: source })
  Object.assign(environment, { UPDATE_PLATFORM: platform, UPDATE_SCHEMA: String(previous.schema) })
  return { file, release, migrations, previous }
}

async function checkSnapshot(
  setup: Volume,
  home: string,
  env: NodeJS.ProcessEnv,
  version: string,
  schema: number,
) {
  const { caller, folder, mounts } = setup
  const existing = new Set(readdirSync(folder))
  const { id } = JSON.parse(readFileSync(join(home, 'instance.json'), 'utf8')) as { id: string }
  const result = await runInstaller(caller, ['snapshot', '--home', home, '--directory', folder], {
    env: { ...env, UPDATE_INSTALLATION: id },
    mounts,
  })
  assert.equal(result.status, 0, result.stderr)
  const { checked } = JSON.parse(result.stdout) as {
    checked: Record<string, unknown>
  }
  assert.equal(checked.checked, true)
  assert.equal(checked.sourceVersion, version)
  assert.equal(checked.sourceSchema, schema)
  const added = readdirSync(folder).filter((name) => !existing.has(name))
  assert.equal(added.length, 1)
  await using copy = await unlock(
    join(folder, added[0]!),
    join(dirname(home), 'recovery', id + '.key'),
    home,
  )
  assert.equal(copy.info.source, id)
  assert.equal(copy.info.at, checked.archiveAt)
  assert.equal(copy.fingerprint, checked.fingerprint)
  assert.ok(copy.info.files.some((file) => file.name === 'old.js'))
}

for (const platform of ['linux/amd64', 'linux/arm64']) {
  for (const source of ['0.0.5', '0.0.6']) {
    await test(`published ${source} on ${platform} resumes after migration, rolls back and backs up again`, async (t) => {
      const setup = await volumeUpdate(t)
      const { attempt, caller, environment, config, home, marker, folder, before, recover, target } =
        setup
      const { file, release, migrations, previous } = releasesFor(setup, source, platform)
      const interrupted = await attempt(2, 'agent-role')
      assert.match(interrupted.log, /dump[\s\S]*operator\.verified[\s\S]*operator\.migrate\nagent-role/)
      assert.doesNotMatch(interrupted.log, /operator\.restart|operator\.finish-upgrade/)
      assert.equal((JSON.parse(readFileSync(config, 'utf8')) as { version: string }).version, source)
      const { path, fingerprint } = JSON.parse(readFileSync(marker, 'utf8')) as {
        path: string
        fingerprint: string
      }
      assert.deepEqual(
        readdirSync(folder).map((name) => join(folder, name)),
        [path],
      )
      {
        await using original = await unlock(path, recover, home)
        assert.equal(original.info.version, source)
        assert.equal(original.info.schema, previous.schema)
        assert.equal(original.fingerprint, fingerprint)
      }

      // The database committed before the controller could switch the installation.
      Object.assign(environment, { UPDATE_SCHEMA: '3' })
      const resumed = await attempt(0, '', [], 'de', true)
      assert.doesNotMatch(resumed.log, /dump|restore/)
      assert.match(resumed.log, /agent-role[\s\S]*operator\.restart[\s\S]*operator\.finish-upgrade/)
      assert.equal(existsSync(marker), false)
      const installed = JSON.parse(readFileSync(config, 'utf8')) as Record<string, unknown> & {
        images: Record<string, string>
      }
      assert.equal(installed.id, before.id)
      assert.equal(installed.epoch, before.epoch)
      assert.equal(installed.version, '0.0.7')
      assert.equal(installed.images.CF_APP_IMAGE, target.images.app)
      assert.equal(installed.rendererState, platform === 'linux/arm64' ? 'platform' : undefined)
      const env = {
        ...environment,
        CF_RELEASE_PUBLIC_KEY: undefined,
        CF_RELEASE_EVIDENCE: undefined,
        CRAWLFOUNDRY_IMAGE: ref('crawlfoundry'),
      }
      await checkSnapshot(setup, home, env, '0.0.7', 3)

      // Exercise the current recovery logic with the predecessor's image and schema metadata.
      const { schema, publication } = previous
      writeFileSync(
        file,
        JSON.stringify({
          ...release,
          version: source,
          schema,
          migrations: migrations.slice(0, schema),
          predecessors: [],
        }),
      )
      writeFileSync(
        join(dirname(file), 'published.json'),
        JSON.stringify({ platforms: [platform], images: publication.images }),
      )
      const restored = join(dirname(home), 'restored')
      const organization = randomUUID()
      const oldEnv = { ...env, CRAWLFOUNDRY_IMAGE: publication.installer, UPDATE_SCHEMA: String(schema) }
      writeFileSync(environment.UPDATE_TRACE, '')
      await recoverInstallation(
        async (dir, action, args = [], options = {}) => {
          const result = await runInstaller(caller, [action, '--home', dir, ...args], {
            env: { ...oldEnv, UPDATE_RECOVERY: organization },
            input: options.input,
          })
          assert.equal(result.status, options.status ?? 0, action + ' ' + result.stderr)
          return result.stdout.trim()
        },
        {
          source: home,
          restored,
          old: before,
          origin: before.origin,
          archive: path,
          key: recover,
          version: source,
          schema,
          fingerprint,
          email: 'owner@studio.example',
          organization,
          password: randomUUID(),
          receipts: ['b'.repeat(64)],
        },
        () => {},
      )
      assert.equal(readFileSync(join(restored, 'web/assets/old.js'), 'utf8'), 'older')
      assert.match(
        readFileSync(environment.UPDATE_TRACE, 'utf8'),
        /operator\.retire[\s\S]*operator\.replay\noperator\.resume/,
      )
      await checkSnapshot(setup, restored, oldEnv, source, schema)
    })
  }
}

await test('space lost after the dump reopens the source and retry takes a fresh backup', async (t) => {
  const { attempt, marker, folder, home, recover } = await volumeUpdate(t)
  const failed = await attempt(1, 'full-after-dump')
  assert.match(failed.stderr, /frei sind 1 MiB/)
  assert.match(failed.log, /operator\.drain[\s\S]*dump[\s\S]*database-space[\s\S]*operator\.restart/)
  assert.doesNotMatch(failed.log, /restore|operator\.migrate/)
  assert.equal(existsSync(marker), false)
  const [first] = readdirSync(folder)
  assert.ok(first && first.endsWith('.cfb'))
  const earlier = readFileSync(join(folder, first))
  writeFileSync(join(home, 'web/assets/later.js'), 'later')
  const retry = await attempt(0)
  assert.match(retry.log, /dump[\s\S]*operator\.verified[\s\S]*operator\.migrate/)
  assert.deepEqual(readFileSync(join(folder, first)), earlier)
  assert.equal(readdirSync(folder).length, 2)
  const second = readdirSync(folder).find((name) => name !== first)
  assert.ok(second)
  await using fresh = await unlock(join(folder, second), recover, home)
  assert.ok(fresh.info.files.some((file) => file.name === 'later.js'))
})

await test('a full database volume blocks the update before draining or backup', async (t) => {
  const { attempt, marker } = await volumeUpdate(t)
  const full = await attempt(1, 'database-full')
  assert.match(full.stderr, /Du brauchst [0-9]+ MiB, frei sind 1 MiB/)
  assert.doesNotMatch(full.log, /drain|dump|restore|migrate/)
  assert.equal(existsSync(marker), false)
})

await test('an unfinished recovery rehearsal keeps the copy and the original pause', async (t) => {
  const { attempt, marker, home } = await volumeUpdate(t)
  const lost = await attempt(2, 'restore-open')
  assert.match(lost.log, /operator.restore/)
  assert.doesNotMatch(lost.log, /operator.restart|operator.migrate/)
  assert.match(readFileSync(marker, 'utf8'), /"phase":"prepare"/)
  const copy = join(home, '.backup-check.json')
  assert.ok(existsSync(copy))
  const resumed = await attempt(0, '', [], 'de', true)
  assert.doesNotMatch(resumed.log, /dump/)
  assert.match(resumed.log, /operator.restore[\s\S]*operator.migrate/)
  assert.equal(existsSync(copy), false)
})

await test('losing the migration reply cannot authorize rollback or concurrent retry', async (t) => {
  const { attempt, marker } = await volumeUpdate(t)
  const lost = await attempt(2, 'lost-reply')
  assert.match(lost.stderr, /noch laufen/)
  assert.doesNotMatch(lost.log, /operator.restart/)
  const state = readFileSync(marker, 'utf8')
  assert.match(state, /"phase":"migrate"/)
  for (const reason of ['operator-running', 'transaction-open']) {
    const blocked = await attempt(2, reason)
    assert.doesNotMatch(blocked.log, /operator\.|dump|restore|stop/)
    assert.equal(readFileSync(marker, 'utf8'), state)
    assert.match(blocked.stderr, /läuft noch/)
  }
  const interrupted = await attempt(2, 'finish-upgrade')
  assert.match(interrupted.log, /operator.restart[\s\S]*operator.finish-upgrade/)
  assert.match(readFileSync(marker, 'utf8'), /"phase":"start"/)
  const resumed = await attempt(0)
  assert.match(resumed.log, /operator.finish-upgrade/)
  assert.doesNotMatch(resumed.log, /operator.migrate|restore|dump/)
  assert.equal(existsSync(marker), false)
})

await test('an active backup must stop before an update can drain or migrate', async (t) => {
  const { attempt, home, marker } = await volumeUpdate(t)
  const profile = join(home, 'secrets', 'backup-profile')
  writeFileSync(profile, '{}')
  const blocked = await attempt(2, 'backup-stop')
  assert.match(blocked.log, /backup-stop/)
  assert.doesNotMatch(blocked.log, /drain|dump|migrate/)
  assert.ok(existsSync(marker))
  unlinkSync(profile)
  assert.match((await attempt(0)).log, /drain[\s\S]*dump[\s\S]*migrate/)
  assert.equal(existsSync(marker), false)
})

await test('rollback after a second interruption restarts only a previously running backup', async (t) => {
  for (const active of [true, false]) {
    const { attempt, home, marker } = await volumeUpdate(t)
    if (active) writeFileSync(join(home, 'secrets', 'backup-profile'), '{}')
    const interrupted = await attempt(2, 'restore-open')
    assert.match(interrupted.log, /operator\.restore/)
    assert.doesNotMatch(interrupted.log, /backup-start/)
    const rollback = await attempt(1, 'database-full', [], 'de', true)
    assert.match(rollback.log, /database-space[\s\S]*operator\.restart/)
    assert.equal(rollback.log.includes('backup-start'), active)
    assert.doesNotMatch(rollback.log, /operator\.migrate/)
    assert.equal(existsSync(marker), false)
  }
})

await test('an interrupted rollback cannot reuse an archive after writes resumed', async (t) => {
  const { attempt, marker } = await volumeUpdate(t)
  await attempt(2, 'migrate')
  const saved = JSON.parse(readFileSync(marker, 'utf8')) as { path: string }
  writeFileSync(marker, JSON.stringify({ ...saved, phase: 'prepare' }))
  const result = await attempt(1)
  assert.match(result.stderr, /backup predates a restart/)
  assert.doesNotMatch(result.log, /drain|restore|operator\.migrate/)
  assert.ok(existsSync(saved.path))
  assert.equal(existsSync(marker), false)
})

await test('volume update resumes start, reports optional outages and recognizes the current image', async (t) => {
  const { attempt, folder, marker, save, before, images } = await volumeUpdate(t)
  save({
    ...before,
    images: { ...images, CF_APP_IMAGE: 'crawlfoundry.local/app:' + digest.slice(0, 20) },
  })
  assert.match((await attempt(1)).stderr, /start\.mjs --update/)
  save(before)
  for (const failure of ['profile-drift', 'missing-worker']) {
    const refused = await attempt(1, failure)
    if (failure === 'missing-worker') {
      assert.match(refused.stderr, /Nicht verfügbar: worker, github/)
      assert.match(refused.stderr, /müssen laufen: worker/)
    }
    assert.doesNotMatch(refused.log, /drain|dump|migrate/)
    assert.equal(existsSync(marker), false)
  }
  const full = await attempt(1, 'space', [], 'en')
  assert.match(full.stderr, /Insufficient free space.*[0-9]+ MiB.*[0-9]+ MiB/)
  assert.doesNotMatch(full.log, /drain|dump|restore|migrate/)
  assert.equal(existsSync(marker), false)
  assert.match((await attempt(1, 'empty-dump')).log, /dump/)
  assert.deepEqual(readdirSync(folder), [])
  const rejected = await attempt(1, 'restore')
  assert.match(rejected.log, /size[\s\S]*dump[\s\S]*size[\s\S]*restore/)
  const earlier = readdirSync(folder)
  assert.equal(earlier.length, 1)
  assert.match(earlier[0]!, /\.cfb$/)
  const interrupted = await attempt(2, 'migrate')
  assert.match(interrupted.log, /operator\.migrate/)
  assert.match(readFileSync(marker, 'utf8'), /"phase":"migrate"/)
  const journal = JSON.parse(readFileSync(marker, 'utf8')) as { path: string }
  const partial = journal.path + '.0123456789abcdef.partial'
  const other = journal.path + '.abcdef0123456789.partial'
  for (const file of [partial, other]) writeFileSync(file, 'interrupted')
  writeFileSync(marker, JSON.stringify({ ...journal, phase: 'prepare', partial: '0123456789abcdef' }))
  const stopped = await attempt(2, 'drift-after', [], 'de', true)
  assert.equal(existsSync(partial), false)
  assert.equal(readFileSync(other, 'utf8'), 'interrupted')
  assert.doesNotMatch(stopped.log, /dump/)
  assert.match(stopped.log, /operator.migrate/)
  assert.match(readFileSync(marker, 'utf8'), /"phase":"start"/)
  const archives = () =>
    readdirSync(folder)
      .filter((name) => name.endsWith('.cfb'))
      .sort()
  const files = archives()
  assert.equal(files.length, 2)
  assert.ok(files.includes(earlier[0]!))
  const archive = join(
    folder,
    files.find((name) => name !== earlier[0])!,
  )
  assert.ok(stopped.stdout.includes(archive))
  assert.doesNotMatch((await attempt(2, 'drift-after', ['--archive', archive])).log, /dump|migrate/)
  const intact = readFileSync(archive)
  writeFileSync(archive, intact.subarray(0, -1))
  assert.doesNotMatch((await attempt(2)).log, /operator.restart|dump|migrate/)
  assert.equal(existsSync(marker), true)
  writeFileSync(archive, intact)
  const resumed = await attempt(0, 'profile-start')
  assert.doesNotMatch(resumed.log, /dump|migrate/)
  assert.match(resumed.stdout, /"unavailable":\["github","suggestions"\]/)
  assert.match(resumed.stdout, /ist aktualisiert/)
  assert.equal(existsSync(marker), false)
  const current = await attempt(0, 'current')
  assert.match(current.stdout, /bereits aktuell/)
  assert.doesNotMatch(current.log, /drain|dump|migrate/)
  for (const language of ['de', 'en']) {
    const idle = await attempt(0, 'stopped', [], language)
    assert.match(idle.stdout, language === 'de' ? /angehalten.*„start“/ : /stopped.*"start"/)
    assert.doesNotMatch(idle.stderr, /failed|fehlgeschlagen/i)
    assert.doesNotMatch(idle.log, /drain|dump|migrate|restart/)
  }
  assert.deepEqual(archives(), files)
})

await test('market is mandatory for Cloud and local Connect, even before a backup', async (t) => {
  const { attempt, before, save, marker } = await volumeUpdate(t)
  const { id } = before.providers!
  const connect = { id, organizationId: id, side: 'local', binding: digest }
  for (const cloud of [true, false]) {
    save({
      ...before,
      ...(cloud && { cloud }),
      providers: { ...before.providers, ...(cloud ? { cloudMetrics: true } : { connect }) },
    })
    const refused = await attempt(1, 'market-missing', [], 'en')
    assert.match(refused.stderr, /must be running: market/)
    assert.doesNotMatch(refused.log, /drain|dump|migrate/)
    assert.equal(existsSync(marker), false)
  }
})

async function selfHostedMarket(t: TestContext) {
  const setup = await volumeUpdate(t)
  const { before, home, caller, save } = setup
  save({ ...before, github: undefined, providers: { ...before.providers, external: true } })
  for (const name of ['providers.yaml', 'market-installation.yaml']) {
    for (const dir of [home, join(dirname(caller), 'templates')]) writeFileSync(join(dir, name), name)
  }
  writeFileSync(join(home, 'secrets', 'providers-key'), 'fixture')
  const file = join(home, '.env')
  writeFileSync(file, readFileSync(file, 'utf8').replace('CF_FREE_RESEARCH=1\n', ''))
  return setup
}

await test('a running market image must match and automatic recovery still requires market', async (t) => {
  const { attempt, marker } = await selfHostedMarket(t)
  assert.doesNotMatch((await attempt(1, 'market-drift')).log, /drain|dump|migrate/)
  const interrupted = await attempt(2, 'market-drift-after')
  assert.match(interrupted.stderr, /Nicht verfügbar: market/)
  assert.match(interrupted.stderr, /laufenden Dienste/)
  assert.match(interrupted.log, /dump[\s\S]*restore[\s\S]*operator.migrate/)
  const journal = JSON.parse(readFileSync(marker, 'utf8')) as { phase: string }
  assert.equal(journal.phase, 'start')
  writeFileSync(marker, JSON.stringify({ ...journal, automatic: true }))
  assert.doesNotMatch((await attempt(2, 'market-start')).log, /dump|migrate/)
  assert.equal(existsSync(marker), true)
  const resumed = await attempt(0)
  assert.doesNotMatch(resumed.log, /dump|migrate/)
  assert.equal(existsSync(marker), false)
})

await test('manual update finishes when market fails to start and start retries it', async (t) => {
  const { attempt, marker, run, archive, recover, config, save } = await selfHostedMarket(t)
  const updated = await attempt(0, 'market-start')
  assert.match(updated.log, /dump[\s\S]*restore[\s\S]*operator.migrate[\s\S]*start-market/)
  assert.match(updated.stderr, /Nicht verfügbar: market/)
  assert.match(updated.stdout, /"unavailable":\["market"\]/)
  assert.match(updated.stdout, /ist aktualisiert/)
  assert.equal(existsSync(marker), false)
  assert.match((await attempt(0, 'current-market')).stderr, /Nicht verfügbar: market/)
  assert.match((await run(['start'])).log, /start-market/)
  assert.match((await run(['backup', '--archive', archive, '--key', recover])).log, /dump/)
  assert.match((await run(['providers', '--disable'])).out, /provider access disabled/)
  const current = JSON.parse(readFileSync(config, 'utf8')) as object
  save({ ...current, renderer: 'sha256:' + digest })
  const missing = await attempt(0, 'current-renderer')
  assert.match(missing.stderr, /Nicht verfügbar: renderer/)
  assert.match(missing.stdout, /bereits aktuell/)
})

const labImageId = 'sha256:' + 'c'.repeat(64)
const labImageRef = ref('lab', 'c'.repeat(64))
const labTemplates = ['lab.yaml', 'lab-firewall.yaml', 'renderer.seccomp', 'renderer.LICENSE']
async function labInstallation(t: TestContext, selected?: string) {
  const setup = await volumeUpdate(t)
  const { before, home, caller, target, save, environment, config, run } = setup
  Object.assign(environment, { UPDATE_LAB: 'yes' })
  const directory = dirname(caller)
  const file = join(directory, 'images/release.json')
  const release = Release.parse(JSON.parse(readFileSync(file, 'utf8')))
  const proof = release.predecessors[0]!.publication!
  proof.lab = ref('lab')
  proof.labFiles = Object.fromEntries(labTemplates.map((name) => [name, serviceDigest('old-' + name)]))
  writeFileSync(file, JSON.stringify(release))
  writeFileSync(
    join(directory, 'images/published.json'),
    JSON.stringify({ ...target, lab: labImageRef, labSource: 'e'.repeat(64) }),
  )
  const key = join(home, 'secrets/lab.env')
  for (const name of labTemplates) {
    writeFileSync(join(directory, 'templates', name), name)
    if (selected) writeFileSync(join(home, name), 'old-' + name)
  }
  if (selected) writeFileSync(key, 'CF_LAB_SECRET=' + '0'.repeat(64) + '\n')
  save({ ...before, github: undefined, lab: selected })
  const choice = () => (JSON.parse(readFileSync(config, 'utf8')) as { lab?: string }).lab
  const lab = (args: string[], status = 0, failure = '') =>
    run(
      ['lab', ...args],
      status,
      { CF_RELEASE_PUBLIC_KEY: undefined, CF_RELEASE_EVIDENCE: undefined, UPDATE_FAIL: failure },
      caller,
      false,
    )
  return { ...setup, key, choice, lab }
}

await test('lab failure never blocks the base worker, signed upgrade, diagnostics or backup', async (t) => {
  const { home, marker, attempt, choice, run, archive, recover, key, lab } = await labInstallation(
    t,
    ref('lab'),
  )
  assert.doesNotMatch((await attempt(1, 'lab-drift')).log, /drain|dump/)
  const interrupted = await attempt(2, 'migrate')
  assert.match(interrupted.log, /dump[\s\S]*restore/)
  assert.equal(choice(), ref('lab'))
  const updated = await attempt(0, 'lab-start')
  assert.doesNotMatch(updated.log, /dump/)
  assert.equal(existsSync(marker), false)
  assert.match(updated.log, /operator.migrate[\s\S]*base-worker[\s\S]*attach-lab/)
  assert.match(updated.stderr, /Labormessung nicht verfügbar/)
  assert.match(updated.stdout, /"unavailable":\["lab","lab-firewall"\]/)
  assert.equal(choice(), labImageRef)
  for (const name of labTemplates) assert.equal(readFileSync(join(home, name), 'utf8'), name)
  const missing = await run(['start'], 0, { UPDATE_FAIL: 'lab-missing' })
  assert.match(missing.err, /Lab measurements unavailable/)
  assert.doesNotMatch(missing.log, /pull|attach-worker/)
  assert.match(
    (await run(['start'], 0, { UPDATE_FAIL: 'lab-start' })).log,
    /base-worker[\s\S]*attach-lab/,
  )
  unlinkSync(key)
  unlinkSync(join(home, 'lab.yaml'))
  const status = await run(['status'])
  assert.match(status.out, /"lab": \{\s+"ready": false,\s+"reason": "unavailable"/)
  const backup = await run(['backup', '--archive', archive, '--key', recover])
  assert.match(backup.log, /dump/)
  assert.match(backup.err, /Lab measurements unavailable/)
  assert.match((await lab(['--disable'], 0, 'lab-running')).log, /remove-lab/)
  assert.equal(choice(), undefined)
  for (const name of labTemplates) assert.equal(existsSync(join(home, name)), false)
})

await test('lab activation is reversible after either start fails and cleans up interrupted changes', async (t) => {
  const { home, attempt, choice, lab, key } = await labInstallation(t)
  assert.doesNotMatch((await attempt(0)).log, /inspect-lab|attach-lab/)
  for (const failure of ['lab-start', 'lab-worker']) {
    const result = await lab(['--enable'], 1, failure)
    assert.match(result.log, /attach-lab[\s\S]*base-worker/)
    assert.equal(choice(), undefined)
    for (const name of labTemplates) assert.equal(existsSync(join(home, name)), false)
    assert.equal(existsSync(key), false)
  }
  const installed = await lab(['--enable'], 0, 'lab-pull')
  assert.match(installed.log, /pull[\s\S]*attach-lab[\s\S]*attach-worker/)
  assert.equal(choice(), labImageRef)
  await lab(['--disable'])
  assert.equal(choice(), undefined)
  assert.equal(existsSync(key), false)
  writeFileSync(join(home, 'lab.yaml'), 'lab.yaml')
  await lab(['--disable'])
  assert.equal(existsSync(join(home, 'lab.yaml')), false)
  await lab(['--image', labImageId])
  assert.equal(choice(), labImageId)
  await lab(['--disable'])
  assert.equal(choice(), undefined)
})

await test('updates keep the selected local lab ID and reject a stale bundled digest', async (t) => {
  const { attempt, choice, config, save } = await labInstallation(t, labImageId)
  const result = await attempt(0)
  assert.doesNotMatch(result.log, /pull/)
  assert.match(result.log, /attach-worker/)
  assert.equal(choice(), labImageId)
  save({ ...(JSON.parse(readFileSync(config, 'utf8')) as object), lab: ref('lab') })
  assert.match((await attempt(1, 'current')).stderr, /installed and running images/)
})

await test('publishing waits for main verification and exercises both published upgrades on each runner', () => {
  const verify = readFileSync('.github/workflows/verify.yml', 'utf8')
  const images = readFileSync('.github/workflows/images.yml', 'utf8')
  assert.match(verify, /push:\s+branches: \[main\]/)
  const gate = images.indexOf('actions/workflows/verify.yml/runs')
  assert.ok(gate > 0 && gate < images.indexOf('corepack pnpm package'))
  const preview = images.indexOf('--check-postgres')
  assert.ok(
    preview > images.indexOf('corepack pnpm package') && preview < images.indexOf('Build and push'),
  )
  // The approval may come early. The build still waits for a successful run on this commit.
  assert.match(images, /\.head_sha == \$sha[\s\S]*then \.conclusion[\s\S]*test "\$state" = success/)
  assert.ok(images.indexOf('test "$state" = success') < images.indexOf('actions/checkout@'))
  assert.match(
    images,
    /runner: \[ubuntu-24.04, ubuntu-24.04-arm\]\s+source: \[fresh, '0.0.5', '0.0.6'\]/,
  )
  assert.match(images, /cf install[\s\S]*\/api\/v1\/setup[\s\S]*cf update[\s\S]*cf status/)
  assert.match(images, /windows:\s+needs: \[publish, install\]/)
  assert.match(images, /CF_INSTALLER: \$\{\{ needs.publish.outputs.installer \}\}/)
  assert.match(images, /install -m 755 linux.sh CrawlFoundry.command/)
  assert.match(images, /sha256sum CrawlFoundry-Setup.exe CrawlFoundry-macOS.zip linux.sh > SHA256SUMS/)
  assert.match(images, /subject-path: \|[\s\S]*downloads\/SHA256SUMS/)
})
