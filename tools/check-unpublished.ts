// Stops the publishing workflow if a version already exists in the registry.
//   node tools/check-unpublished.ts ghcr.io/OWNER/crawlfoundry:0.0.2
import { spawnSync } from 'node:child_process'

// A refused login or a network failure says nothing about the version. Only the
// answer of the registry for exactly this image counts as not published.
export function published(ref: string, { status, stderr }: { status: number | null; stderr: string }) {
  if (status === 0) return true
  if (status !== null && stderr.trim().split('\n').at(-1) === 'ERROR: ' + ref + ': not found')
    return false
  throw new Error('Could not check ' + ref + '. Nothing was published.\n' + stderr.trim())
}

if (import.meta.main) {
  const ref = process.argv[2]
  if (!ref) throw new Error('Name the image with its version')
  try {
    const result = spawnSync('docker', ['buildx', 'imagetools', 'inspect', ref], {
      encoding: 'utf8',
      stdio: ['ignore', 'ignore', 'pipe'],
      timeout: 60000,
    })
    if (published(ref, { status: result.status, stderr: result.stderr ?? '' }))
      throw new Error('This version is already published.')
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Could not check the registry')
    process.exitCode = 1
  }
}
