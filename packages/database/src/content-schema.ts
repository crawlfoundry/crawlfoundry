import { sql } from 'drizzle-orm'
import { check, index, jsonb, primaryKey, text, uuid } from 'drizzle-orm/pg-core'
import type { BriefId } from '@crawlfoundry/contracts/agent/content'
import { data, millis, workspace } from './tenant-schema.ts'

// Decisions about own pages and links, and briefings (content_work.sql). Row
// security and the writing functions live there.
export const contentDecisions = data
  .table(
    'content_decision',
    {
      workspaceId: workspace(),
      kind: text().$type<'page' | 'link'>().notNull(),
      // Paths instead of audit rows. A link names both pages, a page has no target.
      source: text().notNull(),
      target: text().notNull().default(''),
      decision: text().$type<'leave' | 'done' | 'rejected'>().notNull(),
      reason: text(),
      until: text(),
      decidedAt: millis('decided_at').notNull(),
      decidedBy: text('decided_by').$type<'person' | 'connection'>().notNull(),
    },
    (t) => [
      primaryKey({ columns: [t.workspaceId, t.kind, t.source, t.target] }),
      check(
        'content_decision_bound',
        sql`length(${t.source}) between 1 and 900 and length(${t.target})<=900 and (${t.kind}='link')=(${t.target}<>'') and case ${t.kind} when 'page' then ${t.decision}='leave' when 'link' then ${t.decision} in ('done','rejected') and ${t.until} is null else false end and length(${t.reason}) between 1 and 500 and (${t.decision}<>'rejected' or ${t.reason} is not null) and ${t.until} ~ '^\\d{4}-\\d{2}-\\d{2}$' and ${t.decidedBy} in ('person','connection')`,
      ),
    ],
  )
  .enableRLS()
export const contentBriefs = data
  .table(
    'content_brief',
    {
      id: uuid().$type<BriefId>().primaryKey(),
      workspaceId: workspace(),
      keyword: text().notNull(),
      url: text(),
      body: jsonb().notNull(),
      createdAt: millis('created_at').notNull(),
    },
    (t) => [
      index('content_brief_recent').on(t.workspaceId, t.createdAt.desc(), t.id),
      check(
        'content_brief_bound',
        sql`length(${t.keyword}) between 1 and 180 and length(${t.url})<=1100 and jsonb_typeof(${t.body})='object' and octet_length(${t.body}::text)<=262144`,
      ),
    ],
  )
  .enableRLS()
