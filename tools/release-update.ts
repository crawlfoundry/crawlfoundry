import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { checkChannelSignature, signedRelease } from '../deploy/attestation.ts'
import { Notes, releaseAutomation } from '../deploy/check-update.ts'
import { Release } from '../deploy/manifest.ts'
import { signedPredecessor } from '../deploy/release-predecessor.ts'
import {
  maxIndexBytes,
  maxUpdateBytes,
  StableIndex,
  updateEvidence,
  UpdateFiles,
} from '../deploy/update-index.ts'
import { outsideDistribution } from './release-package.ts'

type Inputs = {
  bundle: string
  evidence: string
  publicKey: string
  sequence: number
  expiresAt: number
  predecessor: { bundle: string; evidence: string }
}

// Only the five public proofs leave the evidence directory. In particular, keep the raw
// measurements, the independently distributed key and all signing inputs off the channel.
function collectFiles(bundle: string, evidence: string) {
  const files: UpdateFiles = []
  let size = 0
  function add(path: string, file: string) {
    const stat = lstatSync(file)
    if (!stat.isFile() || stat.nlink !== 1) throw new Error('Expected a regular release file')
    size += 4 * Math.ceil(stat.size / 3)
    if (size > maxUpdateBytes) throw new Error('Release exceeds update size limit')
    files.push({ path, data: readFileSync(file, 'base64') })
  }
  if (!lstatSync(bundle).isDirectory() || !lstatSync(evidence).isDirectory())
    throw new Error('Expected release directories')
  for (const name of updateEvidence) add('evidence/' + name, join(evidence, name))
  function visit(folder: string, prefix: string) {
    for (const name of readdirSync(folder).sort()) {
      if (prefix === 'dist/' && !['images', 'templates', 'cf.mjs'].includes(name))
        throw new Error('Unexpected release entry')
      const file = join(folder, name)
      const path = prefix + name
      if (lstatSync(file).isDirectory()) visit(file, path + '/')
      else add(path, file)
    }
  }
  visit(bundle, 'dist/')
  if (!files.some((file) => file.path === 'dist/cf.mjs')) throw new Error('Missing release controller')
  return UpdateFiles.parse(files)
}

function metadata(input: Inputs, now: number) {
  const { bundle, evidence, publicKey, predecessor } = input
  const release = Release.parse(JSON.parse(readFileSync(join(bundle, 'images/release.json'), 'utf8')))
  const record = signedRelease(evidence, publicKey, bundle, release)
  const notes = Notes.parse(
    JSON.parse(readFileSync(join(bundle, 'templates/release-notes.json'), 'utf8')),
  )
  const { version, platform, schema, predecessors } = release
  if (
    notes.version !== version ||
    Date.parse(notes.published) > now ||
    release.migrations.length !== schema ||
    predecessors.some(
      (p) =>
        p.fixture ||
        p.version === '0.0.0' ||
        p.schema > schema ||
        version.localeCompare(p.version, 'en', { numeric: true }) <= 0,
    )
  )
    throw new Error('Invalid stable release metadata')
  const automation = releaseAutomation(record.previousVersion, notes, now)
  if (automation !== notes.automation)
    throw new Error('Release notes do not allow the requested automation')
  const old = signedPredecessor(
    predecessor.bundle,
    predecessor.evidence,
    publicKey,
    version,
    release.migrations,
  )
  if (old.version !== record.previousVersion) throw new Error('Unexpected previous release')
  if (
    automation !== 'manual' &&
    (old.schema !== schema ||
      old.images.postgres !== record.images.postgres ||
      predecessors.some((p) => p.schema !== schema))
  )
    throw new Error('Automatic update requires an unchanged schema and PostgreSQL image')
  return { version, platform, schema, predecessors, automation }
}

export function prepareUpdate(input: Inputs) {
  const { sequence, expiresAt } = input
  const now = Date.now()
  if (expiresAt <= now) throw new Error('Stable index has expired')
  outsideDistribution(
    input.bundle,
    input.publicKey,
    input.evidence,
    input.predecessor.bundle,
    input.predecessor.evidence,
  )
  const key = lstatSync(input.publicKey)
  if (
    !key.isFile() ||
    key.size > 8192 ||
    !readFileSync(input.publicKey, 'utf8').startsWith('-----BEGIN PUBLIC KEY-----')
  )
    throw new Error('Supply the independently pinned public key')
  const files = collectFiles(input.bundle, input.evidence)
  const release = metadata(input, now)
  const content = Buffer.from(JSON.stringify(files))
  if (content.length > maxUpdateBytes) throw new Error('Release exceeds update size limit')
  const archive = gzipSync(content, { level: 9 })
  const index = StableIndex.parse({
    channel: 'stable',
    sequence,
    expiresAt,
    ...release,
    archive: {
      name: 'crawlfoundry-' + release.version + '.json.gz',
      bytes: archive.length,
      sha256: createHash('sha256').update(archive).digest('hex'),
    },
  })
  const bytes = Buffer.from(JSON.stringify(index) + '\n')
  if (bytes.length > maxIndexBytes) throw new Error('Stable index exceeds size limit')
  return { index, bytes, archive }
}

