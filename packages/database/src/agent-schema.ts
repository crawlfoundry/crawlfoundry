import { AgentStartReason } from '@crawlfoundry/contracts/reasons'
import { sql } from 'drizzle-orm'
import {
  uuid,
  text,
  integer,
  boolean,
  jsonb,
  primaryKey,
  unique,
  uniqueIndex,
  index,
  check,
  foreignKey,
} from 'drizzle-orm/pg-core'
import type { WorkspaceId, PackageId } from '@crawlfoundry/contracts/access'
import {
  app,
  organization,
  workspaces,
  millis,
  workspace,
  data,
  jobs,
  billing,
  grants,
} from './tenant-schema.ts'
import { packages } from './evidence-schema.ts'
import { counters } from './billing-schema.ts'

// Action Center agents (ADR 0012, action_agents.sql). Every table is reached
// only through definer functions. Times in UTC ms, money in EUR cents.
const actorRef = (column: unknown) =>
  sql`${column} ~ '^(agent:[0-9a-f-]{36}|proposer:[0-9a-f-]{36}|source:[a-z_]{1,40}|user:[^[:space:]]{1,200}|system)$'`
const grantBound = (id: unknown, client: unknown, kind: unknown) =>
  sql`(${id} is null and ${client} is null and ${kind} is null) or (${id} is not null and ${kind} in ('mcp','api') and ${client} ~ '^[A-Za-z0-9._-]{1,80}$')`
export const agentEnvironments = app
  .table(
    'agent_environment',
    {
      id: uuid().primaryKey().defaultRandom(),
      organizationId: organization(),
      workspaceId: uuid('workspace_id')
        .$type<WorkspaceId>()
        .references(() => workspaces.id),
      kind: text().notNull(),
      serverId: uuid('server_id'),
      revision: integer().notNull().default(1),
      changedBy: text('changed_by').notNull(),
      changedAt: millis('changed_at').notNull(),
    },
    (t) => [
      uniqueIndex('agent_environment_org')
        .on(t.organizationId)
        .where(sql`${t.workspaceId} is null`),
      check(
        'agent_environment_bound',
        sql`${t.kind} in ('crawlfoundry','own_computer','own_server') and ${t.workspaceId} is null and ${t.revision}>0`,
      ),
    ],
  )
  .enableRLS()
export const agents = app
  .table(
    'agent',
    {
      id: uuid().primaryKey(),
      organizationId: organization(),
      workspaceId: uuid('workspace_id')
        .$type<WorkspaceId>()
        .references(() => workspaces.id),
      type: text().notNull(),
      role: text().notNull(),
      name: text(),
      instructions: text().notNull().default(''),
      workTypes: text('work_types')
        .array()
        .notNull()
        .default(sql`'{}'::text[]`),
      pace: text().notNull(),
      state: text().notNull(),
      pausedBy: text('paused_by'),
      budgetPauseUntil: millis('budget_pause_until'),
      budgetCents: integer('budget_cents').notNull(),
      modelPolicy: text('model_policy').notNull().default('auto'),
      fixedProvider: text('fixed_provider'),
      fixedModel: text('fixed_model'),
      fixedConnection: uuid('fixed_connection'),
      revision: integer().notNull().default(1),
      createdBy: text('created_by').notNull(),
      createdAt: millis('created_at').notNull(),
      removedAt: millis('removed_at'),
    },
    (t) => [
      uniqueIndex('one_strategist')
        .on(
          t.organizationId,
          sql`coalesce(${t.workspaceId},'00000000-0000-0000-0000-000000000000'::uuid)`,
        )
        .where(sql`${t.role}='strategist' and ${t.state}<>'removed'`),
      index('agent_by_organization').on(t.organizationId, t.state),
      check(
        'agent_kind',
        sql`${t.type} ~ '^[a-z][a-z_]{1,40}$' and ${t.role} in ('strategist','watcher','maker','reviewer') and (${t.type}='strategist')=(${t.role}='strategist') and (${t.type}='custom')=(${t.name} is not null) and (${t.name} is null or length(${t.name}) between 20 and 60) and (${t.type}='custom' or cardinality(${t.workTypes})=0) and cardinality(${t.workTypes})<=20 and length(${t.instructions})<=4000`,
      ),
      check(
        'agent_state',
        sql`${t.pace} in ('twice_daily','daily','every_2_days','weekly') and ${t.state} in ('active','paused','removed') and (${t.state}='paused')=(${t.pausedBy} is not null) and ${t.pausedBy} in ('user','budget') and (${t.state}='removed')=(${t.removedAt} is not null) and ${t.budgetCents} between 0 and 1000000 and ${t.revision}>0`,
      ),
      check(
        'agent_model',
        sql`${t.modelPolicy} in ('auto','fixed') and (${t.modelPolicy}='fixed')=(${t.fixedProvider} is not null and ${t.fixedModel} is not null) and (${t.fixedConnection} is null or ${t.modelPolicy}='fixed') and ${t.fixedProvider} in ('crawlfoundry','anthropic','openai','google') and length(${t.fixedModel}) between 1 and 100`,
      ),
    ],
  )
  .enableRLS()
