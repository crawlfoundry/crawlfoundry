import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { readUpdateSource } from '../deploy/update-source.ts'
import { Release } from '../deploy/manifest.ts'
import { verifiedPublication } from './release-notes.ts'
import { collectFiles } from './release-update.ts'
import { outsideDistribution } from './release-package.ts'

// Use the same offline reader as the installation. Never archive a signer's
// working directory, which can include private measurements and signing files.
export async function operatorPackage(source: string, output: string, publicKey: string) {
  const home = resolve(output)
  mkdirSync(home, { mode: 0o700 })
  const { index, bundle } = await readUpdateSource({ home, source, publicKey, offline: true })
  return archive(home, bundle, index.version)
}

// The first installation has no stable index. Recheck the exact copy after
// selecting only the distribution and the five public proofs, before archiving.
export function installationPackage(
  bundle: string,
  evidence: string,
  publicKey: string,
  output: string,
  approved: ReturnType<typeof verifiedPublication>['record'],
) {
  const home = resolve(output)
  outsideDistribution(bundle, dirname(home))
  outsideDistribution(evidence, dirname(home))
  const files = collectFiles(bundle, evidence)
  mkdirSync(home, { mode: 0o700 })
  for (const { path, data } of files) {
    const target = join(home, path)
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
    writeFileSync(target, Buffer.from(data, 'base64'), { flag: 'wx', mode: 0o600 })
  }
  const copy = join(home, 'dist')
  const manifest = Release.parse(JSON.parse(readFileSync(join(copy, 'images/release.json'), 'utf8')))
  const { record } = verifiedPublication(join(home, 'evidence'), publicKey, copy, manifest)
  if (!isDeepStrictEqual(record, approved)) throw new Error('The approved release changed')
  return archive(home, copy, record.version)
}

function archive(home: string, bundle: string, version: string) {
  const file = join(home, 'crawlfoundry-' + version + '-operator.tar.gz')
  execFileSync('tar', ['-czf', file, '-C', dirname(bundle), 'dist', 'evidence'], {
    windowsHide: true,
  })
  return file
}

if (import.meta.main) {
  const [, , channel, output] = process.argv
  const key = process.env.CF_RELEASE_PUBLIC_KEY
  if (!channel || !output || !key || process.argv.length !== 4)
    throw new Error('Provide CHANNEL NEW_OUTPUT and an independent CF_RELEASE_PUBLIC_KEY')
  await operatorPackage(channel, output, key)
}
