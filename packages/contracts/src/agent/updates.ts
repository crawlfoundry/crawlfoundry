import { z } from 'zod'
import { AutomationToolKind } from '../automation.ts'
import { RunKind } from '../runs.ts'
import { ApprovalKind, UpdateKind } from '../updates.ts'
import { Amount, Id, Instant } from './common.ts'
import { Word } from './sites.ts'

// What is new and what waits for a person, for programs nobody can call back.
const text = z.string()
const website = z.string().trim().min(1).max(253).optional().describe('Domain or ID of one website.')

export const EventListInput = z.strictObject({
  website,
  since: z
    .string()
    .regex(/^(\d{1,15}\.[0-9a-z:-]{0,80}|\d{4}-\d{2}-\d{2}T[\d:.]{5,12}Z)$/)
    .optional()
    .describe(
      'mark of your last answer, or a UTC time such as 2026-05-01T08:00:00Z. Left out: 24 hours.',
    ),
  kinds: z.array(UpdateKind).min(1).max(UpdateKind.options.length).optional(),
})
export const EventList = z.strictObject({
  // The oldest first.
  items: z.array(
    z.strictObject({
      at: Instant,
      kind: UpdateKind,
      website: Word.nullable(),
      // How a run ended, the step of a task, the event of a schedule or the answer to a request.
      event: Word,
      title: text.nullable(),
      // Run or request.
      id: Id.nullable(),
      // Of a task, as actions_get takes it.
      number: z.int().min(1).nullable(),
      // Kind of the run.
      run: RunKind.nullable(),
      // Of the person behind this connection, or done in their name.
      mine: z.boolean().nullable(),
    }),
  ),
  // Send it as since next time.
  mark: Word,
  // Ask again no sooner than this.
  pollAfterSeconds: z.int().min(1),
})
export const NotificationListInput = z.strictObject({
  website,
  unread: z.boolean().optional().describe('Only unread ones.'),
  markRead: z
    .boolean()
    .optional()
    .describe('Marks the messages of this answer as read. Needs the right write for websites.'),
})
export const NotificationList = z.strictObject({
  items: z.array(
    z.strictObject({
      id: Id,
      at: Instant,
      website: Word.nullable(),
      schedule: text,
      tool: AutomationToolKind,
      event: Word,
      title: text,
      // Null when the message names measured values. Read them in their own area.
      message: text.nullable(),
      read: z.boolean(),
    }),
  ),
  unread: z.int().min(0),
})
export const MarkReadInput = z.strictObject({
  ids: z.array(Id).min(1).max(200).optional().describe('Left out: every message.'),
  website,
})
export const MarkedRead = z.strictObject({ marked: z.int().min(0) })
export const ApprovalListInput = z.strictObject({
  website,
  waiting: z.array(ApprovalKind).min(1).max(ApprovalKind.options.length).optional(),
  mine: z.boolean().optional().describe('Only what was asked for in the name of your person.'),
})
export const ApprovalList = z.strictObject({
  // The newest first.
  items: z.array(
    z.strictObject({
      // Of a purchase of this connection: the previewId. Confirming it again returns its state.
      id: text,
      kind: ApprovalKind,
      website: Word.nullable(),
      title: text.nullable(),
      // Task it belongs to, as actions_get takes it.
      taskId: Id.nullable(),
      amount: Amount.nullable(),
      reason: text.nullable(),
      person: text.nullable(),
      mine: z.boolean(),
      // The person behind this connection may decide it, in the app.
      decides: z.boolean(),
      since: Instant,
      expiresAt: Instant.nullable(),
      // The page to hand to the person. Null: it has no page of its own.
      link: z.url().nullable(),
    }),
  ),
})
