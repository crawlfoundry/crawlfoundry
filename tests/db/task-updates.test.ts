import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout } from 'node:timers/promises'
import { updateService } from '@crawlfoundry/core'
import {
  askQuestion,
  claimWork,
  createTask,
  linkGapTask,
  reportWork,
  submitResult,
} from '@crawlfoundry/core/task-work'
import { addInstruction } from '@crawlfoundry/core/tasks'
import { setup } from '../setup.ts'

// The work of one's own agent in the news and the open approvals of an organization.
await test('questions and results of an own agent are news and wait for a person', async () => {
  await using t = await setup()
  const { a, org, owner, editor, reader } = t.fixture
  const service = updateService(t.app, 0)
  const key = randomUUID
  let cursor = (await service.events(owner, org)).cursor
  const news = async () => {
    await setTimeout(5)
    const page = await service.events(owner, org, { cursor, kinds: ['task'] })
    cursor = page.cursor
    return page.items.map((item) => item.kind === 'task' && [item.step, item.summary])
  }
  const waiting = async (who = owner) =>
    (await service.approvals(who, org, { kinds: ['result'] })).items.map((item) => [
      item.title,
      item.taskId,
      item.decides,
    ])

  const gap = { domain: 'magazin.example', reason: 'Links to three rivals' }
  const { packageId } = await createTask(t.app, editor, a, linkGapTask(gap, 'en'))
  await claimWork(t.app, editor, a, packageId, { key: key() })
  await reportWork(t.app, editor, a, packageId, { note: 'Read the magazine', key: key() })
  assert.deepEqual(await waiting(), [])
  const question = 'Whom may I name as contact?'
  const { seq } = await askQuestion(t.app, editor, a, packageId, { question, key: key() })
  assert.ok(seq)
  assert.deepEqual(await waiting(), [[question, packageId, true]])
  assert.deepEqual(await waiting(reader), [[question, packageId, false]])
  assert.deepEqual((await news()).slice(-2), [
    ['noted', 'Read the magazine'],
    ['asked', question],
  ])

  await addInstruction(t.app, owner, a, packageId, { text: 'Me', key: key(), replyTo: seq })
  assert.deepEqual(await waiting(), [])
  const summary = 'Mail to the editors'
  await submitResult(t.app, editor, a, packageId, {
    kind: 'instruction',
    summary,
    briefVersion: 2,
    body: { steps: ['Send the mail'], pages: [] },
    key: key(),
  })
  assert.deepEqual(await waiting(), [[summary, packageId, true]])
  assert.deepEqual(await news(), [
    ['answered', 'Me'],
    ['submitted', summary],
  ])
})
