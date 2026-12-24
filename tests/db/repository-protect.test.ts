import assert from 'node:assert/strict'
import { createSecretKey, randomBytes } from 'node:crypto'
import { test } from 'node:test'
import type { RepositoryConnection } from '@crawlfoundry/contracts/repository'
import { repositoryService, type RepositoryIntegration } from '@crawlfoundry/core/repository'
import { setup } from '../setup.ts'

const never = () => Promise.reject(new Error('unexpected call'))
const forbidden = { code: 'forbidden' }

await test('only a manager of the connected website stores the secret for its previews', async () => {
  await using t = await setup()
  const { a, b, owner, editor, other } = t.fixture
  const kept: { connection: RepositoryConnection; secret: string | null }[] = []
  const integration: RepositoryIntegration = {
    approvalKey: createSecretKey(randomBytes(32)),
    grantInstallation: (_, actorId) =>
      Promise.resolve({ actorId, state: 'one time', userToken: 'private' }),
    previewOrigin: () => null,
    checkSite: never,
    protect(connection, secret) {
      kept.push({ connection, secret })
      return Promise.resolve()
    },
    forge: {
      verifyInstallation: () => Promise.resolve(),
      readVersion: () => Promise.resolve('1'.repeat(40)),
      readPull: never,
      inspectResult: never,
      readDeployment: never,
      readPreview: never,
      applyApproved: never,
      reconcile: never,
    },
  }
  const service = repositoryService(t.app, integration)
  const secret = 'b'.repeat(32)
  const protect = (revision: number, value: string | null = secret) =>
    ({ action: 'protect', revision, secret: value }) as const

  await assert.rejects(service.change(owner, a, protect(1)), { code: 'conflict' })
  const { connection, revision } = await service.change(owner, a, {
    action: 'connect',
    revision: 0,
    owner: 'studio',
    repo: 'site',
    installationId: 10,
    repositoryId: 11,
    baseBranch: 'main',
    root: '',
    access: 'pull_request',
  })
  await assert.rejects(service.change(editor, a, protect(revision)), forbidden)
  await assert.rejects(service.change(other, a, protect(revision)), { code: 'not_found' })
  await assert.rejects(service.change(owner, b, protect(revision)), { code: 'conflict' })
  await assert.rejects(service.change(owner, a, protect(revision + 1)), { code: 'conflict' })
  for (const value of ['short', 'a'.repeat(129), 'with space in the secret', 'x'.repeat(20) + '\r\n'])
    await assert.rejects(service.change(owner, a, protect(revision, value)))
  assert.deepEqual(kept, [])

  const saved = await service.change(owner, a, protect(revision))
  // The connection and with it every open approval stay valid.
  assert.deepEqual(saved, { workspaceId: a, revision, connection })
  await service.change(owner, a, protect(revision, null))
  assert.deepEqual(kept, [
    { connection, secret },
    { connection, secret: null },
  ])

  const { protect: removed, ...older } = integration
  assert.ok(removed)
  await assert.rejects(repositoryService(t.app, older).change(owner, a, protect(revision)), {
    code: 'unavailable',
  })
  const failing = { ...integration, protect: () => Promise.reject(new Error(secret)) }
  await assert.rejects(
    repositoryService(t.app, failing).change(owner, a, protect(revision)),
    (error: Error & { code?: string }) =>
      error.code === 'unavailable' && !JSON.stringify([error.message, error]).includes(secret),
  )
})
