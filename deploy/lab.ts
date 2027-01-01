import { availableParallelism, cpus, freemem, loadavg } from 'node:os'
import { ImageRef } from './manifest.ts'
import { checkBrowserImage } from './renderer.ts'

type Command = (args: string[]) => string
type PublishedLab = { reference: string; source: string }

export function labCapacity(platform: string, processors: number, load: number, freeBytes: number) {
  if (platform !== 'linux/amd64') return 'platform'
  if (!(processors - load >= 1)) return 'cpu'
  if (!(freeBytes >= 1536 * 1024 ** 2)) return 'memory'
  return undefined
}

export function checkLabImage(image: string, docker: Command, source?: string) {
  checkBrowserImage('lab', image, docker, source)
}

type Times = ReturnType<typeof cpus>[number]['times']
export function sampledLoad(before: Times[], after: Times[]) {
  if (!before.length || before.length !== after.length) return Infinity
  let idle = 0,
    total = 0
  for (const [index, now] of after.entries()) {
    const previous = before[index]!
    idle += now.idle - previous.idle
    for (const key of ['user', 'nice', 'sys', 'idle', 'irq'] as const) total += now[key] - previous[key]
  }
  return total > 0 && idle >= 0 && idle <= total ? after.length * (1 - idle / total) : Infinity
}

function cpuLoad() {
  if (process.platform !== 'win32') return loadavg()[0] ?? Infinity
  // Windows always reports zero for loadavg.
  const sample = () => cpus().map((cpu) => cpu.times)
  const first = sample()
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500)
  return sampledLoad(first, sample())
}

// Check the host before pulling an optional image or changing the running worker.
export function labImage(
  selection: string,
  published: PublishedLab | undefined,
  docker: Command,
  offline = false,
) {
  const platform = docker(['version', '--format', '{{.Server.Os}}/{{.Server.Arch}}'])
  const [cores, memory] = docker(['info', '--format', '{{.NCPU}} {{.MemTotal}}']).split(' ')
  const reason = labCapacity(
    platform,
    Math.min(availableParallelism(), Number(cores)),
    cpuLoad(),
    Math.min(freemem(), Number(memory)),
  )
  if (reason === 'platform') throw new Error('Lab measurements require Linux amd64')
  if (reason === 'cpu') throw new Error('Lab measurements require one free CPU core')
  if (reason === 'memory') throw new Error('Lab measurements require 1.5 GiB of free memory')
  if (selection !== 'auto' && !selection.includes('@')) {
    checkLabImage(selection, docker)
    return selection
  }
  if (
    !published ||
    (selection !== 'auto' && selection !== published.reference) ||
    !ImageRef.safeParse(published.reference).success
  )
    throw new Error('This installer has no lab image. Provide a reviewed local image with --image')
  const { reference, source } = published
  const inspect = () => docker(['image', 'inspect', '--format', '{{.Id}}', reference])
  let image: string
  try {
    image = inspect()
  } catch {
    if (offline) throw new Error('Load the lab image before using the lab offline')
    docker(['pull', '--platform', 'linux/amd64', reference])
    image = inspect()
  }
  checkLabImage(image, docker, source)
  return reference
}
