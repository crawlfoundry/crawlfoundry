import { sql } from 'drizzle-orm'
import {
  pgSchema,
  uuid,
  text,
  integer,
  boolean,
  timestamp,
  jsonb,
  primaryKey,
  unique,
  uniqueIndex,
  index,
  bigint,
  check,
  foreignKey,
} from 'drizzle-orm/pg-core'
import type { WorkspaceId, OrganizationId } from '@crawlfoundry/contracts/access'
import type { UpdateNotice } from '@crawlfoundry/contracts/update-notice'

export const app = pgSchema('app')
export const jobs = pgSchema('jobs')
export const billing = pgSchema('billing')
export const data = pgSchema('data')
export const auth = pgSchema('auth')
export const millis = (name: string) => bigint(name, { mode: 'number' })
const instant = (name: string) => timestamp(name, { withTimezone: true })
export const organization = () =>
  uuid('organization_id')
    .$type<OrganizationId>()
    .notNull()
    .references(() => organizations.id)
export const workspace = () =>
  uuid('workspace_id')
    .$type<WorkspaceId>()
    .notNull()
    .references(() => workspaces.id)
export const money = (name: string) => integer(name).notNull().default(0)

// The authentication library owns these four tables. No SEO data belongs here.
export const users = auth.table('user', {
  id: text().primaryKey(),
  name: text().notNull(),
  email: text().notNull().unique(),
  emailVerified: boolean().notNull().default(false),
  image: text(),
  createdAt: instant('createdAt').notNull(),
  updatedAt: instant('updatedAt').notNull(),
  twoFactorEnabled: boolean().notNull().default(false),
})
export const alertOptOut = app
  .table('alert_opt_out', {
    userId: text('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
  })
  .enableRLS()
export const appearance = app
  .table(
    'appearance',
    {
      userId: text('user_id')
        .primaryKey()
        .references(() => users.id, { onDelete: 'cascade' }),
      locale: text(),
      theme: text(),
      version: uuid().notNull().defaultRandom(),
    },
    (t) => [
      check(
        'appearance_values',
        sql`(${t.locale} is null and ${t.theme} is null) or (${t.locale} is not null and ${t.theme} is not null and ${t.locale} in ('de','en') and ${t.theme} in ('light','dark','system'))`,
      ),
    ],
  )
  .enableRLS()
export const sessions = auth.table(
  'session',
  {
    id: text().primaryKey(),
    token: text().notNull().unique(),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: instant('expiresAt').notNull(),
    createdAt: instant('createdAt').notNull(),
    updatedAt: instant('updatedAt').notNull(),
    ipAddress: text(),
    userAgent: text(),
  },
  (t) => [index('sessions_by_user').on(t.userId)],
)
export const accounts = auth.table(
  'account',
  {
    id: text().primaryKey(),
    accountId: text().notNull(),
    providerId: text().notNull(),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    accessToken: text(),
    refreshToken: text(),
    idToken: text(),
    accessTokenExpiresAt: instant('accessTokenExpiresAt'),
    refreshTokenExpiresAt: instant('refreshTokenExpiresAt'),
    scope: text(),
    password: text(),
    createdAt: instant('createdAt').notNull(),
    updatedAt: instant('updatedAt').notNull(),
  },
  (t) => [unique().on(t.providerId, t.accountId), index('accounts_by_user').on(t.userId)],
)
export const verification = auth.table('verification', {
  id: text().primaryKey(),
  identifier: text().notNull(),
  value: text().notNull(),
  expiresAt: instant('expiresAt').notNull(),
  createdAt: instant('createdAt').notNull(),
  updatedAt: instant('updatedAt').notNull(),
})
const moduleSelection = () => ({
  disabledModules: text('disabled_modules')
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  modulesVersion: integer('modules_version').notNull().default(0),
})
export const installation = app.table(
  'installation',
  {
    id: boolean().primaryKey().default(true),
    epoch: uuid().notNull(),
    chatgptHost: uuid('chatgpt_host'),
    chatgptClient: text('chatgpt_client'),
    localChat: jsonb('local_chat'),
    localChatVersion: integer('local_chat_version').notNull().default(0),
    serviceMode: text('service_mode').notNull().default('selfhost'),
    policy: text().notNull(),
    paused: boolean().notNull().default(false),
    enabled: boolean().notNull().default(true),
    allowOrganizations: boolean('allow_organizations').notNull().default(true),
    allowRegistration: boolean('allow_registration').notNull().default(false),
    registrationMode: text('registration_mode'),
    imprintUrl: text('imprint_url'),
    mailOrigin: text('mail_origin'),
    setupProgress: jsonb('setup_progress'),
    defaultsRevision: integer('defaults_revision').notNull().default(0),
    moduleDefaults: text('module_defaults').array(),
    ...moduleSelection(),
    operatorId: text('operator_id').references(() => users.id),
    setupHash: text('setup_hash'),
    setupUntil: millis('setup_until'),
    backupAt: millis('backup_at'),
    verifiedAt: millis('verified_at'),
    recoveredAt: millis('recovered_at'),
    sourceBackupAt: millis('source_backup_at'),
    backupState: jsonb('backup_state'),
    backupReason: text('backup_reason'),
  },
  (t) => [
    check(
      'backup_reason_bound',
      sql`${t.backupReason} in ('space','key','export','restore','check_start','copy','interrupted','pending','connect','connect_sent','too_large','operation','archive','future','overdue')`,
    ),
    check('single_installation', sql`${t.id}`),
    check('registration_mode_valid', sql`${t.registrationMode} in ('approval','code')`),
    check(
      'imprint_url_valid',
      sql`${t.imprintUrl} ~ '^https://[^[:space:]<>"]{3,}$' and length(${t.imprintUrl})<=508`,
    ),
    check(
      'service_mode_bound',
      sql`${t.serviceMode} in ('selfhost','cloud','connect-local','connect-cloud')`,
    ),
    check(
      'setup_pair',
      sql`(${t.setupHash} is null)=(${t.setupUntil} is null) and (${t.operatorId} is null or ${t.setupHash} is null)`,
    ),
  ],
)
export const updateNotice = app
  .table(
    'update_notice',
    {
      id: boolean().primaryKey().default(true),
      epoch: uuid().notNull(),
      value: jsonb().$type<UpdateNotice>().notNull(),
    },
    (t) => [check('single_update_notice', sql`${t.id}`)],
  )
  .enableRLS()
export const systemEvents = app.table(
  'system_event',
  {
    id: uuid().defaultRandom().primaryKey(),
    at: millis('at').notNull(),
    event: text().notNull(),
    actor: text(),
    target: uuid(),
  },
  (t) => [index('system_event_time').on(t.at)],
)
// A non-reversible deletion receipt is kept apart from workspace data so an
// older backup can be reconciled before any account becomes active.
export const erasures = app
  .table('erasure', { digest: text().primaryKey(), erasedAt: millis('erased_at').notNull() })
  .enableRLS()
export const serviceChecks = app.table('service_check', {
  name: text().primaryKey(),
  seen: millis('seen').notNull(),
  ready: boolean().notNull(),
})
export const organizations = app.table(
  'organization',
  {
    revision: integer().notNull().default(0),
    ...moduleSelection(),
    id: uuid().$type<OrganizationId>().primaryKey(),
    name: text().notNull(),
    slugChangedAt: millis('slug_changed_at'),
    slugCorrected: boolean('slug_corrected').notNull().default(false),
    chatSettings: jsonb('chat_settings'),
    // IANA name for agent schedules. app.set_time_zone checks it against pg_timezone_names.
    timeZone: text('time_zone').notNull().default('Europe/Berlin'),
  },
  (t) => [check('organization_time_zone', sql`${t.timeZone} ~ '^[A-Za-z0-9_+/-]{1,64}$'`)],
)
export const customers = app.table(
  'customer',
  {
    id: uuid().primaryKey(),
    organizationId: organization(),
    name: text(),
    markupBps: integer('markup_bps'),
  },
  (t) => [unique().on(t.organizationId, t.id), check('customer_markup', sql`${t.markupBps}>=0`)],
)
export const workspaces = app
  .table(
    'workspace',
    {
      id: uuid().$type<WorkspaceId>().primaryKey(),
      organizationId: organization(),
      customerId: uuid('customer_id').notNull(),
      domain: text().notNull(),
      slugChangedAt: millis('slug_changed_at'),
      slugCorrected: boolean('slug_corrected').notNull().default(false),
      origin: text(),
      setupHidden: text('setup_hidden')
        .array()
        .notNull()
        .default(sql`'{}'::text[]`),
      visibilityAssistants: jsonb('visibility_assistants'),
      sampleTitle: text('sample_title'),
      sampleDescription: text('sample_description'),
      displayName: text('display_name'),
      market: text().notNull().default('DE'),
      language: text().notNull().default('de'),
      pageLimit: integer('page_limit').notNull().default(5000),
      // Defaults of a new crawl besides the page limit (contracts CrawlDefaults).
      crawl: jsonb().notNull().default({ rendering: 'auto', maxDepth: null, exclude: [] }),
      preferencesRevision: integer('preferences_revision').notNull().default(0),
      offline: boolean().notNull().default(false),
      revision: integer().notNull().default(0),
      accessRevision: integer('access_revision').notNull().default(0),
      actionsReviewed: boolean('actions_reviewed').notNull().default(true),
    },
    (t) => [
      unique().on(t.organizationId, t.domain),
      unique('workspace_customer').on(t.id, t.organizationId, t.customerId),
      check(
        'workspace_defaults',
        sql`${t.market} ~ '^[A-Z]{2}$' and ${t.language} in ('de','en') and ${t.pageLimit} between 1 and 5000 and ${t.preferencesRevision}>=0 and (${t.displayName} is null or length(${t.displayName}) between 1 and 100) and (not ${t.offline} or ${t.origin} is null)`,
      ),
      check(
        'workspace_crawl',
        sql`jsonb_typeof(${t.crawl})='object' and octet_length(${t.crawl}::text)<=65536`,
      ),
      foreignKey({
        columns: [t.organizationId, t.customerId],
        foreignColumns: [customers.organizationId, customers.id],
      }),
    ],
  )
  .enableRLS()
export const recentSearch = app
  .table(
    'recent_search',
    {
      organizationId: organization(),
      workspaceId: workspace(),
      userId: text('user_id')
        .notNull()
        .references(() => users.id, { onDelete: 'cascade' }),
      kind: text().notNull(),
      target: uuid().notNull(),
      openedAt: millis('opened_at').notNull(),
    },
    (t) => [
      primaryKey({ columns: [t.workspaceId, t.userId, t.kind, t.target] }),
      check('recent_search_kind', sql`${t.kind} in ('keyword','page','task','report')`),
      index('recent_search_expiry').on(t.openedAt),
    ],
  )
  .enableRLS()

export const domainVisits = data
  .table(
    'domain_visit',
    {
      workspaceId: uuid('workspace_id')
        .notNull()
        .references(() => workspaces.id, { onDelete: 'cascade' }),
      organizationId: organization(),
      userId: text('user_id')
        .notNull()
        .references(() => users.id, { onDelete: 'cascade' }),
      domain: text().notNull(),
      lastAt: millis('last_at').notNull(),
    },
    (t) => [
      primaryKey({ columns: [t.workspaceId, t.organizationId, t.userId, t.domain] }),
      index('domain_visit_recent').on(t.workspaceId, t.organizationId, t.userId, t.lastAt.desc()),
    ],
  )
  .enableRLS()
export const auditPreferences = app
  .table(
    'audit_preferences',
    {
      workspaceId: uuid('workspace_id')
        .$type<WorkspaceId>()
        .primaryKey()
        .references(() => workspaces.id, { onDelete: 'cascade' }),
      revision: integer().notNull(),
      options: jsonb().notNull(),
    },
    (t) => [
      check(
        'audit_preferences_bounds',
        sql`${t.revision}>0 and jsonb_typeof(${t.options})='object' and octet_length(${t.options}::text)<=16384`,
      ),
    ],
  )
  .enableRLS()
export const trackingSettings = data
  .table(
    'tracking_settings',
    {
      workspaceId: uuid('workspace_id')
        .$type<WorkspaceId>()
        .primaryKey()
        .references(() => workspaces.id, { onDelete: 'cascade' }),
      organizationId: organization(),
      device: text().notNull(),
      place: text(),
      depth: integer().notNull(),
      excludeTerms: text('exclude_terms').array().notNull(),
      revision: integer().notNull(),
    },
    (t) => [
      check('tracking_device', sql`${t.device} in ('desktop','mobile','both')`),
      check(
        'tracking_place',
        sql`${t.place} is null or (length(${t.place}) between 1 and 64 and ${t.place}=btrim(${t.place}) and ${t.place} !~ '[[:cntrl:]]')`,
      ),
      check('tracking_depth', sql`${t.depth} between 10 and 100 and ${t.depth}%10=0`),
      check('tracking_terms', sql`cardinality(${t.excludeTerms})<=100`),
      check('tracking_revision', sql`${t.revision}>0`),
    ],
  )
  .enableRLS()
export const memberships = app.table(
  'membership',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    organizationId: organization(),
    role: text().notNull(),
    scope: text().notNull(),
    level: text().notNull(),
    billing: boolean().notNull().default(false),
    active: boolean().notNull().default(true),
    revision: integer().notNull().default(1),
    incarnation: uuid().notNull().defaultRandom(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.organizationId] }),
    index('membership_roster')
      .on(t.organizationId, t.userId)
      .where(sql`${t.active}`),
    check('customer_without_billing', sql`${t.level}<>'customer' or not ${t.billing}`),
    check('role_kind', sql`${t.role} in ('owner','admin','member')`),
    check('scope_kind', sql`${t.scope} in ('all','customer','site','none')`),
    check('access_level', sql`${t.level} in ('manage','edit','read','customer')`),
  ],
)
export const invitations = app
  .table(
    'invitation',
    {
      id: uuid().primaryKey(),
      organizationId: organization(),
      epoch: uuid().notNull(),
      issuer: text()
        .notNull()
        .references(() => users.id),
      issuerStamp: text('issuer_stamp').notNull(),
      tokenHash: text('token_hash').notNull().unique(),
      email: text().notNull(),
      permission: jsonb().notNull(),
      createdAt: millis('created_at').notNull(),
      expiresAt: millis('expires_at').notNull(),
      // What the invited person may spend per month, 0 nothing.
      spendCents: money('spend_cents'),
      requiresCode: boolean('requires_code').notNull().default(false),
    },
    (t) => [
      check('invitation_spending', sql`${t.spendCents}>=0`),
      unique('one_invite').on(t.organizationId, t.email),
      index('invitation_expiry').on(t.expiresAt),
      check(
        'invitation_shape',
        sql`${t.email}=lower(${t.email}) and length(${t.email}) between 3 and 254 and ${t.tokenHash} ~ '^[0-9a-f]{64}$' and ${t.expiresAt}>${t.createdAt} and octet_length(${t.permission}::text)<=8192`,
      ),
    ],
  )
  .enableRLS()
