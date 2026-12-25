import { sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  text,
  uuid,
  type AnyPgColumn,
  type PgSchema,
} from 'drizzle-orm/pg-core'

const millis = (name: string) => bigint(name, { mode: 'number' }).notNull()

export function welcomeTables(
  billing: PgSchema<'billing'>,
  organization: AnyPgColumn,
  event: AnyPgColumn,
  checkout: AnyPgColumn,
) {
  const team = () =>
    uuid('organization_id')
      .notNull()
      .references(() => organization)
  const welcomeCampaign = billing
    .table(
      'welcome_campaign',
      {
        singleton: boolean().primaryKey().default(true),
        active: boolean().notNull().default(false),
        // Null: no ceiling over the whole campaign.
        total: integer(),
        daily: integer().notNull(),
        monthly: integer().notNull(),
        freeAudit: boolean('free_audit').notNull().default(true),
        addressDays: integer('address_days').notNull().default(0),
      },
      (t) => [
        check(
          'welcome_budget',
          sql`${t.singleton} and ${t.total}>0 and ${t.daily}>0 and ${t.monthly}>0`,
        ),
        check('welcome_address_days', sql`${t.addressDays} between 0 and 3650`),
      ],
    )
    .enableRLS()

  // A test operator records a fresh, team-bound challenge after review.
  const welcomeReview = billing
    .table(
      'welcome_review',
      {
        id: uuid().primaryKey().defaultRandom(),
        beneficiary: text().notNull().unique(),
        organizationId: team(),
        decision: text().notNull(),
        at: millis('at'),
      },
      (t) => [check('welcome_decision', sql`${t.decision} in ('allow','review','deny') and ${t.at}>0`)],
    )
    .enableRLS()

  const welcomeAttempts = billing
    .table(
      'welcome_attempt',
      {
        id: uuid().primaryKey().defaultRandom(),
        beneficiary: text().notNull(),
        organizationId: team(),
        at: millis('at'),
        outcome: text().notNull(),
      },
      (t) => [index('welcome_by_person').on(t.beneficiary, t.at)],
    )
    .enableRLS()

  // A single, permanent identity across all teams and both hosted channels.
  const welcomeClaims = billing
    .table(
      'welcome_claim',
      {
        beneficiary: text().primaryKey(),
        organizationId: team(),
        at: millis('at'),
        qualifyUntil: millis('qualify_until'),
        firstGrant: uuid('first_grant')
          .notNull()
          .unique()
          .references(() => event),
        secondGrant: uuid('second_grant')
          .unique()
          .references(() => event),
        checkoutId: uuid('checkout_id')
          .unique()
          .references(() => checkout),
        bonusHold: uuid('bonus_hold').references(() => event),
      },
      (t) => [
        check(
          'welcome_stages',
          sql`${t.at}>0 and ${t.qualifyUntil}>${t.at} and (${t.checkoutId} is null)=(${t.secondGrant} is null) and (${t.secondGrant} is not null or ${t.bonusHold} is null) and ${t.firstGrant}<>${t.secondGrant}`,
        ),
      ],
    )
    .enableRLS()

  const welcomeCosts = billing
    .table(
      'welcome_cost',
      {
        reservation: uuid()
          .primaryKey()
          .references(() => event),
        receipt: uuid().notNull().unique(),
        cents: integer().notNull(),
        at: millis('at'),
      },
      (t) => [check('welcome_purchase', sql`${t.cents}>=0 and ${t.at}>0`)],
    )
    .enableRLS()
  return { welcomeCampaign, welcomeReview, welcomeAttempts, welcomeClaims, welcomeCosts }
}
