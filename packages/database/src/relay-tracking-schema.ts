import { sql } from 'drizzle-orm'
import { boolean, check, index, integer, primaryKey, text, unique, uuid } from 'drizzle-orm/pg-core'
import { connectGrants } from './purchase-schema.ts'
import { data, millis } from './tenant-schema.ts'

// The source belongs to the installation. Only the server chooses the public ID.
// A null domain permanently closes the source, even if close arrived before open.
export const relayTrackingSites = data
  .table(
    'relay_tracking_site',
    {
      websiteId: uuid('website_id').primaryKey().defaultRandom(),
      grantId: uuid('grant_id')
        .notNull()
        .references(() => connectGrants.id, { onDelete: 'cascade' }),
      installation: uuid().notNull(),
      epoch: uuid().notNull(),
      peerEpoch: uuid('peer_epoch').notNull(),
      source: uuid().notNull(),
      domain: text(),
      active: boolean().notNull().default(false),
      paused: boolean().notNull().default(false),
      pauseVersion: millis('pause_version').notNull().default(0),
      revision: millis('revision').notNull().default(0),
      receivedAt: millis('received_at'),
    },
    (t) => [
      unique('relay_tracking_source').on(t.grantId, t.source),
      check(
        'relay_tracking_state',
        sql`${t.revision} >= 0 and ${t.pauseVersion} >= 0 and (${t.domain} is not null or not ${t.active})`,
      ),
    ],
  )
  .enableRLS()

export const relayTrackingEvents = data
  .table(
    'relay_tracking_event',
    {
      websiteId: uuid('website_id')
        .notNull()
        .references(() => relayTrackingSites.websiteId, { onDelete: 'cascade' }),
      day: integer().notNull(),
      path: text().notNull(),
      event: text().notNull(),
      target: text().notNull(),
      count: integer().notNull(),
      revision: millis('revision').notNull(),
    },
    (t) => [
      primaryKey({ columns: [t.websiteId, t.day, t.path, t.event, t.target] }),
      index('relay_tracking_changes').on(t.websiteId, t.revision),
      index('relay_tracking_expiry').on(t.day),
      check(
        'relay_tracking_bounds',
        sql`octet_length(${t.path}) between 1 and 500 and octet_length(${t.target})<=500
          and ${t.event} in ('view','25','50','75','100','click','rage','dead','cell')
          and ${t.count}>0 and ${t.revision}>0`,
      ),
    ],
  )
  .enableRLS()

// The deletion must outlive the site row, including organization erasure.
export const relayTrackingPurge = data
  .table(
    'relay_tracking_purge',
    {
      websiteId: uuid('website_id').primaryKey(),
      dueAt: millis('due_at').notNull(),
    },
    (t) => [index('relay_tracking_purge_due').on(t.dueAt, t.websiteId)],
  )
  .enableRLS()