// A destination creates a one-time code. The source binds it to one website
// before the destination can accept. Completed or cancelled offers leave only
// the two organizations' activity entries, never a reusable transfer token.
export const siteTransfers = app
  .table(
    'site_transfer',
    {
      id: uuid().primaryKey().defaultRandom(),
      epoch: uuid().notNull(),
      target: uuid()
        .notNull()
        .references(() => organizations.id),
      recipient: text().notNull(),
      targetStamp: text('target_stamp').notNull(),
      tokenHash: text('token_hash').unique(),
      createdAt: millis('created_at').notNull(),
      expiresAt: millis('expires_at').notNull(),
      source: uuid().references(() => organizations.id),
      sender: text(),
      sourceStamp: text('source_stamp'),
      workspaceId: uuid('workspace_id')
        .unique()
        .references(() => workspaces.id),
      siteRevision: integer('site_revision'),
      offeredAt: millis('offered_at'),
      targetName: text('target_name'),
      sourceName: text('source_name'),
      inventory: jsonb(),
    },
    (t) => [
      uniqueIndex('transfer_code')
        .on(t.target)
        .where(sql`${t.tokenHash} is not null`),
      index('incoming_transfers').on(t.target, t.expiresAt),
      index('outgoing_transfers').on(t.source, t.expiresAt),
      check(
        'transfer_inventory',
        sql`${t.inventory} is null or (${t.tokenHash} is null and jsonb_typeof(${t.inventory})='object' and octet_length(${t.inventory}::text)<=2048)`,
      ),
      check(
        'transfer_time',
        sql`${t.expiresAt}>${t.createdAt} and (${t.offeredAt} is null or ${t.offeredAt}<${t.expiresAt})`,
      ),
      check(
        'transfer_pair',
        sql`${t.source}<>${t.target} and (${t.tokenHash} is null or ${t.tokenHash} ~ '^[0-9a-f]{64}$') and num_nonnulls(${t.source},${t.sender},${t.sourceStamp},${t.workspaceId},${t.siteRevision},${t.offeredAt},${t.targetName},${t.sourceName})=case when ${t.tokenHash} is null then 8 else 0 end`,
      ),
    ],
  )
  .enableRLS()
