// What a source checkout contains, which packages it keeps and which of them an installation runs.
// The start script reads this before the dependencies are installed, so only Node built-ins here.
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { serviceDigests } from './hash.ts'

type Identity = { build: string; commit?: string | undefined; changed: boolean }
type Instance = { id: string; origin: string; images: Record<string, string> }
type Journal = {
  path: string
  before: Instance
  after: Instance
  builds?: { from?: Identity; to: Identity }
}
export type Package = { folder: string; source?: Identity; images: Record<string, string> }
type State = { id: string; images: Record<string, string>; source?: Identity }

const read = (file: string): unknown =>
  existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined
export const instance = (home: string) => read(join(home, 'instance.json')) as Instance | undefined
export const journal = (home: string) => read(join(home, 'update.json')) as Journal | undefined
const identity = (folder: string) => read(join(folder, 'source.json')) as Identity | undefined

const git = (root: string, ...args: string[]) =>
  spawnSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true })

// A downloaded archive has no commit. It may lie inside another repository, so look for its own.
export function checkout(root: string) {
  const head = existsSync(join(root, '.git')) ? git(root, 'rev-parse', 'HEAD') : undefined
  if (head?.status !== 0) return { changed: true }
  const { status, stdout } = git(root, 'status', '--porcelain')
  return { commit: head.stdout.trim(), changed: status !== 0 || stdout !== '' }
}

// The same commit without local changes gives the same package again.
export const sameBuild = (a: Identity, b: Identity) =>
  a.build === b.build || (!!a.commit && a.commit === b.commit && !a.changed && !b.changed)

// An interrupted update may already have entered the images and the build of its target.
export function installed(home: string): State | undefined {
  const update = journal(home)
  const current = update?.before ?? instance(home)
  if (!current) return
  // A signed release that replaced a build from source leaves the record of that build behind.
  const signed = current.images.CF_APP_IMAGE?.includes('@')
  const source = update?.builds ? update.builds.from : signed ? undefined : identity(home)
  return { id: current.id, images: current.images, ...(source && { source }) }
}

const services = ['app', 'worker', 'browser'] as const
const image = (images: Record<string, string>, name: string) =>
  images['CF_' + name.toUpperCase() + '_IMAGE'] ?? ''
const programs = (pack: Package, images: Record<string, string>) =>
  services.every(
    (name) =>
      image(images, name) ===
      'crawlfoundry.local/' + name + ':' + String(pack.images[name]).slice(0, 20),
  )

export const packageStore = (root: string) => join(root, '.build', 'packages')
export function packageIn(folder: string): Package | undefined {
  const release = read(join(folder, 'images', 'release.json')) as Package | undefined
  if (!release || !existsSync(join(folder, 'cf.mjs'))) return
  const source = identity(folder)
  return { folder, images: release.images, ...(source && { source }) }
}
// dist holds a copy of one of them, or what "pnpm package" built.
export function packages(root: string) {
  const store = packageStore(root)
  const names = existsSync(store) ? readdirSync(store) : []
  return [...names.map((name) => join(store, name)), join(root, 'dist')].flatMap(
    (folder) => packageIn(folder) ?? [],
  )
}
// The package an installation runs. Packages without a record are recognized by their programs.
export function packageOf(root: string, { images, source }: State) {
  const all = packages(root)
  if (!source) return all.find((pack) => !pack.source && programs(pack, images))
  return (
    all.find((pack) => pack.source?.build === source.build) ??
    all.find((pack) => pack.source && sameBuild(pack.source, source))
  )
}

// The package an installation runs, unless it is this one. This one lies in the store or beside it.
export function ownPackage(home: string, bundle: string) {
  const state = installed(home)
  // An interrupted update only continues with the package it began with.
  if (!state || journal(home)) return
  const root = resolve(bundle, '../../..')
  const pack = packageOf(dirname(bundle) === packageStore(root) ? root : dirname(bundle), state)
  return pack?.folder === bundle ? undefined : pack?.folder
}

// The state a package for this installation replaces. Every commit carries the same version until
// a release, so only the history of the checkout tells a newer source from an older one.
export function replacement(root: string, home: string) {
  const state = installed(home)
  if (!state) throw new Error('There is no installation in ' + home + '.')
  if ([state.images, journal(home)?.after.images].some((images) => images?.CF_APP_IMAGE?.includes('@')))
    throw new Error('This installation uses a signed release. Update it with the next signed package.')
  const commit = state.source?.commit
  if (commit && git(root, 'merge-base', '--is-ancestor', commit, 'HEAD').status !== 0)
    throw new Error(
      'The installation was built from commit ' +
        commit.slice(0, 12) +
        ', which this checkout does not contain. An older or separate source cannot replace it. ' +
        'Run git pull on the branch you installed from, or merge that commit.',
    )
  // An installation without a record takes the digests of its files from its package.
  const old = state.source ? undefined : packageOf(root, state)
  return {
    installation: state.id,
    images: {
      app: image(state.images, 'app'),
      worker: image(state.images, 'worker'),
      browser: image(state.images, 'browser'),
    },
    ...(commit && { commit }),
    ...(old && { services: serviceDigests(join(old.folder, 'templates')) }),
  }
}
