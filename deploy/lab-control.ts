import { randomBytes } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import {
  checkProviderFiles,
  compose,
  composeArgs,
  configure,
  rendererRuntime,
  type Installation,
} from './config.ts'
import { execute, publishedLab, release, runningImage, templates } from './docker.ts'
import { localFile } from './files.ts'
import { labImage } from './lab.ts'
import { labDefinitions, labFiles } from './optional-services.ts'

const services = ['lab', 'lab-firewall']
export const labService = (name: string) => services.includes(name)
const keyFile = (i: Installation) => join(i.home, 'secrets', 'lab.env')
const worker = ['up', '-d', '--wait', '--wait-timeout', '420', '--no-deps', 'worker']

// The base project never parses a lab overlay, even for stop and recovery.
export function labContainers(i: Installation, service: string, running = false) {
  return execute([
    'ps',
    running ? '-q' : '-aq',
    '--no-trunc',
    '--filter',
    'label=com.docker.compose.project=' + i.id,
    '--filter',
    'label=com.docker.compose.service=' + service,
  ])
}

export function removeLab(i: Installation) {
  for (const service of services) {
    const ids = labContainers(i, service)
    if (ids) execute(['rm', '-f', ...ids.split(/\s+/)])
  }
}

function exactFile(file: string, source: string) {
  return lstatSync(file, { throwIfNoEntry: false })?.isFile() && readFileSync(file, 'utf8') === source
}

function definitions(i: Installation, prepare = false) {
  for (const name of labFiles(i)) {
    const file = join(i.home, name)
    const source = readFileSync(join(templates, name), 'utf8')
    if (prepare && !existsSync(file)) localFile(file, source)
    if (!exactFile(file, source)) throw new Error('Review the lab service definitions')
  }
  const file = keyFile(i)
  if (prepare && !existsSync(file))
    localFile(file, 'CF_LAB_SECRET=' + randomBytes(32).toString('hex') + '\n')
  if (!lstatSync(file).isFile() || !/^CF_LAB_SECRET=[0-9a-f]{64}\n$/.test(readFileSync(file, 'utf8')))
    throw new Error('Review the lab service key')
}

function discard(i: Installation) {
  const file = keyFile(i)
  if (lstatSync(file, { throwIfNoEntry: false })?.isFile()) unlinkSync(file)
  for (const name of labFiles(i)) {
    const path = join(i.home, name)
    if (exactFile(path, readFileSync(join(templates, name), 'utf8'))) unlinkSync(path)
  }
}

function labCompose(i: Installation, args: string[]) {
  if (!i.lab || (i.lab.includes('@') && i.lab !== publishedLab?.reference) || i.lab === 'auto')
    throw new Error('Check the lab image against the installed version')
  definitions(i)
  return execute([...composeArgs(i), ...labDefinitions.flatMap((name) => ['-f', name]), ...args], {
    cwd: i.home,
    lab: i.lab,
    wait: 480_000,
  })
}

function warn() {
  console.warn(
    process.env.CRAWLFOUNDRY_UPDATE_LANG === 'de'
      ? 'Labormessung nicht verfügbar. Prüfe „status“ und wiederhole „start“.'
      : 'Lab measurements unavailable. Check status and repeat start.',
  )
}

function unavailable(i: Installation) {
  try {
    removeLab(i)
  } catch {
    // The failed helper can already have exited.
  }
  warn()
}

export function labHealth(id: string) {
  return (
    execute(['container', 'inspect', '--format', '{{.State.Health.Status}}', id], { optional: true }) ===
    'healthy'
  )
}

function ready(i: Installation) {
  return services.every((name) => {
    const id = labContainers(i, name, true)
    return !!i.lab && !!id && runningImage(id, i.lab) && labHealth(id)
  })
}

export function labStatus(i: Installation) {
  try {
    definitions(i)
    if (ready(i)) return { ready: true }
  } catch {
    // A missing file or stopped helper is a diagnostic, never a failed database check.
  }
  return { ready: false, reason: 'unavailable' }
}

export function labNotice(i: Installation) {
  if (i.lab && !labStatus(i).ready) warn()
}

// A worker recreation must not depend on the health of the optional browser.
export function withLabWorker(i: Installation, args: string[]) {
  if (i.lab)
    try {
      if (ready(i)) return labCompose(i, args)
    } catch {
      unavailable(i)
    }
  return compose(i, args)
}

function start(i: Installation) {
  labCompose(i, ['up', '-d', '--wait', '--wait-timeout', '90', 'lab'])
  if (!ready(i)) throw new Error('Check the lab firewall and browser')
}

export function launchLab(i: Installation, offline: boolean) {
  if (!i.lab) return
  try {
    definitions(i)
    labImage(i.lab, publishedLab, execute, offline)
    start(i)
  } catch {
    unavailable(i)
    return
  }
  try {
    labCompose(i, worker)
  } catch {
    unavailable(i)
    compose(i, worker)
  }
}

function save(i: Installation) {
  const { home, ...config } = i
  configure(home, config)
}

export function setLab(i: Installation, selection?: string) {
  if (i.version !== release.version) throw new Error('Use the matching installer to configure the lab')
  checkProviderFiles(i)
  const running = Boolean(compose(i, ['ps', '-q', '--status', 'running', 'worker']))
  const runtime = rendererRuntime(i)
  if (!selection) {
    if (
      !i.lab &&
      !existsSync(keyFile(i)) &&
      !labDefinitions.some((name) => existsSync(join(i.home, name)))
    )
      return
    removeLab(i)
    const next = { ...i, lab: undefined }
    if (running && (i.lab || existsSync(keyFile(i)))) compose({ ...runtime, lab: undefined }, worker)
    if (i.lab) save(next)
    discard(next)
    console.log('Lab measurements disabled.')
    return
  }
  if (!running) throw new Error('Start the installation before enabling the lab')
  const lab = labImage(selection, publishedLab, execute)
  const next = { ...i, lab }
  checkProviderFiles(next)
  try {
    definitions(next, true)
    labCompose(next, ['config', '--quiet'])
    if (i.lab !== lab) removeLab(i)
    save(next)
    start({ ...runtime, lab })
    labCompose({ ...runtime, lab }, worker)
  } catch (error) {
    save(i)
    try {
      removeLab(i)
    } finally {
      compose(runtime, worker)
      if (i.lab) launchLab(runtime, true)
      else discard(i)
    }
    throw error
  }
  console.log('Lab measurements enabled.')
}