export const organizationEvents = app
  .table(
    'organization_event',
    {
      id: uuid().primaryKey().defaultRandom(),
      organizationId: organization(),
      at: millis('at').notNull(),
      action: text().notNull(),
      actor: text().notNull(),
      subject: text(),
      target: text(),
      before: text(),
      after: text(),
      // The connection that did it. By default the one of the current transaction.
      grantId: uuid('grant_id'),
    },
    (t) => [
      index('organization_history').on(t.organizationId, t.at.desc(), t.id),
      index('member_activity').on(t.organizationId, t.actor, t.at.desc()),
    ],
  )
  .enableRLS()
export const assignments = app.table(
  'assignment',
  {
    userId: text('user_id').notNull(),
    organizationId: organization(),
    target: uuid().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.organizationId, t.target] }),
    foreignKey({
      columns: [t.userId, t.organizationId],
      foreignColumns: [memberships.userId, memberships.organizationId],
    }),
  ],
)
export const grants = app.table(
  'access_grant',
  {
    id: uuid().primaryKey(),
    userId: text('user_id').notNull(),
    // A key names one website. A connection names a customer and app.grant_site (agent_access.sql).
    workspaceId: uuid('workspace_id')
      .$type<WorkspaceId>()
      .references(() => workspaces.id),
    customerId: uuid('customer_id'),
    parentId: uuid('parent_id'),
    selection: text(),
    includedCustomers: uuid('included_customers')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    excludedSites: uuid('excluded_sites')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    pausedSites: uuid('paused_sites')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    organizationId: organization(),
    preset: text(),
    label: text(),
    createdAt: millis('created_at'),
    kind: text().notNull(),
    client: text().notNull(),
    resource: text().notNull(),
    scope: text().notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    requestId: uuid('request_id'),
    epoch: uuid().notNull(),
    expiresAt: instant('expires_at').notNull(),
    revoked: boolean().notNull().default(false),
    maximumCents: money('maximum_cents'),
  },
  (t) => [
    foreignKey({
      columns: [t.userId, t.organizationId],
      foreignColumns: [memberships.userId, memberships.organizationId],
    }),
    foreignKey({
      columns: [t.organizationId, t.customerId],
      foreignColumns: [customers.organizationId, customers.id],
    }),
    unique().on(t.userId, t.workspaceId, t.requestId),
    unique('grant_creator').on(t.id, t.organizationId, t.userId),
    foreignKey({
      name: 'grant_parent',
      columns: [t.parentId, t.organizationId, t.userId],
      foreignColumns: [t.id, t.organizationId, t.userId],
    }).onDelete('cascade'),
    unique('connection_child').on(t.parentId, t.customerId),
    check(
      'grant_selection',
      sql`(${t.parentId} is null or (${t.selection} is null and ${t.customerId} is not null)) and
        (${t.selection} is null or (${t.customerId} is not null and ${t.selection} in ('selected','allCurrent','allIncludingFuture')))`,
    ),
    unique('access_grant_customer').on(t.id, t.organizationId, t.customerId),
    uniqueIndex('access_grant_connection_request')
      .on(t.userId, t.requestId)
      .where(sql`${t.customerId} is not null`),
    index('access_grant_binding').on(sql`('grant:'||${t.id}::text)`),
    index('access_grant_connections')
      .on(t.organizationId, t.customerId)
      .where(sql`${t.customerId} is not null and not ${t.revoked}`),
    check('credential_kind', sql`${t.kind} in ('mcp','api')`),
    check(
      'read_only',
      sql`${t.maximumCents}=0 and ${t.scope}=case when ${t.customerId} is null then 'audit:read' else ${t.kind} end`,
    ),
    check(
      'connection_kind',
      sql`case when ${t.customerId} is null then ${t.workspaceId} is not null and num_nonnulls(${t.preset},${t.label},${t.createdAt})=0 else ${t.workspaceId} is null and num_nulls(${t.preset},${t.label},${t.createdAt})=0 and ${t.preset} in ('view','work','buy','custom') and length(${t.label}) between 1 and 80 end`,
    ),
  ],
)
// Only the creation of a new, explicitly approved reader can add this permission.
export const marketReaders = app
  .table('market_reader', {
    grantId: uuid('grant_id')
      .primaryKey()
      .references(() => grants.id, { onDelete: 'cascade' }),
  })
  .enableRLS()