export const agentSiteCaps = app
  .table(
    'agent_site_cap',
    {
      organizationId: organization(),
      workspaceId: workspace().primaryKey(),
      monthlyCents: integer('monthly_cents').notNull(),
      changedBy: text('changed_by').notNull(),
      changedAt: millis('changed_at').notNull(),
    },
    (t) => [check('agent_site_cap_bound', sql`${t.monthlyCents} between 0 and 10000000`)],
  )
  .enableRLS()
export const workBriefs = data
  .table(
    'work_brief',
    {
      workspaceId: workspace(),
      packageId: uuid('package_id').$type<PackageId>().notNull(),
      version: integer().notNull(),
      body: jsonb().notNull(),
      reason: text().notNull(),
      actor: text().notNull(),
      agentId: uuid('agent_id').references(() => agents.id),
      requester: text().notNull(),
      createdAt: millis('created_at').notNull(),
    },
    (t) => [
      primaryKey({ columns: [t.workspaceId, t.packageId, t.version] }),
      foreignKey({
        name: 'work_brief_package',
        columns: [t.workspaceId, t.packageId],
        foreignColumns: [packages.workspaceId, packages.id],
      }).onDelete('cascade'),
      check(
        'work_brief_bound',
        sql`${t.version}>0 and ${t.reason} in ('created','assigned','instruction','handed_back','replanned','woken','dismissed') and jsonb_typeof(${t.body})='object' and octet_length(${t.body}::text)<=65536 and ${actorRef(t.actor)} and ${actorRef(t.requester)}`,
      ),
    ],
  )
  .enableRLS()
export const taskSteps = data
  .table(
    'task_step',
    {
      workspaceId: workspace(),
      packageId: uuid('package_id').$type<PackageId>().notNull(),
      seq: integer().notNull(),
      at: millis('at').notNull(),
      actor: text().notNull(),
      provider: text(),
      model: text(),
      runId: uuid('run_id'),
      kind: text().notNull(),
      summary: text().notNull(),
      result: text(),
      toActor: text('to_actor'),
      briefVersion: integer('brief_version').notNull(),
      costCents: integer('cost_cents'),
      // The question an answer belongs to, and the choices of a question.
      replyTo: integer('reply_to'),
      options: jsonb(),
    },
    (t) => [
      primaryKey({ columns: [t.workspaceId, t.packageId, t.seq] }),
      foreignKey({
        name: 'task_step_package',
        columns: [t.workspaceId, t.packageId],
        foreignColumns: [packages.workspaceId, packages.id],
      }).onDelete('cascade'),
      check(
        'task_step_bound',
        sql`(${t.seq} between 1 and 200 or (${t.seq}=201 and ${t.kind}='answered' and ${t.actor} like 'user:%' and ${t.replyTo} is not null) or (${t.seq}>200 and ${t.kind}='decided' and ${t.actor} like 'user:%' and ${t.summary}='Content override' and ${t.result} is not null and ${t.result} ~ '^[0-9a-f-]{36}:[0-9a-f]{64}$')) and ${t.kind} in ('created','decided','worked','handedBack','checked','waitingForUser','planned','instructed','woken','removed','fallback','claimed','noted','asked','answered','submitted','withdrawn','linked','restored') and length(${t.summary}) between 1 and 500 and length(${t.result})<=300 and ${t.briefVersion}>=0 and ${t.costCents}>=0 and ${actorRef(t.actor)} and (${t.toActor} is null or ${actorRef(t.toActor)}) and ${t.provider} in ('crawlfoundry','anthropic','openai','google') and length(${t.model}) between 1 and 100 and (${t.replyTo} is null or (${t.kind}='answered' and ${t.replyTo}<${t.seq})) and (${t.options} is null or (${t.kind}='asked' and jsonb_typeof(${t.options})='array' and jsonb_array_length(${t.options}) between 2 and 6))`,
      ),
    ],
  )
  .enableRLS()
