import { z } from 'zod'
import { LabProfile, LabResult } from './audit-performance.ts'
import { CrawlPath, PublicHttpsOrigin } from './fetch.ts'

// Only public website targets and bounded metrics cross the lab boundary.
// No task, tenant, database or auth identifiers are sent to the lab service.
export const labPort = 8090
export const labTimeoutBounds = { min: 10_000, max: 120_000, standard: 30_000 } as const
export const labRunPerPage = 35_000
export const labQueueWaitMs = 30_000
export const labBusyMs = 120_000
export const labInputBytes = 16 * 1024
export const labOutputBytes = 256 * 1024
export const labSecretPattern = /^[!-~]{32,4096}$/

export const LabMeasureInput = z.strictObject({
  origin: PublicHttpsOrigin,
  path: CrawlPath,
  timeout: z.int().min(labTimeoutBounds.min).max(labTimeoutBounds.max).optional(),
  contact: z.email().max(254).optional(),
  // Absent means the mobile profile (mobile-slow4g-v1).
  profile: LabProfile.optional(),
})
export type LabMeasureInput = z.infer<typeof LabMeasureInput>

export const LabMeasureOutput = z.strictObject({
  browser: z.string().min(1).max(80).nullable(),
  result: LabResult,
})
export type LabMeasureOutput = z.infer<typeof LabMeasureOutput>

const Total = z.number().int().nonnegative()
// GET /metrics of one lab instance. Each instance runs strictly one measurement
// at a time (slots: 1) so parallel pages never distort Web Vitals.
export const LabMetrics = z.strictObject({
  slots: z.literal(1),
  active: z.number().int().min(0).max(1),
  queued: Total,
  measured: Total,
  failed: Total,
  rejected: Total,
  perMinute: z.number().nonnegative(),
  restarts: Total,
  browserPages: Total,
  memoryBytes: Total.nullable(),
  memoryLimitBytes: Total.nullable(),
})
export type LabMetrics = z.infer<typeof LabMetrics>

export type LabClient = {
  readonly urls: readonly string[]
  ready(signal: AbortSignal): Promise<boolean>
  measure(input: LabMeasureInput, signal: AbortSignal): Promise<LabMeasureOutput>
}

// CF_LAB_URLS lists the base HTTP(S) URLs of configured lab instances, separated
// by commas. Empty means zero instances (lab disabled).
export function labUrls(value: string | undefined): string[] {
  const list = (value ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
  const normalized: string[] = []
  for (const raw of list) {
    const url = URL.parse(raw)
    if (
      !url ||
      (url.protocol !== 'http:' && url.protocol !== 'https:') ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== '/'
    )
      throw new Error('CF_LAB_URLS accepts only http(s) service base URLs.')
    normalized.push(url.origin)
  }
  return [...new Set(normalized)]
}
