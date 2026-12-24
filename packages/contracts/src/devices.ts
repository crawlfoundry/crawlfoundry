import { z } from 'zod'
import { ownedPageLimit } from './fetch.ts'

// Rule set 13. Mobile and desktop per crawl. Every page is fetched once with a mobile
// user agent, as Google indexes it. The desktop version is fetched only where it can
// differ: three samples per template (render-sampling.ts), every page of a template
// whose samples differ, a control sample, pages that answer Vary: User-Agent while
// their template is open and pages whose mobile request leaves for another host.
export const Device = z.enum(['mobile', 'desktop'])
export type Device = z.infer<typeof Device>
// What made a template differ, or why it was checked as a whole.
export const DeviceReason = z.enum([
  'status',
  'title',
  'robots',
  'canonical',
  'heading',
  'content',
  'links',
  'structured',
  'viewport',
  'vary',
  'separate',
  'control',
  'failed',
])
export type DeviceReason = z.infer<typeof DeviceReason>
export const deviceGroupLimit = 40
export const pageCount = z.int().min(0).max(ownedPageLimit)
const pageDelta = z.int().min(-ownedPageLimit).max(ownedPageLimit)
// One template. 'desktop': its pages are fetched as desktop too, 'same': its samples
// matched, 'failed': its samples gave no desktop page, 'open': no decision in time.
export const DeviceGroup = z.strictObject({
  pattern: z
    .string()
    .min(1)
    .max(160)
    .regex(/^\/[^\s?#\\]*$/),
  pages: pageCount,
  checked: pageCount,
  differing: pageCount,
  decision: z.enum(['desktop', 'same', 'failed', 'open']),
  reasons: z.array(DeviceReason).max(DeviceReason.options.length),
})
export type DeviceGroup = z.infer<typeof DeviceGroup>
// The run summary in data.audit.device. `requests`: desktop requests beyond the crawl,
// `differing`: checked pages whose versions differ, `vary`: pages that answered
// Vary: User-Agent, `separate`: pages whose mobile request left for another host.
export const DeviceSummary = z
  .strictObject({
    state: z.enum(['complete', 'partial']),
    stop: z.enum(['time', 'denied']).optional(),
    pages: pageCount,
    checked: pageCount,
    differing: pageCount,
    failed: pageCount,
    requests: pageCount,
    groups: pageCount,
    control: pageCount,
    controlHits: pageCount,
    vary: pageCount,
    separate: pageCount,
    ms: z.int().min(0).max(86_400_000),
    list: z.array(DeviceGroup).max(deviceGroupLimit),
    // How the run's page counts change in the desktop view against the stored mobile
    // counts: pages with an error finding, with any finding, with noindex and with an
    // HTTP error. Absent when no page differs. The overview adds it to the mobile stats.
    desktop: z
      .strictObject({
        errors: pageDelta,
        affected: pageDelta,
        noindex: pageDelta,
        broken: pageDelta,
      })
      .optional(),
  })
  .refine(
    (s) =>
      s.checked + s.failed <= s.pages &&
      s.differing <= s.checked &&
      s.controlHits <= s.control &&
      (s.state === 'partial') === (s.stop !== undefined),
  )
export type DeviceSummary = z.infer<typeof DeviceSummary>
