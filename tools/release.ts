import { outsideDistribution, verifyPackage } from './release-package.ts'
import { writePublication } from './release-notes.ts'
import { verifyObservations } from './release-observations.ts'
import { releaseChannel } from './release-update.ts'
import { prepareRequest } from './release-request.ts'
import { installationPackage } from './release-operator.ts'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { z } from 'zod'

function output(program: string, args: string[]) {
  const result = spawnSync(program, args, { encoding: 'utf8', windowsHide: true, timeout: 30000 })
  if (result.status !== 0) return undefined
  return result.stdout.trim()
}
const hash = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex')
function tree(root: string) {
  const checksum = createHash('sha256')
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((e) => {
      if (!e.isDirectory() && !e.isFile()) throw new Error('Unsupported file in release')
      return e.isFile()
    })
    .map((e) => join(e.parentPath, e.name).replaceAll('\\', '/'))
    .sort()) {
    checksum.update(entry + '\0' + hash(entry) + '\n')
  }
  return checksum.digest('hex')
}
const gaps: string[] = []
const fail = (reason: string) => gaps.push(reason)
const commit = output('git', ['rev-parse', '--verify', 'HEAD'])
if (!commit) fail('No source commit to verify')
if (output('git', ['status', '--porcelain']) !== '') fail('Working tree differs from the release commit')
if (commit && output('gitleaks', ['git', '--no-banner', '--redact']) === undefined)
  fail('History scan unavailable or failed')
if (output('docker', ['version', '--format', '{{.Server.Os}}/{{.Server.Arch}}']) !== 'linux/amd64')
  fail('Linux amd64 Docker engine unavailable')
if (!output('docker', ['compose', 'version', '--short'])) fail('Docker Compose unavailable')
const keys = process.env.CF_RELEASE_PUBLIC_KEY
const dir = process.env.CF_RELEASE_EVIDENCE
const [action, channel, folder, checks] = process.argv.slice(2)
const request = action === '--lab' || action === '--signing-request'
const inspect = (ref: string, field: string) =>
  output('docker', ['image', 'inspect', '--format', field, ref])
let verified: ReturnType<typeof verifyPackage> | undefined
try {
  const { version } = z
    .object({ version: z.string() })
    .parse(JSON.parse(readFileSync('package.json', 'utf8')))
  const index = readFileSync('apps/web/dist/index.html', 'utf8')
  if (!index.includes('name="cf-release" content="' + version + '"')) fail('Web version mismatch')
  const expected = {
    version,
    commit,
    web: tree('apps/web/dist'),
    migrations: tree('packages/database/migrations'),
    lock: hash('pnpm-lock.yaml'),
  }
  if (request) {
    if (!channel || !folder || process.argv.length !== (action === '--lab' ? 5 : 6) || checks === '')
      fail('Use --lab IMAGES NEW_DIR or --signing-request IMAGES NEW_DIR CHECKS')
    if (!gaps.length && channel && folder)
      console.log(
        'Unsigned inputs for build ' +
          (await prepareRequest(expected, inspect, channel, folder, checks)),
      )
  } else if (!dir || !keys) {
    fail('Provide a signed release record and its independent verification key')
    fail('Missing installation, upgrade, both proxies, network and restore evidence')
    fail('Missing tested client, load and seven-day endurance evidence')
  } else {
    verified = verifyPackage(dir, keys, inspect)
    const data = verified.record
    if (
      data.commit !== expected.commit ||
      data.version !== expected.version ||
      data.web !== expected.web ||
      data.lock !== expected.lock ||
      data.migrations !== expected.migrations
    )
      fail('Release inputs do not match this checkout')
    try {
      await verifyObservations(dir, data)
    } catch {
      fail('Raw load observations are incomplete, invalid or inconsistent with the signed build')
    }
  }
} catch {
  fail(
    request
      ? 'Check package, images, notes, evidence and new output directory'
      : 'Check signed release inputs, complete bilingual notes and optional security notices',
  )
}
const preparing = process.argv.length === 2
if (
  !request &&
  !preparing &&
  ((action !== '--channel' && action !== '--manual-channel') || !channel || process.argv.length !== 4)
)
  fail('Specify --manual-channel DIR or --channel DIR for final channel acceptance')
if (!gaps.length && action === '--manual-channel' && channel) {
  try {
    releaseChannel(['--channel', channel], true)
  } catch {
    fail('Require a verified manual channel or run the isolated proxy lab')
  }
}
if (!gaps.length && action === '--channel' && channel) {
  if (process.platform !== 'linux' || process.env.CF_ISOLATED_INSTALL_TEST !== 'yes')
    fail('Require a separate disposable Linux release lab')
  else {
    const lab = spawnSync(process.execPath, ['tests/release/proxies.ts', '--channel', channel], {
      stdio: 'inherit',
    })
    if (lab.status !== 0) fail('Signed installation and channel upgrade did not pass both proxies')
  }
}
const destination = process.env.CF_RELEASE_PUBLICATION
const installer = process.env.CF_RELEASE_INSTALLER
if (!gaps.length && preparing && verified && dir && keys && installer)
  installationPackage('dist', dir, keys, installer, verified.record)
if (!gaps.length && verified && destination) {
  const folder = resolve(destination)
  for (const input of [
    'dist',
    dir,
    channel,
    process.env.CF_PREDECESSOR_DIST,
    process.env.CF_PREDECESSOR_EVIDENCE,
  ])
    if (input) outsideDistribution(input, dirname(folder))
  writePublication(folder, verified.publication)
}
if (gaps.length) {
  for (const reason of gaps) console.error('BLOCKED · ' + reason)
  process.exitCode = 1
} else if (!request)
  console.log(
    preparing
      ? 'Signed installation package checked. No update channel approved.'
      : action === '--channel'
        ? 'Release inputs and signed channel verified through both proxies'
        : 'Signed manual channel verified',
  )