export const taskLinks = data
  .table(
    'task_link',
    {
      id: uuid().primaryKey().defaultRandom(),
      workspaceId: workspace(),
      packageId: uuid('package_id').$type<PackageId>().notNull(),
      kind: text().notNull(),
      target: uuid().notNull(),
      actor: text().notNull(),
      createdAt: millis('created_at').notNull(),
    },
    (t) => [
      foreignKey({
        name: 'task_link_package',
        columns: [t.workspaceId, t.packageId],
        foreignColumns: [packages.workspaceId, packages.id],
      }).onDelete('cascade'),
      unique('task_link_once').on(t.workspaceId, t.packageId, t.kind, t.target),
      check(
        'task_link_bound',
        sql`${t.kind} in ('list','report','document','order') and ${actorRef(t.actor)}`,
      ),
    ],
  )
  .enableRLS()
export const agentRuns = jobs
  .table(
    'agent_run',
    {
      id: uuid().primaryKey(),
      organizationId: organization(),
      workspaceId: workspace(),
      customerId: uuid('customer_id').notNull(),
      // Null for a connection, which works without an agent of the team.
      agentId: uuid('agent_id').references(() => agents.id),
      packageId: uuid('package_id').$type<PackageId>(),
      wakeId: uuid('wake_id'),
      environment: text().notNull(),
      runner: text().notNull(),
      provider: text().notNull(),
      model: text().notNull(),
      chosenBy: text('chosen_by').notNull(),
      connectionId: uuid('connection_id'),
      state: text().notNull(),
      actor: text().notNull(),
      grantId: uuid('grant_id'),
      grantClient: text('grant_client'),
      grantKind: text('grant_kind'),
      request: uuid().notNull(),
      generation: integer().notNull().default(0),
      leaseUntil: millis('lease_until'),
      playbookVersion: text('playbook_version').notNull(),
      knowledgeVersion: text('knowledge_version').notNull(),
      briefVersion: integer('brief_version'),
      inputDigest: text('input_digest').notNull(),
      maximumCents: integer('maximum_cents').notNull(),
      chargedCents: integer('charged_cents'),
      priceVersion: integer('price_version'),
      tokensIn: integer('tokens_in'),
      tokensOut: integer('tokens_out'),
      failure: text(),
      createdAt: millis('created_at').notNull(),
      startedAt: millis('started_at'),
      finishedAt: millis('finished_at'),
      settledAt: millis('settled_at'),
      // The confirmed company state this run read (company_profile.sql).
      companyVersion: integer('company_version'),
      companyStamp: text('company_stamp'),
      proofHash: text('proof_hash'),
      proofGeneration: integer('proof_generation'),
    },
    (t) => [
      unique('agent_run_request').on(t.workspaceId, t.request),
      index('agent_run_recent').on(t.workspaceId, t.createdAt.desc()),
      index('agent_run_by_agent').on(t.agentId, t.createdAt.desc()),
      index('agent_run_by_package').on(t.workspaceId, t.packageId, t.createdAt.desc()),
      index('agent_run_open')
        .on(t.state, t.leaseUntil)
        .where(sql`${t.state} in ('queued','running')`),
      check(
        'agent_run_kind',
        sql`${t.environment} in ('crawlfoundry','own_computer','own_server') and ${t.runner} in ('platform','external_mcp','connection') and (${t.runner}='connection')=(${t.agentId} is null) and ${t.provider} in ('crawlfoundry','anthropic','openai','google') and length(${t.model}) between 1 and 100 and ${t.chosenBy} in ('strategist','user','fixed','fallback') and ${t.inputDigest} ~ '^[0-9a-f]{64}$' and length(${t.playbookVersion}) between 1 and 80 and length(${t.knowledgeVersion}) between 1 and 80 and length(${t.failure})<=80`,
      ),
      check(
        'agent_run_state',
        sql`${t.state} in ('queued','running','completed','failed','timed_out','budget_exhausted','cancelled','revoked','claimed','released','expired') and ${t.generation}>=0 and (${t.state}<>'running' or ${t.leaseUntil} is not null) and (${t.settledAt} is null)=(${t.chargedCents} is null) and (${t.settledAt} is null or ${t.state} not in ('queued','running','claimed'))`,
      ),
      check(
        'agent_run_money',
        sql`${t.maximumCents} between 0 and 1000000 and (${t.chargedCents} is null or ${t.chargedCents} between 0 and ${t.maximumCents}) and (${t.priceVersion} is null or ${t.priceVersion}>0) and (${t.maximumCents}=0 or ${t.priceVersion} is not null) and ${t.tokensIn}>=0 and ${t.tokensOut}>=0`,
      ),
      check('agent_run_grant', grantBound(t.grantId, t.grantClient, t.grantKind)),
      check(
        'agent_run_proof',
        sql`(${t.proofHash} is null and ${t.proofGeneration} is null) or (${t.proofHash} is not null and ${t.proofHash} ~ '^[0-9a-f]{64}$' and ${t.proofGeneration} is not null and ${t.proofGeneration}>0)`,
      ),
    ],
  )
  .enableRLS()
