import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { OrganizationId, PackageId } from '@crawlfoundry/contracts/access'
import { sample } from '@crawlfoundry/contracts/agent/actions'
import { AgentId, type AgentType } from '@crawlfoundry/contracts/agents'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { storeDocument } from '@crawlfoundry/core'
import { configureAgent } from '@crawlfoundry/core/agents'
import { claimWork, createTask, submitResult } from '@crawlfoundry/core/task-work'
import { removeTask } from '@crawlfoundry/core/tasks'
import { organizations } from '@crawlfoundry/database'
import type { PlainTexts, Prepared } from './prepared.ts'

const tasks = [
  [sample.task, 'Seite über Schuhpflege schreiben'],
  [sample.claimed, 'Titel der Schuhseiten verbessern'],
  [sample.held, 'Bilder verkleinern'],
  [sample.removable, 'Alte Aktion aus dem Menü nehmen'],
  [sample.spare, 'Fußzeile kürzen'],
  [sample.removed, 'Preisliste übersetzen'],
  [sample.live, 'Größentabelle ergänzen'],
] as const
const shoes = 'https://garten.example/schuhe'

// Open tasks, a removed one, a live one under measurement and two agents.
export async function prepare({ admin, app, owner, site, org }: Prepared) {
  for (const [id, goal] of tasks) {
    await admin.query(`ALTER TABLE data.work_package ALTER COLUMN id SET DEFAULT '${id}'`)
    const made = await createTask(app, owner, site, {
      from: 'free',
      task: { goal, rationale: 'Kunden fragen danach.', pages: [shoes] },
    })
    assert.equal(made.packageId, id)
  }
  await admin.query('ALTER TABLE data.work_package ALTER COLUMN id SET DEFAULT gen_random_uuid()')
  await removeTask(app, owner, site, PackageId.parse(sample.removed), {
    code: 'not_relevant',
    key: randomUUID(),
  })
  // The change of the live task went through the connected project.
  await admin.query(
    'INSERT INTO app.repository_installation(installation_id,organization_id) VALUES(23,$1)',
    [org],
  )
  await admin.query(
    `INSERT INTO app.repository_connection(workspace_id,organization_id,installation_id,repository_id,owner,repo,base_branch,root,access,enabled,revision)
     VALUES($1,$2,23,84,'studio','garten','main','web','pull_request',true,1)`,
    [site, org],
  )
  const live = PackageId.parse(sample.live)
  await claimWork(app, owner, site, live, { key: randomUUID(), minutes: 60 })
  const { proposalId } = await submitResult(app, owner, site, live, {
    kind: 'instruction',
    summary: 'Größentabelle in der Vorlage ergänzt.',
    briefVersion: 1,
    body: { steps: ['Vorlage ersetzen.'], pages: [{ url: shoes, before: '', after: 'Größentabelle' }] },
    key: randomUUID(),
  })
  const at = Date.now() - 86_400_000
  await admin.query(
    `INSERT INTO data.repository_publication(operation_key,workspace_id,proposal_id,proposal_digest,connection_revision,reviewer,
       access_stamp,ticket_hash,expires_at,base_sha,head_sha,diff_digest,state,pull_number,merge_commit,checked_at,merged_at)
     VALUES($1,$2,$3,$4,1,'user:reviewer','stamp',$4,$5,$6,$7,$4,'verified',7,$7,$5,$5)`,
    [randomUUID(), site, proposalId, '1'.repeat(64), at, 'a'.repeat(40), 'b'.repeat(40)],
  )
  await admin.query(
    `UPDATE data.work_package SET decision='applied',decided_at=$2,decided_by='user' WHERE id=$1`,
    [live, at],
  )
  await admin.query(
    `UPDATE data.change_proposal SET state='approved',approved_by='user:reviewer',approved_at=$2 WHERE id=$1`,
    [proposalId, at],
  )
  const team = OrganizationId.parse(org)
  const seen = await app.read(owner, (tx) => organizations.info(tx, team))
  assert.ok(seen)
  const manager = { ...owner, expectedAccess: seen.accessRevision }
  for (const [id, type] of [
    [sample.agent, 'technical_maker'],
    [sample.retired, 'reviewer'],
  ] satisfies [string, AgentType][])
    await configureAgent(app, manager, team, {
      agentId: AgentId.parse(id),
      type,
      workspaceId: site,
      name: null,
      instructions: '',
      workTypes: [],
      pace: 'weekly',
      state: 'paused',
      budgetCents: 500,
      model: { policy: 'auto' },
    })
  await storeDocument(app, owner, site, {
    id: DocumentId.parse(sample.document),
    version: null,
    title: 'Notiz zu Schuhen',
    maximumCents: 0,
    body: {
      kind: 'note',
      category: 'fact',
      chamber: 'client',
      content: 'Bitte die Anrede Sie verwenden.',
      origin: null,
      tags: [],
      reviewed: false,
    },
  })
  // Whoever claims the first task holds two more, with a link and a result of its own.
  await admin.query(`
    CREATE FUNCTION data.sample_claims() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
      SET search_path=pg_catalog,pg_temp AS $$
    DECLARE run jobs.agent_run:=NEW;
    BEGIN
      run.id:=gen_random_uuid(); run.request:=run.id; run.package_id:='${sample.claimed}';
      INSERT INTO jobs.agent_run VALUES(run.*);
      run.id:='${sample.run}'; run.request:=run.id; run.package_id:='${sample.held}';
      INSERT INTO jobs.agent_run VALUES(run.*);
      run.id:=gen_random_uuid(); run.request:=run.id; run.state:='completed'; run.charged_cents:=0;
      run.settled_at:=NEW.created_at; run.finished_at:=NEW.created_at; run.lease_until:=NULL;
      INSERT INTO jobs.agent_run VALUES(run.*);
      INSERT INTO data.change_proposal(id,workspace_id,package_id,run_id,source,instruction,summary,state,actor,grant_id,
        grant_client,grant_kind,brief_version,created_at)
      VALUES('${sample.result}',NEW.workspace_id,'${sample.held}',run.id,'instruction','{"steps":["Bilder ersetzen."],"pages":[]}',
        'Alle Bilder verkleinert.','ready',NEW.actor,NEW.grant_id,NEW.grant_client,NEW.grant_kind,1,NEW.created_at);
      INSERT INTO data.task_link(id,workspace_id,package_id,kind,target,actor,created_at)
      VALUES('${sample.link}',NEW.workspace_id,'${sample.claimed}','document',gen_random_uuid(),NEW.actor,NEW.created_at);
      RETURN NULL;
    END $$;
    CREATE TRIGGER sample_claims AFTER INSERT ON jobs.agent_run FOR EACH ROW
      WHEN (NEW.package_id='${sample.task}') EXECUTE FUNCTION data.sample_claims()`)
}

// Free texts of an answer that are not marked as untrusted, with the reason (untrusted.test.ts).
const file = {
  name: 'the file name this server builds',
  url: 'an address this server builds',
}
const order = (path: string) => ({
  // Words of other programs stand in proposed until a person confirms them (task_orders.sql).
  [path + 'goal']: 'words of people, or confirmed by a person',
  [path + 'acceptance']: 'words of people, or confirmed by a person',
  [path + 'constraints']: 'words of people, or confirmed by a person',
  [path + 'instructions.text']: 'words of people, or confirmed by a person',
})
export const plainTexts: PlainTexts = {
  'actions.task': order(''),
  'actions.claim': order('brief.'),
  'actions.tasks_export': file,
  'actions.impact_export': file,
  'actions.instruct': { text: 'the words this call sent' },
  'actions.agent_models': { 'items.name': 'an AI model this installation offers' },
}
