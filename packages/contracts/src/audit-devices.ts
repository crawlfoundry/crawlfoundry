import { z } from 'zod'
import { UrlId } from './access.ts'
import { ownedPageLimit } from './fetch.ts'
import { DeviceSummary, pageCount } from './devices.ts'
import { DeviceFacts, Rule } from './evidence.ts'

// The Site Audit's desktop view of one run (rule set 13, data.audit_devices). Apart
// from devices.ts, which the audit summary imports, so evidence.ts stays acyclic.
// Rules the desktop version raises (gained) or clears (lost) across the run.
export const DeviceRuleDelta = z.strictObject({
  rule: Rule,
  gained: pageCount,
  lost: pageCount,
})
// The device view of one run: the summary, the per-rule delta of the desktop view
// and the desktop facts of every page that has them, at most one per checked page.
export const AuditDevices = z.strictObject({
  summary: DeviceSummary.nullable(),
  rules: z.array(DeviceRuleDelta).max(Rule.options.length),
  pages: z
    .array(z.strictObject({ urlId: UrlId, path: z.string().min(1).max(2048), device: DeviceFacts }))
    .max(ownedPageLimit),
})
export type AuditDevices = z.infer<typeof AuditDevices>