export const agentRunEvents = jobs
  .table(
    'agent_run_event',
    {
      runId: uuid('run_id')
        .notNull()
        .references(() => agentRuns.id, { onDelete: 'cascade' }),
      seq: integer().notNull(),
      at: millis('at').notNull(),
      kind: text().notNull(),
      detail: jsonb().notNull(),
    },
    (t) => [
      primaryKey({ columns: [t.runId, t.seq] }),
      index('agent_run_event_age').on(t.at),
      check(
        'agent_run_event_bound',
        sql`${t.seq} between 1 and 500 and ${t.kind} in ('model','tool','note','policy') and jsonb_typeof(${t.detail})='object' and octet_length(${t.detail}::text)<=4096`,
      ),
    ],
  )
  .enableRLS()
export const taskWakes = jobs
  .table(
    'task_wake',
    {
      id: uuid().primaryKey(),
      organizationId: organization(),
      workspaceId: workspace(),
      packageId: uuid('package_id').$type<PackageId>(),
      targetAgent: uuid('target_agent')
        .notNull()
        .references(() => agents.id),
      byActor: text('by_actor').notNull(),
      reason: text().notNull(),
      note: text(),
      maximumCents: integer('maximum_cents'),
      requestedAt: millis('requested_at').notNull(),
      state: text().notNull().default('open'),
      runId: uuid('run_id').references(() => agentRuns.id),
      takenAt: millis('taken_at'),
      finishedAt: millis('finished_at'),
      startReason: text('start_reason').$type<AgentStartReason>(),
    },
    (t) => [
      check(
        'task_wake_start_reason',
        sql`${t.startReason} in (${sql.join(
          AgentStartReason.options.map((reason) => sql.raw(`'${reason}'`)),
          sql.raw(', '),
        )})`,
      ),
      foreignKey({
        name: 'task_wake_package',
        columns: [t.workspaceId, t.packageId],
        foreignColumns: [packages.workspaceId, packages.id],
      }).onDelete('cascade'),
      uniqueIndex('one_open_task_wake')
        .on(t.workspaceId, t.packageId, t.targetAgent)
        .where(sql`${t.state}='open' and ${t.packageId} is not null`),
      uniqueIndex('one_open_agent_wake')
        .on(t.targetAgent)
        .where(sql`${t.state}='open' and ${t.packageId} is null`),
      index('task_wake_open').on(t.state, t.requestedAt),
      check(
        'task_wake_bound',
        sql`${t.reason} in ('user_start_now','agent','schedule','handback') and ${t.state} in ('open','taken','done','cancelled') and length(${t.note})<=200 and ${t.maximumCents} between 0 and 1000000 and (${t.state}='open' or ${t.takenAt} is not null or ${t.state}='cancelled') and (${t.state} in ('done','cancelled'))=(${t.finishedAt} is not null) and ${actorRef(t.byActor)}`,
      ),
    ],
  )
  .enableRLS()
