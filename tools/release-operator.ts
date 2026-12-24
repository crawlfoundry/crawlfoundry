import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { readUpdateSource } from '../deploy/update-source.ts'

// Use the same offline reader as the installation. Never archive a signer's
// working directory, which can include private measurements and signing files.
export async function operatorPackage(source: string, output: string, publicKey: string) {
  const home = resolve(output)
  mkdirSync(home, { mode: 0o700 })
  const { index, bundle } = await readUpdateSource({ home, source, publicKey, offline: true })
  const file = join(home, 'crawlfoundry-' + index.version + '-operator.tar.gz')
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
