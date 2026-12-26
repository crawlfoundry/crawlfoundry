import type { ScheduleId, ScheduleRhythm, ScheduleScope } from '@crawlfoundry/contracts/automation'
import type { SchedulePreview } from '@crawlfoundry/contracts/schedules'
import { automation, type Scope, type Tx } from '@crawlfoundry/database'
import { dayIn, monthWindowMs, occurrencesInRange } from './automation-schedule.ts'
import { purchaseKey } from './keyword-quote.ts'

const dayMs = 86_400_000
const daysOf = (rhythm: ScheduleRhythm, now: number) =>
  occurrencesInRange(rhythm, now, now + 62 * dayMs, 62).map((at) => dayIn(rhythm.timezone, at))

// Other running schedules that measure the same keywords on the same days. Nothing forbids it,
// but every run is paid for, so the preview names them.
export async function sameDayPlans(
  tx: Tx,
  scope: Scope,
  { config, rhythm }: { config: ScheduleScope; rhythm: ScheduleRhythm },
  except: ScheduleId | undefined,
) {
  const found: NonNullable<SchedulePreview['alsoMeasured']> = []
  if (config.kind !== 'tracking') return found
  const now = Date.now()
  const { startMs, endMs } = monthWindowMs(now, rhythm.timezone)
  const days = new Set(daysOf(rhythm, now))
  const measured = async (chosen: typeof config) => {
    const keywords = await automation.loadTrackingKeywordsForSchedule(tx, scope.site, chosen)
    return [...new Set(keywords.map((keyword) => purchaseKey(scope.site, 'tracking', keyword)))]
  }
  let own: Set<string> | undefined
  for (const other of await automation.listSchedules(tx, scope, startMs, endMs)) {
    if (other.id === except || other.state !== 'active' || other.scope.kind !== 'tracking') continue
    if (!daysOf(other.rhythm, now).some((day) => days.has(day))) continue
    const keys = (own ??= new Set(await measured(config)))
    const items = (await measured(other.scope)).filter((key) => keys.has(key)).length
    if (items) found.push({ name: other.name, items })
  }
  return found
}
