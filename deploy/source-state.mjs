// What a source checkout contains and whether it may follow an installed build. The start script
// reads this before the dependencies are installed and therefore uses Node built-ins only.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const git = (root, ...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true })

export const readJson = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined)

// A downloaded archive has no commit. It may lie inside another repository, so look for its own.
export function checkout(root) {
  const head = existsSync(join(root, '.git')) ? git(root, 'rev-parse', 'HEAD') : undefined
  if (head?.status !== 0) return { changed: true }
  const { status, stdout } = git(root, 'status', '--porcelain')
  return { commit: head.stdout.trim(), changed: status !== 0 || stdout !== '' }
}

// The state a package for this installation replaces. Every commit carries the same version until
// a release, so only the history of the checkout tells a newer source from an older one.
export function replacement(root, home) {
  // An interrupted update may already have entered the images of its target.
  const { id, images } =
    readJson(join(home, 'update.json'))?.before ?? readJson(join(home, 'instance.json'))
  if (images.CF_APP_IMAGE.includes('@'))
    throw new Error('This installation runs a signed release. Update it with the next signed package.')
  const commit = readJson(join(home, 'source.json'))?.commit
  if (commit && git(root, 'merge-base', '--is-ancestor', commit, 'HEAD').status !== 0)
    throw new Error(
      'The installation was built from commit ' +
        commit.slice(0, 12) +
        ', which this checkout does not contain. An older or separate source cannot replace it. ' +
        'Run git pull on the branch you installed from, or merge that commit.',
    )
  return {
    installation: id,
    images: {
      app: images.CF_APP_IMAGE,
      worker: images.CF_WORKER_IMAGE,
      browser: images.CF_BROWSER_IMAGE,
    },
    ...(commit && { commit }),
  }
}
