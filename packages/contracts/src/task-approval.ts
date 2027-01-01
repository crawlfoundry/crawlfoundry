import { z } from 'zod'
import { Revision } from './access.ts'
import { Agent, ProposalId } from './agent-configuration.ts'
import { ContentGate } from './content-gate.ts'

const key = z.uuid()
const at = Agent.shape.createdAt
export const ReviewTask = z.strictObject({
  proposalId: ProposalId,
  briefVersion: z.int().positive(),
  revision: Revision,
})
export type ReviewTask = z.infer<typeof ReviewTask>
export const TaskReview = z.strictObject({ key, expiresAt: at, content: ContentGate })
export const ApproveTask = z.discriminatedUnion('target', [
  z.strictObject({ target: z.literal('start'), key }),
  ReviewTask.extend({
    target: z.literal('result'),
    key,
    expiresAt: at,
    override: z.literal(true).optional(),
  }),
])
export type ApproveTask = z.infer<typeof ApproveTask>
