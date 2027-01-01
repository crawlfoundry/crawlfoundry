import { z } from 'zod'

export const GoogleUpdate = z.strictObject({
  name: z.string(),
  from: z.iso.date(),
  to: z.iso.date().nullable(),
  approximateEnd: z.boolean(),
  source: z.url(),
})
export type GoogleUpdate = z.infer<typeof GoogleUpdate>

const history = 'https://status.search.google.com/products/rGHU1u87FJnkP6W2GwMi/history'
const decemberIncident = 'https://status.search.google.com/incidents/heo3hA3QQ3rnMjqxFW5z'
function update(
  name: string,
  from: string,
  to: string | null,
  approximateEnd: boolean,
  source = history,
): GoogleUpdate {
  return { name, from, to, approximateEnd, source }
}

// Dated web search rollouts in algorithm-updates-log.md. Discover-only updates are excluded.
export const googleUpdates: readonly GoogleUpdate[] = [
  update('December 2026 spam update', '2026-12-08', '2026-12-09', false, decemberIncident),
  update('November 2026 core update', '2026-11-10', '2026-11-24', true),
  update('September 2026 spam update', '2026-09-24', '2026-10-08', true),
  update('August 2026 spam update', '2026-08-18', '2026-08-21', true),
  update('June 2026 spam update', '2026-06-24', '2026-06-26', true),
  update('May 2026 core update', '2026-05-21', '2026-06-02', true),
  update('March 2026 core update', '2026-03-27', '2026-04-08', true),
  update('March 2026 spam update', '2026-03-24', '2026-03-25', false),
  update('December 2025 core update', '2025-12-11', '2025-12-29', true),
  update('August 2025 spam update', '2025-08-26', '2025-09-21', true),
  update('June 2025 core update', '2025-06-30', '2025-07-17', true),
  update('March 2025 core update', '2025-03-13', '2025-03-27', true),
  update('December 2024 spam update', '2024-12-19', '2024-12-26', true),
  update('December 2024 core update', '2024-12-12', '2024-12-18', true),
  update('November 2024 core update', '2024-11-11', '2024-12-05', true),
  update('August 2024 core update', '2024-08-15', '2024-09-03', true),
  update('June 2024 spam update', '2024-06-20', '2024-06-27', true),
  update('March 2024 core update', '2024-03-05', '2024-04-19', false),
  update('March 2024 spam update', '2024-03-05', '2024-03-20', true),
]

export const GoogleUpdateCoverage = z.strictObject({ from: z.iso.date(), asOf: z.iso.date() })
export const googleUpdateCoverage = {
  from: googleUpdates.at(-1)!.from,
  asOf: '2026-12-09',
}

export function updatesIn(period: { from: string; to: string }, entries = googleUpdates) {
  return entries.filter(({ from, to }) => from <= period.to && (to === null || to >= period.from))
}
