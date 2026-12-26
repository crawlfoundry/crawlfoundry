import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { Day, namedPeriod } from '@crawlfoundry/contracts/agent/common'
import { calendarDay } from '@crawlfoundry/contracts/monitoring'
import { linkModules } from '@crawlfoundry/contracts/domain-profile'
import type { SourceFeature } from '@crawlfoundry/contracts/sources'
import {
  agentContext,
  domainProfile,
  measuredReports,
  visibilitySummary,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { moduleQuery } from './modules.ts'

// The last day with data. A period of a program that is only named ends there, so that days
// nobody measured yet never look like a loss (docs/adr/0020-agent-access.md).
const Found = Day.nullable()

// These count in UTC, so a day ahead of today in UTC never counts.
const past = (day: string | null | undefined) => {
  const today = calendarDay(Date.now())
  return day && day > today ? today : (day ?? null)
}

type Measured = agentContext.MeasuredKind
export function lastMeasured(db: Database, actor: Principal, id: WorkspaceId, kind: Measured) {
  return moduleQuery('keywords', db, actor, id, Found, async (tx, s) => {
    const at = await agentContext.lastMeasured(tx, s, kind)
    return past(at === null ? null : calendarDay(at))
  })
}
// AI answers count in the time zone of the organization, in the app as well.
export function lastAnswered(db: Database, actor: Principal, id: WorkspaceId) {
  return moduleQuery('visibility', db, actor, id, Day, visibilitySummary.lastDay)
}
// The day it is there.
export function answerDay(db: Database, actor: Principal, id: WorkspaceId) {
  return moduleQuery('visibility', db, actor, id, Day, visibilitySummary.today)
}
// The month up to the last day with places, the usual period of the rankings.
export async function rankedMonth(tx: Tx, s: Scope) {
  const at = await agentContext.lastMeasured(tx, s, 'positions')
  return namedPeriod('1m', calendarDay(at ?? Date.now()))
}
// Bought data about one domain, from every website of the customer. Without a domain about the
// website and every domain it fetched.
export function lastSaved(
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  domain: string | null,
  group: 'keywords' | 'backlinks' = 'keywords',
) {
  return moduleQuery(group, db, actor, id, Found, async (tx, s) => {
    const lists = await domainProfile.observations(tx, s, domain)
    const about = (module: string) => group === 'keywords' || linkModules.some((name) => name === module)
    return past(lists.find(({ erased, module }) => !erased && about(module))?.observed_day)
  })
}
// Search Console or visitors. The last day the source delivered.
export function lastDelivered(db: Database, actor: Principal, id: WorkspaceId, feature: SourceFeature) {
  return moduleQuery(feature, db, actor, id, Found, async (tx, s) => {
    const found = await measuredReports.report(tx, s, feature)
    return past(found?.source.through)
  })
}
