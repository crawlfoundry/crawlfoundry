import { sql } from 'drizzle-orm'
import { check, customType, index, text, uuid } from 'drizzle-orm/pg-core'
import { app, millis } from './tenant-schema.ts'

const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' })

// report_delivery is owned by SQL. The cascading key is added in report_print.sql.
export const reportPrint = app
  .table(
    'report_print',
    {
      delivery: uuid().primaryKey(),
      job: uuid().notNull().unique(),
      grantId: uuid('grant_id'),
      channel: text().notNull(),
      hidden: text().array().notNull(),
      started: millis('started'),
      page: bytea(),
      content: bytea(),
      at: millis('at').notNull(),
      ready: millis('ready'),
    },
    (t) => [
      index('report_print_wait')
        .on(t.at)
        .where(sql`${t.ready} is null`),
      check('report_print_page', sql`octet_length(${t.page}) between 1 and 4194304`),
      check('report_print_pdf', sql`octet_length(${t.content}) between 1 and 7000000`),
    ],
  )
  .enableRLS()
