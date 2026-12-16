import { z } from 'zod'

export const rendererFiles = ['renderer.yaml', 'renderer.seccomp', 'renderer.LICENSE']
export const RendererImage = z.string().regex(/^sha256:[0-9a-f]{64}$/)

export function rendererSelection(options: Record<string, unknown>) {
  const parsed = z
    .union([
      z.strictObject({ home: z.string().optional(), image: RendererImage }),
      z.strictObject({ home: z.string().optional(), disable: z.literal(true) }),
    ])
    .safeParse(options)
  if (!parsed.success) throw new Error('Choose --image sha256:<64 lowercase hex digits> or --disable')
  return 'image' in parsed.data ? parsed.data.image : undefined
}

type Command = (args: string[]) => string

// An operator-supplied local image is separate from signed product images.
// Reject tags and incompatible socket protocols before changing a running installation.
export function checkRendererImage(image: string, docker: Command) {
  const invalid = 'Provide the local Linux amd64 renderer image ID for socket protocol 1'
  if (!RendererImage.safeParse(image).success) throw new Error(invalid)
  // Docker omits Volumes and ExposedPorts entirely on some engine versions.
  // Referencing a missing key in a Go template aborts the inspect command.
  const empty = z.strictObject({}).nullish()
  const metadata = z.object({
    Id: z.literal(image),
    Os: z.literal('linux'),
    Architecture: z.literal('amd64'),
    Config: z.object({
      Labels: z.object({ 'org.crawlfoundry.renderer': z.literal('1') }),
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
      '{{.HostConfig.ReadonlyRootfs}} {{.HostConfig.Privileged}} {{.Config.User}}'
    return (
      docker(['container', 'inspect', '--format', format, id]) ===
      image + ' healthy none private true false 1000:1000'
    )
  } catch {
    return false
  }
}

export function startRenderer(image: string, compose: Command, docker: Command) {
  try {
    checkRendererImage(image, docker)
    compose(['up', '-d', '--wait', '--wait-timeout', '120', '--no-deps', 'renderer'])
    if (rendererReady(image, compose, docker)) return true
  } catch {
    // Keep HTML audits available even when Chromium cannot start its sandbox.
  }
  compose(['stop', '--timeout', '45', 'renderer'])
  return false
}

export function removeRenderer(compose: Command) {
  compose(['stop', '--timeout', '45', 'renderer'])
  compose(['rm', '-f', 'renderer'])
}
