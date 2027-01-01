import {
  comparisonFamily,
  comparisonOwnFamily,
  comparisonPageFamily,
} from './agent/content-comparison.ts'
import { answerLabFamily } from './agent/answer-lab.ts'
import { studyFailureFamily } from './competitor-study.ts'
import { agentStartFamily } from './agent-start-reasons.ts'
export { AgentStartReason, agentStartFamily, StartDetails } from './agent-start-reasons.ts'
import { codeDeliveryFamily } from './signup.ts'
import { backupFailureFamily } from './session.ts'
import { paymentFailureFamily } from './payments.ts'
import { chatFailureFamily } from './chat.ts'
import { z } from 'zod'
export { ModelTextReason } from './reason-enum.ts'
import { modelPriceFamily } from './reason-enum.ts'
import { knowledgeFailureFamily } from './website-knowledge.ts'
import type { FailureFamily } from './errors.ts'
import { marketFailureFamily } from './backlinks.ts'
import { keywordFailureFamily } from './keyword-orders.ts'
import { moduleReasonFamily } from './domain-profile.ts'
import { sourceFailureFamily } from './analytics.ts'
import { mailFailureFamily } from './mail.ts'
import { fetchFailureFamily } from './fetch.ts'
import { renderFailureFamily } from './render.ts'
import { labFailureFamily } from './audit-performance.ts'
import { discoveryIssueFamily, sourceIssueFamily } from './keyword-discovery.ts'
import { visibilityFailureFamily } from './orders.ts'
import { blockedFamily } from './cancellation.ts'
import { publicationReasonFamily } from './repository.ts'
import { impactReasonFamily } from './agents.ts'
import { placeFailureFamily } from './market-places.ts'
import { localVolumeFailureFamily } from './local-volume.ts'
import { linkCheckReasonFamily } from './link-checks.ts'
import { reportMailFamily, reportPdfFamily, reportSendFamily } from './shared-reports.ts'
import { pingIssueFamily } from './index-ping.ts'
import { supplierFailureFamily } from './data-suppliers.ts'

// Every stored failure reason by area, with its family (docs/adr/0013-errors.md).
// Each enum is derived from its map where it is defined. This index lets the
// worker, the operator notice and the database parity test read all of them.
export const reasonFamilies = {
  modelText: modelPriceFamily,
  chat: chatFailureFamily,
  agentStart: agentStartFamily,
  backup: backupFailureFamily,
  knowledge: knowledgeFailureFamily,
  answerLab: answerLabFamily,
  comparison: comparisonFamily,
  comparisonPage: comparisonPageFamily,
  comparisonOwn: comparisonOwnFamily,
  study: studyFailureFamily,
  market: marketFailureFamily,
  keyword: keywordFailureFamily,
  module: moduleReasonFamily,
  source: sourceFailureFamily,
  mail: mailFailureFamily,
  codeDelivery: codeDeliveryFamily,
  fetch: fetchFailureFamily,
  render: renderFailureFamily,
  lab: labFailureFamily,
  discovery: discoveryIssueFamily,
  discoverySource: sourceIssueFamily,
  visibility: visibilityFailureFamily,
  blocked: blockedFamily,
  impact: impactReasonFamily,
  publication: publicationReasonFamily,
  place: placeFailureFamily,
  localVolume: localVolumeFailureFamily,
  linkCheck: linkCheckReasonFamily,
  reportMail: reportMailFamily,
  reportSend: reportSendFamily,
  reportPdf: reportPdfFamily,
  indexPing: pingIssueFamily,
  supplier: supplierFailureFamily,
  payment: paymentFailureFamily,
} as const satisfies Record<string, Readonly<Record<string, FailureFamily>>>
export type ReasonArea = keyof typeof reasonFamilies
export type Reason<A extends ReasonArea> = keyof (typeof reasonFamilies)[A] & string
export type OperatorReason<A extends ReasonArea> = {
  [R in Reason<A>]: (typeof reasonFamilies)[A][R] extends 'operator' ? R : never
}[Reason<A>]
export const ReasonArea = z.enum(Object.keys(reasonFamilies) as [ReasonArea, ...ReasonArea[]])

export function familyOf<A extends ReasonArea>(area: A, reason: Reason<A>): FailureFamily {
  const families: Readonly<Record<string, FailureFamily>> = reasonFamilies[area]
  return families[reason] ?? 'internal'
}

// Reasons only the operator of the installation can fix, per area.
export function operatorReasons<A extends ReasonArea>(area: A): OperatorReason<A>[] {
  const families: Readonly<Record<string, FailureFamily>> = reasonFamilies[area]
  return Object.keys(families).filter((r) => families[r] === 'operator') as OperatorReason<A>[]
}
