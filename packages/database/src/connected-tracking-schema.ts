import { sql } from 'drizzle-orm'
import { boolean, check, index, text, uuid } from 'drizzle-orm/pg-core'
import { sources } from './measurement-schema.ts'
import { connectGrants } from './purchase-schema.ts'
import { data, millis } from './tenant-schema.ts'

// One explicit choice for this source. The remote URL is display information,
// never the address used to speak to the relay.
export const connectedTracking = data
  .table(
    'connected_tracking',
    {
      source: uuid()
        .primaryKey()
        .references(() => sources.id, { onDelete: 'cascade' }),
      grantId: uuid('grant_id')
        .notNull()
        .references(() => connectGrants.id, { onDelete: 'cascade' }),
      epoch: uuid().notNull(),
      domain: text().notNull(),
      origin: text().notNull(),
      location: text().notNull(),
      websiteId: uuid('website_id'),
      proof: text(),
      revision: millis('revision').notNull().default(0),
      resumeAt: millis('resume_at'),
      paused: boolean().notNull().default(false),
      pauseVersion: millis('pause_version').notNull().default(0),
      pauseDue: millis('pause_due'),
    },
    (t) => [
      index('connected_tracking_grant').on(t.grantId),
      index('connected_tracking_pending')
        .on(t.resumeAt)
        .where(sql`${t.resumeAt} is not null`),
      index('connected_tracking_pause')
        .on(t.pauseDue)
        .where(sql`${t.pauseDue} is not null`),
      check(
        'connected_tracking_script',
        sql`(${t.websiteId} is null)=(${t.proof} is null) and ${t.proof} ~ '^[0-9a-f]{64}$'`,
      ),
      check(
        'connected_tracking_bounds',
        sql`${t.revision} >= 0 and ${t.pauseVersion} >= 0 and length(${t.domain}) between 1 and 253
          and length(${t.origin}) <= 300 and ${t.origin} ~ '^https://[a-z0-9.-]+$'
          and length(${t.location}) between 2 and 80`,
      ),
    ],
  )
  .enableRLS()

// No foreign keys: a pending close must survive deletion of the entire site.
// Only the installation that created the binding may send it.
export const connectedTrackingClose = data
  .table('connected_tracking_close', {
    source: uuid().primaryKey(),
    grantId: uuid('grant_id').notNull(),
    epoch: uuid().notNull(),
    retryAt: millis('retry_at').notNull().default(0),
  })
  .enableRLS()