export const agentSales = billing
  .table(
    'agent_sale',
    {
      wakeId: uuid('wake_id')
        .primaryKey()
        .references(() => taskWakes.id, { onDelete: 'cascade' }),
      terms: jsonb().notNull(),
    },
    (t) => [
      check(
        'agent_sale_terms',
        sql`jsonb_typeof(${t.terms})='object' and octet_length(${t.terms}::text)<=8192`,
      ),
    ],
  )
  .enableRLS()
export const workDismissals = data
  .table(
    'work_dismissal',
    {
      workspaceId: workspace(),
      fingerprint: text().notNull(),
      // Kept without a foreign key: the lock outlives an erased package.
      packageId: uuid('package_id').$type<PackageId>().notNull(),
      code: text().notNull(),
      note: text(),
      actor: text().notNull(),
      at: millis('at').notNull(),
      until: millis('until'),
      source: text().notNull(),
      sourceNotifiedAt: millis('source_notified_at'),
      findingKey: text('finding_key'),
      revokedAt: millis('revoked_at'),
    },
    (t) => [
      primaryKey({ columns: [t.workspaceId, t.fingerprint] }),
      index('dismissed_finding')
        .on(t.workspaceId, t.findingKey)
        .where(sql`${t.findingKey} is not null and ${t.revokedAt} is null`),
      index('work_dismissal_due')
        .on(t.until)
        .where(sql`${t.code}='not_now' and ${t.revokedAt} is null`),
      check(
        'work_dismissal_bound',
        sql`${t.code} in ('not_relevant','already_done','wrong_finding','not_now') and (${t.code}='not_now')=(${t.until} is not null) and (${t.until} is null or ${t.until}=${t.at}+2592000000) and length(${t.note})<=500 and ${actorRef(t.actor)} and ${actorRef(t.source)} and (${t.sourceNotifiedAt} is null or ${t.code}='wrong_finding')`,
      ),
    ],
  )
  .enableRLS()
export const changeProposals = data
  .table(
    'change_proposal',
    {
      id: uuid().primaryKey(),
      workspaceId: workspace(),
      packageId: uuid('package_id').$type<PackageId>().notNull(),
      runId: uuid('run_id')
        .notNull()
        .references(() => agentRuns.id),
      source: text().notNull(),
      instruction: jsonb().notNull(),
      summary: text().notNull(),
      state: text().notNull(),
      approvedBy: text('approved_by'),
      approvedAt: millis('approved_at'),
      actor: text().notNull(),
      grantId: uuid('grant_id'),
      grantClient: text('grant_client'),
      grantKind: text('grant_kind'),
      briefVersion: integer('brief_version').notNull(),
      createdAt: millis('created_at').notNull(),
      supersededBy: uuid('superseded_by'),
    },
    (t) => [
      foreignKey({
        name: 'change_proposal_package',
        columns: [t.workspaceId, t.packageId],
        foreignColumns: [packages.workspaceId, packages.id],
      }).onDelete('cascade'),
      uniqueIndex('one_live_proposal')
        .on(t.workspaceId, t.packageId)
        .where(sql`${t.state} in ('ready','approved')`),
      check(
        'change_proposal_bound',
        sql`${t.source} in ('instruction','research','artifact','pull_request','implemented') and ${t.state} in ('ready','approved','returned','superseded','withdrawn') and jsonb_typeof(${t.instruction})='object' and octet_length(${t.instruction}::text)<=32768 and length(${t.summary})<=4000 and (${t.approvedBy} is null)=(${t.approvedAt} is null) and (${t.state}<>'approved' or ${t.approvedAt} is not null) and (${t.state}='superseded')=(${t.supersededBy} is not null) and ${t.briefVersion}>0 and ${actorRef(t.actor)}`,
      ),
      check('change_proposal_grant', grantBound(t.grantId, t.grantClient, t.grantKind)),
    ],
  )
  .enableRLS()
