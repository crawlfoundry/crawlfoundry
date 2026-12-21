import assert from 'node:assert/strict'
import { test } from 'node:test'
import { visibilityService } from '@crawlfoundry/core'
import { VisibilityAction } from '@crawlfoundry/contracts/visibility'
import { setup } from '../setup.ts'

await test('Explorer pages reach run 50, isolate sites and search literally', async () => {
  await using t = await setup()
  const { owner, a, b } = t.fixture
  const service = visibilityService(t.app)
  const signal = new AbortController().signal
  const results = JSON.stringify([
    {
      provider: 'local',
      label: 'Local',
      model: 'local',
      state: 'completed',
      response: 'Antwort',
      citations: [],
      sources: [],
      followUps: [],
      brands: [],
      mentioned: false,
      cited: false,
      maximumCents: 0,
      chargedCents: 0,
      actualUsd: null,
    },
  ])
  await t.admin.query(
    `INSERT INTO data.visibility_exploration
 (workspace_id,organization_id,customer_id,actor,request,prompt_text,brand,market,language,providers,maximum_cents,charged_cents,state,results,created_at)
 SELECT w.id,w.organization_id,w.customer_id,'test',gen_random_uuid(),'Frage '||n,'Test','DE','de','[]',0,0,'completed',$2,1000-n
 FROM app.workspace w CROSS JOIN generate_series(1,51) n WHERE w.id=$1`,
    [a, results],
  )
  const read = (page: number, search?: string, site = a) =>
    service.change(
      owner,
      site,
      VisibilityAction.parse({ action: 'explorer-status', page, search }),
      signal,
    )
  await assert.rejects(
    service.change(t.fixture.other, a, { action: 'explorer-status', page: 3 }, signal),
    { code: 'not_found' },
  )
  const legacy = await service.change(owner, a, { action: 'explorer-status' }, signal)
  assert.equal(legacy?.explorationTotal, undefined)
  assert.equal(legacy?.explorations?.length, 20)
  const first = await read(1)
  assert.equal(first?.explorations?.length, 20)
  assert.equal(first?.explorationTotal, 51)
  const third = await read(3)
  assert.equal(third?.explorations?.length, 11)
  assert.equal(third?.explorations?.[9]?.text, 'Frage 50')
  assert.equal((await read(1, 'FRAGE 50'))?.explorations?.[0]?.id, third?.explorations?.[9]?.id)
  assert.equal((await read(1, '%'))?.explorationTotal, 0)
  assert.equal((await read(1, 'Frage', b))?.explorationTotal, 0)
  assert.equal(VisibilityAction.safeParse({ action: 'explorer-status', page: 0 }).success, false)
})
