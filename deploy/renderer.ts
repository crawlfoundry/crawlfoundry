import { statfsSync } from 'node:fs'
import { availableParallelism, freemem, loadavg } from 'node:os'
import type { Installation } from './config.ts'
import { ImageRef } from './manifest.ts'
import { z } from 'zod'

export const rendererFiles = ['renderer.yaml', 'renderer.seccomp', 'renderer.LICENSE']
export const RendererImage = z.string().regex(/^sha256:[0-9a-f]{64}$/)

export function rendererSelection(options: Record<string, unknown>) {
  const parsed = z
    .union([
      z.strictObject({ home: z.string().optional(), image: RendererImage }),
      z.strictObject({ home: z.string().optional(), enable: z.literal(true) }),
      z.strictObject({ home: z.string().optional(), disable: z.literal(true) }),
    ])
    .safeParse(options)
  if (!parsed.success)
    throw new Error('Choose --enable, --image sha256:<64 lowercase hex digits> or --disable')
  if ('enable' in parsed.data) return 'auto'
  return 'image' in parsed.data ? parsed.data.image : undefined
}

type Command = (args: string[]) => string

type Choice = Pick<Installation, 'renderer' | 'rendererState' | 'rendererLocal'>

// A local ID without an automatic selection was explicitly supplied by the operator.
export function automaticRenderer({ renderer, rendererState, rendererLocal }: Choice) {
  return !rendererLocal && rendererState !== 'off' && (!renderer || rendererState === 'auto')
}

// An update starts the base services first. Never carry an automatic ID to another release.
export function rendererUpgrade<T extends Choice>(
  before: T,
  bundled = false,
): Omit<T, keyof Choice> & Choice {
  const next: Omit<T, keyof Choice> & Choice = { ...before }
  if (automaticRenderer(before) || (bundled && before.rendererState !== 'off')) {
    delete next.rendererLocal
    delete next.renderer
    delete next.rendererState
  } else if (before.renderer) {
    next.rendererLocal = before.renderer
    delete next.renderer
  }
  return next
}

// Measure spare capacity with the base services already running.
export function rendererCapacity(platform: string, processors: number, load: number, freeBytes: number) {
  if (platform !== 'linux/amd64') return 'platform'
  if (!(processors - load >= 2)) return 'cpu'
  if (!(freeBytes >= 1024 ** 3)) return 'memory'
  return undefined
}

function rendererSpace(home: string) {
  const { bavail, bsize } = statfsSync(home)
  return bavail * bsize >= 4 * 1024 ** 3
}

export function defaultRenderer(
  reference: string | undefined,
  offline: boolean,
  docker: Command,
  source?: string,
  home = '.',
): Choice {
  const missing = { rendererState: 'missing' } as const
  if (!ImageRef.safeParse(reference).success || !reference) return missing
  try {
    const platform = docker(['version', '--format', '{{.Server.Os}}/{{.Server.Arch}}'])
    const limits = docker(['info', '--format', '{{.NCPU}} {{.MemTotal}}']).split(' ')
    const reason = rendererCapacity(
      platform,
      Math.min(availableParallelism(), Number(limits[0])),
      loadavg()[0] ?? Infinity,
      Math.min(freemem(), Number(limits[1])),
    )
    if (reason) return { rendererState: reason }
    const inspect = () => docker(['image', 'inspect', '--format', '{{.Id}}', reference])
    let image: string
    try {
      image = inspect()
    } catch {
      if (offline) return missing
      console.warn('JavaScript rendering needs an extra download of about 500 MB.')
      if (!rendererSpace(home)) return { rendererState: 'disk' }
      docker(['pull', '--platform', 'linux/amd64', reference])
      image = inspect()
    }
    checkRendererImage(image, docker, source)
    return { renderer: image, rendererState: 'auto' }
  } catch {
    return missing
  }
}

export function rendererDescription({ renderer, rendererState }: Choice) {
  if (renderer) return 'ready'
  switch (rendererState) {
    case 'off':
      return 'switched off'
    case 'platform':
      return 'unavailable on this host. Requires Linux x64'
    case 'cpu':
      return 'unavailable on this host. Requires two free CPU cores'
    case 'memory':
      return 'unavailable on this host. Requires 1 GiB of free memory'
    case 'disk':
      return 'unavailable on this host. Requires 4 GiB of free disk space'
    case 'sandbox':
      return 'switched off after three failed starts. Check the browser sandbox'
    case 'auto':
    case 'missing':
    case undefined:
      return 'not yet available'
  }
}

