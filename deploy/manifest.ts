import { z } from 'zod'
const hash = z.string().regex(/^[0-9a-f]{64}$/)
const digest = z.string().regex(/^sha256:[0-9a-f]{64}$/)
const upstream = z.strictObject({
  image: z.string().regex(/^[a-z0-9./_-]+:[A-Za-z0-9._-]+$/),
  id: digest,
  manifest: digest,
})
export const Upstream = z.record(z.string(), upstream)

// Classic Docker exposes the config ID. Containerd can expose the pinned platform manifest.
export function pinnedImage(pin: z.infer<typeof upstream>, id: string | undefined) {
  return id === pin.id || id === pin.manifest
}

export function pinnedReference(
  pin: z.infer<typeof upstream> | undefined,
  ref: string,
  id: string | undefined,
) {
  return !!pin && ref.endsWith('@' + pin.manifest) && pinnedImage(pin, id)
}
export const Release = z.strictObject({
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  platform: z.literal('linux/amd64'),
  postgres: z.literal(18),
  queueSchema: z.literal(49),
  schema: z.int().positive(),
  migrations: z.array(z.strictObject({ name: z.string().regex(/^[a-z0-9_]+\.sql$/), digest: hash })),
  keyVersion: z.literal(1),
  web: hash,
  minimumFreeMiB: z.int().min(2048),
  predecessors: z.array(
    z.strictObject({
      version: z.string().regex(/^\d+\.\d+\.\d+$/),
      schema: z.int().positive(),
      fixture: z.boolean(),
      webCompatible: z.boolean(),
    }),
  ),
  images: z.strictObject({ app: hash, worker: hash, browser: hash }),
})
