import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// Both downloads use the signed indexes from the same publication.
export function renderPreview(script: string, version: string, image: string, app: string) {
  const previous = /local version='([0-9.]+)' updates=no/.exec(script)?.[1]
  const pinned = /local image='([^']+)'/.exec(script)?.[1]
  if (
    !previous ||
    !pinned ||
    !/^\d+\.\d+\.\d+$/.test(version) ||
    !/^ghcr\.io\/crawlfoundry\/crawlfoundry@sha256:[a-f0-9]{64}$/.test(image) ||
    !/^ghcr\.io\/crawlfoundry\/app@sha256:[a-f0-9]{64}$/.test(app) ||
    version.localeCompare(previous, 'en', { numeric: true }) <= 0 ||
    image === pinned
  )
    throw new Error('Invalid installer release')
  return {
    linux: script
      .replace("version='" + previous + "'", "version='" + version + "'")
      .replace('updates=no', 'updates=yes')
      .replace(pinned, image),
    windows: windows(version, image, app, true),
  }
}

function windows(version: string, image: string, app: string, updates: boolean) {
  return `[assembly: System.Reflection.AssemblyVersion("${version}.1")]
static class Preview {
    internal const string Version = "${version}";
    internal const string Image = "${image}";
    internal const string App = "${app}";
    internal static readonly bool Updates = ${updates};
}
`
}

function packageVersion() {
  const manifest: unknown = JSON.parse(readFileSync('package.json', 'utf8'))
  if (manifest && typeof manifest === 'object' && 'version' in manifest) return manifest.version
  return undefined
}

if (import.meta.main) {
  const script = readFileSync(join(import.meta.dirname, 'linux.sh'), 'utf8').replaceAll('\r\n', '\n')
  const root = join(import.meta.dirname, '../../.agent-work/staging/quickstart')
  const { CF_INSTALLER, CF_APP, CF_VERSION } = process.env
  mkdirSync(root, { recursive: true })
  if ([CF_INSTALLER, CF_APP, CF_VERSION].every((value) => value === undefined)) {
    // The local preview predates image updates.
    const version = /local version='([0-9.]+)' updates=no/.exec(script)?.[1]
    const image = /local image='([^']+)'/.exec(script)?.[1]
    if (!version || !image) throw new Error('Missing local preview')
    writeFileSync(join(root, 'Preview.cs'), windows(version, image, '', false))
  } else {
    if (!CF_VERSION || CF_VERSION !== packageVersion()) throw new Error('Unexpected installer version')
    const preview = renderPreview(script, CF_VERSION, CF_INSTALLER ?? '', CF_APP ?? '')
    writeFileSync(join(root, 'linux.sh'), preview.linux)
    writeFileSync(join(root, 'Preview.cs'), preview.windows)
  }
}
