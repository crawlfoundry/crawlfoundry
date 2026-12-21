import { createHash, createPublicKey, verify } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { gunzipSync } from 'node:zlib'
import { z } from 'zod'
import { signedRelease } from './attestation.ts'
import { Notes } from './check-update.ts'
import { atomicFile } from './files.ts'
import { sourceDigest } from './hash.ts'
import { Release } from './manifest.ts'
import {
  maxIndexBytes,
  maxUpdateBytes,
  StableIndex,
  updateEvidence,
  UpdateFiles,
} from './update-index.ts'

const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex')
const hash = z.string().regex(/^[0-9a-f]{64}$/)
const Seen = z.strictObject({
  sequence: z.int().positive(),
  version: Release.shape.version,
  index: hash,
  archive: hash,
  key: hash,
})
type Source = {
  home: string
  source: string
  publicKey: string
  offline: boolean
  current?: string
  trustKey?: string
  confirmedSequence?: number
}

function localFile(file: string, limit: number) {
  const stat = lstatSync(file)
  if (!stat.isFile() || stat.size > limit) throw new Error('Review the local release files')
  return readFileSync(file)
}

// Only GitHub release downloads can redirect, first to a tag and then its asset CDN.
async function download(base: URL, name: string, limit: number) {
  const github =
    base.origin === 'https://github.com' &&
    /^\/[\w.-]+\/[\w.-]+\/releases\/(latest\/download|download\/[\w.-]+)\/$/.test(base.pathname)
  let url = new URL(name, base)
  const signal = AbortSignal.timeout(90_000)
  for (let hop = 0; hop <= 2; hop++) {
    const result = await fetch(url, { signal, redirect: 'manual', credentials: 'omit' })
    if (result.status === 200 && result.body && Number(result.headers.get('content-length')) <= limit) {
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of result.body) {
        size += chunk.length
        if (size > limit) throw new Error('Oversized update file')
        chunks.push(Buffer.from(chunk))
      }
      return Buffer.concat(chunks)
    }
    await result.body?.cancel()
    const location = result.headers.get('location')
    if (
      !github ||
      !location ||
      url.origin !== base.origin ||
      ![301, 302, 303, 307, 308].includes(result.status)
    )
      break
    const next = new URL(location, url)
    const prefix = base.pathname.split('/releases/')[0] + '/releases/download/'
    const tag =
      next.origin === base.origin &&
      next.pathname.startsWith(prefix) &&
      next.pathname.endsWith('/' + name) &&
      !next.search
    const asset =
      next.origin === 'https://release-assets.githubusercontent.com' &&
      next.pathname.startsWith('/github-production-release-asset/')
    if (next.username || next.password || next.hash || !(tag || asset)) break
    url = next
  }
  throw new Error('Update source unavailable or redirected outside the selected release')
}

async function readAsset(source: Source, name: string, limit: number) {
  if (/^https:\/\//i.test(source.source)) {
    if (source.offline) throw new Error('Use a local release directory offline')
    const base = new URL(source.source)
    if (base.username || base.password || base.search || base.hash)
      throw new Error('Use a public HTTPS release directory without credentials or parameters')
    if (!base.pathname.endsWith('/')) base.pathname += '/'
    return download(base, name, limit)
  }
  if (/^[a-z][a-z0-9+.-]*:\/\/|^[\\/]{2}/i.test(source.source))
    throw new Error('Select one local directory or HTTPS release source')
  const path = realpathSync(source.source)
  const key = relative(path, realpathSync(source.publicKey))
  if (!isAbsolute(key) && !key.startsWith('..' + sep))
    throw new Error('Keep the trusted public key outside the release directory')
  return localFile(join(path, name), limit)
}