// Retain the approved source identity even after a disconnect. A replacement
// must never inherit an existing permission or be blocked by a foreign key.
export const measurementReaders = app
  .table(
    'measurement_reader',
    {
      grantId: uuid('grant_id')
        .notNull()
        .references(() => grants.id, { onDelete: 'cascade' }),
      feature: text().notNull(),
      source: uuid(),
    },
    (t) => [
      primaryKey({ columns: [t.grantId, t.feature] }),
      check(
        'approved_measurement',
        sql`(${t.feature} in ('googleSearch','monitoring') and ${t.source} is not null) or (${t.feature} in ('visibility','content') and ${t.source} is null)`,
      ),
    ],
  )
  .enableRLS()
// A member asks for more access from a locked view. Only SECURITY DEFINER
// functions read or write it. target_id is a website or a client of the
// organization, checked by every function, so it has no foreign key.
export const accessRequests = app
  .table(
    'access_request',
    {
      id: uuid().primaryKey(),
      organizationId: organization(),
      requesterId: text('requester_id').notNull(),
      approverId: text('approver_id')
        .notNull()
        .references(() => users.id),
      kind: text().notNull(),
      targetId: uuid('target_id'),
      level: text().notNull(),
      reason: text(),
      state: text().notNull().default('open'),
      createdAt: millis('created_at').notNull(),
      lastAskedAt: millis('last_asked_at').notNull(),
      expiresAt: millis('expires_at').notNull(),
      updatedAt: millis('updated_at').notNull(),
      decidedBy: text('decided_by').references(() => users.id),
      decidedAt: millis('decided_at'),
      decisionReason: text('decision_reason'),
      granted: jsonb(),
      approverSeenAt: millis('approver_seen_at'),
      requesterSeenAt: millis('requester_seen_at'),
      // The wanted monthly amount of a spending request, null without a limit.
      amountCents: integer('amount_cents'),
    },
    (t) => [
      foreignKey({
        name: 'access_request_requester',
        columns: [t.requesterId, t.organizationId],
        foreignColumns: [memberships.userId, memberships.organizationId],
      }),
      uniqueIndex('access_request_open')
        .on(
          t.organizationId,
          t.requesterId,
          t.kind,
          sql`coalesce(${t.targetId},'00000000-0000-0000-0000-000000000000'::uuid)`,
        )
        .where(sql`${t.state}='open'`),
      index('access_request_approver')
        .on(t.approverId)
        .where(sql`${t.state}='open'`),
      index('access_request_result')
        .on(t.requesterId, t.decidedAt)
        .where(sql`${t.state} in ('approved','declined')`),
      index('access_request_org').on(t.organizationId, t.createdAt),
      check(
        'access_request_values',
        sql`${t.kind} in ('site','customer','all','spending') and ${t.level} in ('customer','read','edit','manage') and ${t.state} in ('open','approved','declined','expired','withdrawn') and (${t.reason} is null or (length(${t.reason}) between 1 and 280 and ${t.reason} !~ '[[:cntrl:]]')) and (${t.decisionReason} is null or (length(${t.decisionReason}) between 1 and 280 and ${t.decisionReason} !~ '[[:cntrl:]]'))`,
      ),
      check('access_request_target', sql`(${t.kind} in ('all','spending')) = (${t.targetId} is null)`),
      check(
        'access_request_amount',
        sql`${t.amountCents} is null or (${t.kind}='spending' and ${t.amountCents} between 1 and 2147483646)`,
      ),
      check(
        'access_request_decided',
        sql`(${t.state} in ('approved','declined')) = (${t.decidedBy} is not null and ${t.decidedAt} is not null)`,
      ),
      check('access_request_decline', sql`${t.decisionReason} is null or ${t.state}='declined'`),
      check('access_request_granted', sql`${t.granted} is null or ${t.state}='approved'`),
      check(
        'access_request_times',
        sql`${t.lastAskedAt}>=${t.createdAt} and ${t.expiresAt}>${t.lastAskedAt} and ${t.updatedAt}>=${t.createdAt}`,
      ),
    ],
  )
  .enableRLS()
