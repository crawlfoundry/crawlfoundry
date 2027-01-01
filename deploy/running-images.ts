import { compose, type Installation } from './config.ts'
import { localTag, runningImage } from './docker.ts'
import { providerServices } from './providers.ts'
import { labContainers, labHealth, labService } from './lab-control.ts'

export function optionalService(i: Installation, name: string) {
  if (name === 'market') return !i.cloud && !i.providers?.connect
  return labService(name) || ['suggestions', 'github', 'renderer'].includes(name)
}

export function runningImages(i: Installation) {
  const images = i.images
  const expected: Record<string, string | undefined> = {
    app: images.CF_APP_IMAGE,
    worker: images.CF_WORKER_IMAGE,
    mail: images.CF_WORKER_IMAGE,
    postgres: images.CF_POSTGRES_IMAGE,
    browser: images.CF_BROWSER_IMAGE,
    valkey: images.CF_VALKEY_IMAGE,
  }
  if (i.mode === 'caddy') expected.proxy = images.CF_CADDY_IMAGE
  if (i.preview) {
    expected['preview-site'] = images.CF_BROWSER_IMAGE
    expected['preview-dns'] = images.CF_BROWSER_IMAGE
  }
  if (i.lab) {
    expected.lab = i.lab
    expected['lab-firewall'] = i.lab
  }
  if (i.renderer) expected.renderer = i.renderer
  if (i.github) expected.github = images.CF_APP_IMAGE
  if (i.tracking?.state === 'preparing') return
  if (i.tracking?.state === 'enabled') expected.umami = localTag('umami')
  for (const name of providerServices(i.providers)) expected[name] = images.CF_WORKER_IMAGE
  const missing: string[] = []
  for (const [name, ref] of Object.entries(expected)) {
    if (!ref) return
    const id = labService(name)
      ? labContainers(i, name, true)
      : compose(i, ['ps', '-q', '--status', 'running', name])
    if (!id) missing.push(name)
    else if (!runningImage(id, ref)) return
    else if (labService(name) && !labHealth(id)) missing.push(name)
  }
  const required = missing.filter((name) => !optionalService(i, name))
  return { missing, required, stopped: missing.length === Object.keys(expected).length }
}