// A strategist's request to change the company profile. The confirmed profile
// itself stays the one document of the module "knowledge".
export const companyProposals = data
  .table(
    'company_proposal',
    {
      id: uuid().primaryKey(),
      workspaceId: workspace(),
      // Null: from a person or their own agent, not from a run here.
      runId: uuid('run_id').references(() => agentRuns.id, { onDelete: 'cascade' }),
      packageId: uuid('package_id').$type<PackageId>(),
      baseStamp: text('base_stamp'),
      body: jsonb().notNull(),
      state: text().notNull(),
      createdAt: millis('created_at').notNull(),
      decidedBy: text('decided_by'),
      decidedAt: millis('decided_at'),
      profileVersion: integer('profile_version'),
      note: text(),
    },
    (t) => [
      foreignKey({
        name: 'company_proposal_package',
        columns: [t.workspaceId, t.packageId],
        foreignColumns: [packages.workspaceId, packages.id],
      }).onDelete('cascade'),
      uniqueIndex('one_open_company_proposal')
        .on(t.workspaceId)
        .where(sql`${t.state}='open'`),
      index('company_proposal_recent').on(t.workspaceId, t.decidedAt.desc()),
      check(
        'company_proposal_bound',
        sql`${t.state} in ('open','accepted','rejected','superseded') and jsonb_typeof(${t.body})='object' and octet_length(${t.body}::text)<=32768 and (${t.state}='open')=(${t.decidedAt} is null) and (${t.state} in ('accepted','rejected'))=(${t.decidedBy} is not null) and (${t.state}='accepted')=(${t.profileVersion} is not null) and length(${t.note})<=1000`,
      ),
    ],
  )
  .enableRLS()
export const agentHolds = billing
  .table(
    'agent_hold',
    {
      runId: uuid('run_id')
        .notNull()
        .references(() => agentRuns.id, { onDelete: 'cascade' }),
      budget: uuid().notNull(),
      window: text().notNull(),
      amount: integer().notNull(),
      settled: boolean().notNull().default(false),
    },
    (t) => [
      primaryKey({ columns: [t.runId, t.budget] }),
      foreignKey({
        name: 'agent_hold_counter',
        columns: [t.budget, t.window],
        foreignColumns: [counters.budget, counters.window],
      }),
      check('agent_hold_amount', sql`${t.amount}>=0`),
    ],
  )
  .enableRLS()
export const impactMeasurements = data
  .table(
    'impact_measurement',
    {
      workspaceId: workspace(),
      packageId: uuid('package_id').$type<PackageId>().notNull(),
      source: text().notNull().default('manual'),
      // The page may differ from changedAt on and does differ from liveAt on.
      changedAt: millis('changed_at').notNull(),
      liveAt: millis('live_at').notNull(),
      pages: text().array().notNull(),
      before: jsonb(),
      after: jsonb(),
      // Delivered days per window. Unknown days are not counted.
      beforeDays: integer('before_days').notNull().default(0),
      afterDays: integer('after_days').notNull().default(0),
      context: jsonb(),
      dueAt: millis('due_at').notNull(),
      state: text().notNull(),
      reason: text(),
      terms: jsonb(),
      beforeReadAt: millis('before_read_at'),
      readAt: millis('read_at'),
      failure: text(),
      nextAt: millis('next_at'),
      lease: uuid(),
      leasedAt: millis('leased_at'),
      measuredAt: millis('measured_at'),
    },
    (t) => [
      primaryKey({ columns: [t.workspaceId, t.packageId] }),
      foreignKey({
        name: 'impact_measurement_package',
        columns: [t.workspaceId, t.packageId],
        foreignColumns: [packages.workspaceId, packages.id],
      }).onDelete('cascade'),
      index('impact_measurement_next')
        .on(t.nextAt)
        .where(sql`${t.state}='measuring'`),
      check(
        'impact_measurement_state',
        sql`${t.source} in ('github','manual') and ${t.changedAt}<=${t.liveAt} and ${t.liveAt}<${t.dueAt} and cardinality(${t.pages})<=50 and ${t.state} in ('measuring','done','not_measurable','ended') and (${t.state}='not_measurable')=(${t.reason} is not null) and (${t.reason} is null or ${t.reason} in ('no_pages','missing_days')) and (cardinality(${t.pages})>0 or ${t.state} in ('not_measurable','ended')) and (${t.state}='measuring')=(${t.measuredAt} is null) and (${t.state}='measuring')=(${t.nextAt} is not null) and (${t.lease} is null)=(${t.leasedAt} is null)`,
      ),
      check(
        'impact_measurement_values',
        sql`${t.beforeDays} between 0 and 28 and ${t.afterDays} between 0 and 28 and (${t.beforeDays}>0)=(${t.before} is not null) and (${t.afterDays}>0)=(${t.after} is not null) and (${t.state}<>'done' or (${t.beforeDays}=28 and ${t.afterDays}=28)) and (${t.terms} is null or (jsonb_typeof(${t.terms})='array' and jsonb_array_length(${t.terms})<=100))`,
      ),
    ],
  )
  .enableRLS()
