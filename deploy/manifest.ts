import { z } from 'zod'
import { ReleaseVersion } from '@crawlfoundry/contracts/update-notice'

export const ImageRef = z
  .string()
  .regex(/^[a-z0-9][a-z0-9._-]*(?::\d{1,5})?(?:\/[a-z0-9][a-z0-9._-]*)+@sha256:[a-f0-9]{64}$/)
const hash = z.string().regex(/^[0-9a-f]{64}$/)
const digest = z.string().regex(/^sha256:[0-9a-f]{64}$/)
const upstream = z.strictObject({
  image: z.string().regex(/^[a-z0-9./_-]+:[A-Za-z0-9._-]+$/),
  id: digest,
  manifest: digest,
  // Platform manifest for the published images. Local source builds run on amd64 only.
  arm64: digest.optional(),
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
// Written into the installer image by tools/release-images.mjs.
export const ComputerPackage = z
  .string()
  .max(200)
  .startsWith('oci://')
  .refine(
    (address) => address.includes('/computer-package@') && ImageRef.safeParse(address.slice(6)).success,
  )
export const Published = z
  .strictObject({
    // Runs on the user's computer. Earlier installers have neither artifact.
    computer: z.strictObject({ image: ImageRef, package: ImageRef, source: hash }).optional(),
    // Optional amd64-only image, outside the mandatory multi-platform batch.
    renderer: ImageRef.optional(),
    rendererSource: hash.optional(),
    lab: ImageRef.optional(),
    labSource: hash.optional(),
    platforms: z.array(z.enum(['linux/amd64', 'linux/arm64'])).min(1),
    images: z.strictObject({
      app: ImageRef,
      worker: ImageRef,
      browser: ImageRef,
      postgres: ImageRef,
      valkey: ImageRef,
      caddy: ImageRef,
    }),
  })
  .refine(({ computer, images }) => {
    if (!computer) return true
    const prefix = images.app.slice(0, images.app.lastIndexOf('/') + 1)
    return (
      computer.image.startsWith(prefix + 'computer@') &&
      computer.package.startsWith(prefix + 'computer-package@') &&
      ComputerPackage.safeParse('oci://' + computer.package).success
    )
  })
export function installerManifest(platform: string, release: z.infer<typeof Published>) {
  const { platforms, images, renderer, rendererSource, lab, labSource } = release
  return Published.parse({
    platforms,
    images,
    ...(release.computer && { computer: release.computer }),
    ...(platform === 'linux/amd64' && renderer && { renderer, rendererSource }),
    ...(platform === 'linux/amd64' && lab && { lab, labSource }),
  })
}

export const Release = z.strictObject({
  version: ReleaseVersion,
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
      version: ReleaseVersion,
      schema: z.int().positive(),
      fixture: z.boolean(),
      webCompatible: z.boolean(),
      // The signed installer binds this exact image set to its migration prefix.
      publication: z
        .strictObject({
          installer: ImageRef,
          images: Published.shape.images,
          renderer: ImageRef.optional(),
          lab: ImageRef.optional(),
          labFiles: z
            .record(
              z.string().regex(/^(?:lab(?:-firewall)?\.yaml|renderer\.(?:seccomp|LICENSE))$/),
              hash,
            )
            .optional(),
        })
        .optional(),
    }),
  ),
  images: z.strictObject({ app: hash, worker: hash, browser: hash }),
})

// Packages name the tested predecessor. A matching version alone is insufficient.
export function upgradeFrom(release: z.infer<typeof Release>, previous: string) {
  if (release.version.localeCompare(previous, 'en', { numeric: true }) <= 0) return
  return release.predecessors.find(
    (p) => p.version === previous && !p.fixture && p.webCompatible && p.schema <= release.schema,
  )
}
