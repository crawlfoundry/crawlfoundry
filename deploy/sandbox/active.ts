import { realpathSync } from 'node:fs'
import { z } from 'zod'
import type { Installation } from '../config.ts'
import { execute, runningImage } from '../docker.ts'

const key = (name: string) => '{{json (index .Config.Labels "' + name + '")}}'
const project = 'com.docker.compose.project'
// Request only identity, health and known mount destinations. In particular,
// never copy a container's environment or full inspect output into diagnostics.
const format = [
  '{{json .Id}}',
  key(project),
  key(project + '.working_dir'),
  key('com.docker.compose.service'),
  key('io.crawlfoundry.repository'),
  '{{json .State.Running}}',
  '{{with (index .State "Health")}}{{json .Status}}{{else}}null{{end}}',
  '"{{range .Mounts}}{{if or (eq .Destination "/run/cf-github") (eq .Destination "/run/cf-repository")}}{{if eq .Type "volume"}}{{.Name}}{{else}}+{{end}}{{end}}{{end}}"',
].join(',')
const service = z.enum(['app', 'github', 'agent'])
type Service = z.infer<typeof service>
const row = z.tuple([
  z.string().regex(/^[0-9a-f]{64}$/),
  z.string(),
  z.string(),
  z.string(),
  z.string().nullable(),
  z.boolean(),
  z.string().nullable(),
  z.string(),
])
type Binding = { id: string; running: boolean; healthy: boolean }

// A profile can outlive /run or the command that created it. Only a container
// from this exact Compose project, directory and epoch may be stopped by ID.
export function repositoryContainers(i: Installation) {
  const found = new Map<Service, Binding>()
  const listed = execute([
    'container',
    'ls',
    '-aq',
    '--no-trunc',
    '--filter',
    'label=' + project + '=' + i.id,
  ])
  if (!listed) return found
  const ids = listed.split(/\r?\n/)
  if (ids.length > 128 || ids.some((id) => !/^[0-9a-f]{64}$/.test(id)))
    throw new Error('Review the repository project containers')
  const rows = execute(['container', 'inspect', '--format', '[' + format + ']', ...ids]).split(/\r?\n/)
  const pending = new Set(ids)
  for (const line of rows) {
    const [id, name, dir, role, owner, running, health, mounted] = row.parse(JSON.parse(line))
    if (name !== i.id || !pending.delete(id)) throw new Error('Unexpected Compose project')
    if (!owner && role !== 'github' && !mounted) continue
    // The regular GitHub service and its app share the volume of exactly this Compose
    // project. This profile binds host folders. Everything else still needs a review.
    if (!owner && ['app', 'github'].includes(role) && mounted === i.id + '_github-socket') continue
    const type = service.parse(role)
    if (!mounted || owner !== i.epoch || dir !== realpathSync(i.home) || found.has(type))
      throw new Error('Review the repository service binding before continuing')
    found.set(type, { id, running, healthy: health === 'healthy' })
  }
  if (pending.size) throw new Error('Incomplete repository service check')
  return found
}

export function requirePlainApp(i: Installation) {
  if (repositoryContainers(i).size)
    throw new Error('Run repository-stop before changing this installation')
}

export function requireReady(i: Installation, services: Service[]) {
  const containers = repositoryContainers(i)
  for (const service of services) {
    const current = containers.get(service)
    const image = service === 'agent' ? i.images.CF_WORKER_IMAGE : i.images.CF_APP_IMAGE
    if (!current?.running || !current.healthy || !runningImage(current.id, image))
      throw new Error('Check the repository service and image for ' + service)
  }
}