// Writing MCP extension of one approved grant for "your own computer".
export const workProposers = app
  .table('work_proposer', {
    grantId: uuid('grant_id')
      .primaryKey()
      .references(() => grants.id, { onDelete: 'cascade' }),
    approvedBy: text('approved_by').notNull(),
    approvedAt: millis('approved_at').notNull(),
  })
  .enableRLS()

// Models for agents (agent-model-catalog.ts). One list, its test results and
// the operator's rules per installation. Only the selection belongs to an
// organization. The price of a run is written once and never changed.
export const agentModelCatalogs = app
  .table(
    'agent_model_catalog',
    {
      priceCheckAt: millis('price_check_at'),
      id: boolean().primaryKey().default(true),
      fetchedAt: millis('fetched_at').notNull(),
      value: jsonb().notNull(),
    },
    (t) => [
      check('single_agent_model_catalog', sql`${t.id}`),
      check(
        'agent_model_catalog_bound',
        sql`${t.fetchedAt}>0 and jsonb_typeof(${t.value})='object' and octet_length(${t.value}::text)<=2000000`,
      ),
    ],
  )
  .enableRLS()
export const agentModelProbes = app
  .table(
    'agent_model_probe',
    {
      release: text().primaryKey(),
      testedAt: millis('tested_at').notNull(),
      value: jsonb().notNull(),
    },
    (t) => [
      check(
        'agent_model_probe_bound',
        sql`length(${t.release}) between 1 and 100 and ${t.testedAt}>0 and jsonb_typeof(${t.value})='object' and octet_length(${t.value}::text)<=1000`,
      ),
    ],
  )
  .enableRLS()
export const agentModelRules = app
  .table(
    'agent_model_rules',
    {
      id: boolean().primaryKey().default(true),
      blocked: text()
        .array()
        .notNull()
        .default(sql`'{}'::text[]`),
      maximumRunCents: integer('maximum_run_cents'),
      byRole: jsonb('by_role'),
      allowStorage: boolean('allow_storage').notNull().default(true),
      revision: integer().notNull(),
      changedBy: text('changed_by').notNull(),
      changedAt: millis('changed_at').notNull(),
    },
    (t) => [
      check('single_agent_model_rules', sql`${t.id}`),
      check(
        'agent_model_rules_bound',
        sql`cardinality(${t.blocked})<=200 and ${t.maximumRunCents} between 1 and 100000 and ${t.revision}>0`,
      ),
    ],
  )
  .enableRLS()
export const agentModelSelections = app
  .table(
    'agent_model_selection',
    {
      organizationId: organization().primaryKey(),
      // Null follows every offered model.
      models: text().array(),
      // Those somebody chose although their operators store input.
      stored: text()
        .array()
        .notNull()
        .default(sql`'{}'::text[]`),
      revision: integer().notNull(),
      changedBy: text('changed_by').notNull(),
      changedAt: millis('changed_at').notNull(),
    },
    (t) => [
      check(
        'agent_model_selection_bound',
        sql`cardinality(${t.models}) between 1 and 20 and (${t.models} is null or ${t.stored}<@${t.models}) and cardinality(${t.stored})<=20 and ${t.revision}>0`,
      ),
    ],
  )
  .enableRLS()
export const agentRunPrices = jobs
  .table(
    'agent_run_price',
    {
      runId: uuid('run_id')
        .primaryKey()
        .references(() => agentRuns.id, { onDelete: 'cascade' }),
      proof: jsonb().notNull(),
    },
    (t) => [
      check(
        'agent_run_price_bound',
        sql`jsonb_typeof(${t.proof}->'price')='object' and ${t.proof}->>'hash' ~ '^[0-9a-f]{64}$' and octet_length(${t.proof}::text)<=4096`,
      ),
    ],
  )
  .enableRLS()