// Regenerate the exact bytes for the second pass. The offline signer never runs in CI.
export function writeUpdate(output: string, input: Inputs, signature?: Buffer) {
  outsideDistribution(input.bundle, dirname(output))
  outsideDistribution(input.predecessor.bundle, dirname(output))
  const { index, bytes, archive } = prepareUpdate(input)
  if (signature) checkChannelSignature(bytes, signature, input.publicKey)
  mkdirSync(output, { mode: 0o700 })
  writeFileSync(join(output, index.archive.name), archive, { flag: 'wx' })
  writeFileSync(join(output, 'stable.json'), bytes, { flag: 'wx' })
  if (signature) writeFileSync(join(output, 'stable.sig'), signature, { flag: 'wx' })
  return index
}

// Bind a lab run to the exact local build, predecessor and signed channel.
// Neither a previously valid index nor a second build is interchangeable.
export function verifyChannel(
  directory: string,
  input: Omit<Inputs, 'sequence' | 'expiresAt'>,
  manualOnly = false,
) {
  const entries = readdirSync(directory, { withFileTypes: true })
  if (
    !lstatSync(directory).isDirectory() ||
    entries.length !== 3 ||
    entries.some((entry) => !entry.isFile())
  )
    throw new Error('Require exactly three regular channel files')
  const record = readFileSync(join(directory, 'stable.json'))
  checkChannelSignature(record, readFileSync(join(directory, 'stable.sig')), input.publicKey)
  const { sequence, expiresAt } = StableIndex.parse(JSON.parse(record.toString('utf8')))
  const { index, bytes, archive } = prepareUpdate({ ...input, sequence, expiresAt })
  if (!record.equals(bytes) || !archive.equals(readFileSync(join(directory, index.archive.name))))
    throw new Error('Stable channel differs from the verified release')
  if (manualOnly && index.automation !== 'manual')
    throw new Error('Automatic updates require the isolated proxy lab')
  const previous = Release.parse(
    JSON.parse(readFileSync(join(input.predecessor.bundle, 'images/release.json'), 'utf8')),
  )
  return { index, previous: previous.version }
}

export function releaseChannel(args: string[], manualOnly = false) {
  if (args.length === 0) return
  const [action, directory] = args
  const {
    CF_PREDECESSOR_DIST: bundle,
    CF_PREDECESSOR_EVIDENCE: proof,
    CF_RELEASE_EVIDENCE: evidence,
    CF_RELEASE_PUBLIC_KEY: publicKey,
  } = process.env
  if (
    action !== '--channel' ||
    !directory ||
    args.length !== 2 ||
    !bundle ||
    !proof ||
    !evidence ||
    !publicKey
  )
    throw new Error('Provide exactly --channel DIR and independently validated release inputs')
  const { index, previous } = verifyChannel(
    directory,
    {
      bundle: 'dist',
      publicKey,
      evidence,
      predecessor: { bundle, evidence: proof },
    },
    manualOnly,
  )
  return { index, previous, directory, controller: join(bundle, 'cf.mjs'), proof }
}

if (import.meta.main) {
  const [mode, output, sequence, expiresAt, signature] = process.argv.slice(2)
  const {
    CF_RELEASE_PUBLIC_KEY: publicKey,
    CF_RELEASE_EVIDENCE: evidence,
    CF_PREDECESSOR_DIST: bundle,
    CF_PREDECESSOR_EVIDENCE: proof,
  } = process.env
  if (
    !publicKey ||
    !evidence ||
    !bundle ||
    !proof ||
    !output ||
    !sequence ||
    !expiresAt ||
    !/^[1-9]\d*$/.test(sequence) ||
    !/^[1-9]\d*$/.test(expiresAt) ||
    !(
      (mode === 'prepare' && process.argv.length === 6) ||
      (mode === 'verify' && process.argv.length === 7 && signature)
    )
  )
    throw new Error(
      'Provide release inputs and prepare OUT SEQUENCE EXPIRY or verify OUT SEQUENCE EXPIRY SIGNATURE',
    )
  try {
    writeUpdate(
      output,
      {
        bundle: 'dist',
        evidence,
        publicKey,
        sequence: Number(sequence),
        expiresAt: Number(expiresAt),
        predecessor: { bundle, evidence: proof },
      },
      signature ? readFileSync(signature) : undefined,
    )
  } catch {
    console.error(
      'Release blocked. Check the signed inputs, notes, index parameters, signature and fresh output path.',
    )
    process.exitCode = 1
  }
}