function checkIndex(source: Source, bytes: Buffer, signature: Buffer) {
  const publicKey = createPublicKey(localFile(source.publicKey, 8192))
  if (publicKey.asymmetricKeyType !== 'ed25519' || !verify(null, bytes, publicKey, signature))
    throw new Error('Invalid stable index signature')
  const index = StableIndex.parse(JSON.parse(bytes.toString('utf8')))
  const key = digest(publicKey.export({ type: 'spki', format: 'der' }))
  const file = join(source.home, 'stable-state.json')
  const old = existsSync(file)
    ? Seen.parse(JSON.parse(localFile(file, 4096).toString('utf8')))
    : undefined
  const current = {
    sequence: index.sequence,
    version: index.version,
    key,
    index: digest(bytes),
    archive: index.archive.sha256,
  }
  if (source.trustKey !== undefined ? source.trustKey !== key : old && old.key !== key)
    throw new Error('Verify the new signing key independently before confirming its fingerprint')
  if (
    index.expiresAt <= Date.now() ||
    (source.current && index.version.localeCompare(source.current, 'en', { numeric: true }) < 0) ||
    (old &&
      (old.sequence > index.sequence ||
        (old.sequence === index.sequence && old.index !== current.index) ||
        index.version.localeCompare(old.version, 'en', { numeric: true }) < 0 ||
        (old.version === index.version && old.archive !== current.archive)))
  )
    throw new Error('Expired, conflicting or older stable index')
  if (
    source.confirmedSequence !== undefined &&
    (source.confirmedSequence !== index.sequence || old?.index !== current.index)
  )
    throw new Error('Preview the current index before confirming its sequence')
  if (!isDeepStrictEqual(current, old)) atomicFile(file, JSON.stringify(current))
  return index
}

function extract(root: string, archive: Buffer, index: StableIndex, publicKey: string) {
  if (archive.length !== index.archive.bytes || digest(archive) !== index.archive.sha256)
    throw new Error('Unexpected release archive size or hash')
  const json = gunzipSync(archive, { maxOutputLength: maxUpdateBytes })
  const files = UpdateFiles.parse(JSON.parse(json.toString('utf8')))
  for (const { path, data } of files) {
    const file = join(root, path)
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    writeFileSync(file, Buffer.from(data, 'base64'), { flag: 'wx', mode: 0o600 })
  }
  const bundle = join(root, 'dist')
  const evidence = join(root, 'evidence')
  if (
    !isDeepStrictEqual(readdirSync(evidence).sort(), [...updateEvidence].sort()) ||
    !lstatSync(join(bundle, 'cf.mjs')).isFile()
  )
    throw new Error('Incomplete release package')
  const manifest = Release.parse(JSON.parse(readFileSync(join(bundle, 'images/release.json'), 'utf8')))
  const record = signedRelease(evidence, publicKey, bundle, manifest)
  const info = Notes.parse(
    JSON.parse(readFileSync(join(bundle, 'templates/release-notes.json'), 'utf8')),
  )
  if (
    info.version !== index.version ||
    Date.parse(info.published) > Date.now() ||
    manifest.version !== index.version ||
    info.automation !== index.automation ||
    manifest.platform !== index.platform ||
    manifest.schema !== index.schema ||
    manifest.migrations.length !== index.schema ||
    !isDeepStrictEqual(manifest.predecessors, index.predecessors) ||
    index.predecessors.some(
      (p) =>
        p.fixture ||
        p.version === '0.0.0' ||
        p.schema > index.schema ||
        index.version.localeCompare(p.version, 'en', { numeric: true }) <= 0,
    ) ||
    !index.predecessors.some((p) => p.version === record.previousVersion && p.webCompatible)
  )
    throw new Error('Release evidence and index disagree')
}

export async function readUpdateSource(source: Source) {
  const bytes = await readAsset(source, 'stable.json', maxIndexBytes)
  const signature = await readAsset(source, 'stable.sig', 64)
  const index = checkIndex(source, bytes, signature)
  const archive = await readAsset(source, index.archive.name, index.archive.bytes)
  const base = join(realpathSync(source.home), 'updates')
  if (!existsSync(base)) mkdirSync(base, { mode: 0o700 })
  if (!lstatSync(base).isDirectory() || realpathSync(base) !== base)
    throw new Error('Use a private local updates directory')
  const stage = mkdtempSync(join(base, '.incoming-'))
  const target = join(base, index.version)
  try {
    extract(stage, archive, index, source.publicKey)
    if (existsSync(target)) {
      if (!lstatSync(target).isDirectory() || sourceDigest(stage) !== sourceDigest(target))
        throw new Error('Review the changed local release directory')
    } else renameSync(stage, target)
  } finally {
    if (existsSync(stage) && realpathSync(stage) === stage && dirname(stage) === base)
      rmSync(stage, { recursive: true, maxRetries: 3 })
  }
  return { index, bundle: join(target, 'dist'), evidence: join(target, 'evidence') }
}