// Reject tags and incompatible socket protocols before changing a running installation.
export function checkRendererImage(image: string, docker: Command, source?: string) {
  checkBrowserImage('renderer', image, docker, source)
}

export function checkBrowserImage(
  service: 'renderer' | 'lab',
  image: string,
  docker: Command,
  source?: string,
) {
  const invalid = 'Provide the local Linux amd64 ' + service + ' image ID for socket protocol 1'
  if (!RendererImage.safeParse(image).success) throw new Error(invalid)
  // Docker omits Volumes and ExposedPorts entirely on some engine versions.
  // Referencing a missing key in a Go template aborts the inspect command.
  const empty = z.strictObject({}).nullish()
  const metadata = z.object({
    Id: z.literal(image),
    Os: z.literal('linux'),
    Architecture: z.literal('amd64'),
    Config: z.object({
      Labels: z.object({
        ['org.crawlfoundry.' + service]: z.literal('1'),
        ...(source && { 'org.crawlfoundry.source': z.literal(source) }),
      }),
      Volumes: empty,
      ExposedPorts: empty,
    }),
  })
  const raw = docker(['image', 'inspect', '--format', '{{json .}}', image])
  if (!metadata.safeParse(JSON.parse(raw)).success) throw new Error(invalid)
}

export function rendererReady(image: string, compose: Command, docker: Command) {
  try {
    const id = compose(['ps', '-q', '--status', 'running', 'renderer'])
    if (!/^[a-f0-9]{12,64}$/.test(id)) return false
    const format =
      '{{.Image}} {{.State.Health.Status}} {{.HostConfig.NetworkMode}} {{.HostConfig.IpcMode}} ' +
      '{{.HostConfig.ReadonlyRootfs}} {{.HostConfig.Privileged}} {{.Config.User}} ' +
      '{{.HostConfig.RestartPolicy.Name}}'
    return (
      docker(['container', 'inspect', '--format', format, id]) ===
      image + ' healthy none private true false 1000:1000 unless-stopped'
    )
  } catch {
    return false
  }
}

// A fresh container starts at zero. Docker counts restarts even between two inspections.
function watchRenderer(image: string, compose: Command, docker: Command, budget: number) {
  const id = compose(['ps', '-a', '-q', 'renderer'])
  if (!/^[a-f0-9]{12,64}$/.test(id)) return 1
  const format =
    '{{.State.Status}} {{.RestartCount}} {{if .State.Health}}{{.State.Health.Status}}{{end}}'
  const until = performance.now() + 120_000
  const pause = new Int32Array(new SharedArrayBuffer(4))
  let failures = 0
  do {
    const [state, count, health] = docker(['container', 'inspect', '--format', format, id]).split(' ')
    const restarts = Number(count)
    if (!Number.isSafeInteger(restarts) || restarts < failures) return budget
    failures = restarts
    if (failures >= budget) return budget
    if (state === 'running' && health === 'healthy')
      return rendererReady(image, compose, docker) ? 0 : budget
    if (state !== 'restarting' && (state !== 'running' || health !== 'starting')) break
    Atomics.wait(pause, 0, 0, 1000)
  } while (performance.now() < until)
  return failures + 1
}

export function startRenderer(image: string, compose: Command, docker: Command, attempts = 1) {
  while (attempts > 0) {
    try {
      checkRendererImage(image, docker)
      compose(['up', '-d', '--force-recreate', '--no-deps', 'renderer'])
      const failures = watchRenderer(image, compose, docker, attempts)
      if (!failures) return true
      attempts -= failures
    } catch {
      attempts--
    }
    compose(['stop', '--timeout', '45', 'renderer'])
  }
  return false
}

export function launchRenderer(image: string, compose: Command, docker: Command) {
  return startRenderer(image, compose, docker, 3)
}

export function removeRenderer(compose: Command) {
  compose(['stop', '--timeout', '45', 'renderer'])
  compose(['rm', '-f', 'renderer'])
}
