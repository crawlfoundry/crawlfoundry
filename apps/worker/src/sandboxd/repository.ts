import { RepositoryPermit, RepositorySnapshot } from '@crawlfoundry/contracts/repository-source'
import { SandboxStopped, type SandboxResult } from '@crawlfoundry/core/agent-sandbox'
import type { RepositorySource } from '@crawlfoundry/core/repository-read'
import type { agents } from '@crawlfoundry/database'
import { jobDigest, type Snapshot } from './protocol.ts'

// No repository reference comes from the model. Bind the exact approval,
// assignment, immutable commit and ordered path list before and after each read.
export async function withRepository(
  source: RepositorySource | undefined,
  lease: agents.Lease,
  signal: AbortSignal,
  execute: (snapshot: Snapshot | undefined, live: AbortSignal) => Promise<SandboxResult>,
  recordCheck?: (permit: RepositoryPermit, verdict: 'pass' | 'fail') => Promise<boolean>,
) {
  signal.throwIfAborted()
  const authorization = await source?.authorize(lease, signal)
  signal.throwIfAborted()
  if (!source || !authorization) {
    if (recordCheck) throw new SandboxStopped()
    return execute(undefined, signal)
  }
  const permit = RepositoryPermit.parse(authorization)
  if (
    permit.runId !== lease.runId ||
    permit.generation !== lease.generation ||
    permit.expiresAt <= Date.now()
  )
    throw new SandboxStopped()
  const binding = jobDigest(permit)
  const revoked = new AbortController()
  const live = AbortSignal.any([
    signal,
    revoked.signal,
    AbortSignal.timeout(Math.max(0, Math.min(20_000, permit.expiresAt - Date.now()))),
  ])
  const recheck = async () => {
    if (live.aborted || permit.expiresAt <= Date.now()) throw new SandboxStopped()
    const current = await source.authorize(lease, live)
    if (
      live.aborted ||
      permit.expiresAt <= Date.now() ||
      !current ||
      jobDigest(RepositoryPermit.parse(current)) !== binding
    )
      throw new SandboxStopped()
  }
  let checking: Promise<void> | undefined
  const monitor = setInterval(() => {
    checking ??= recheck()
      .catch(() => revoked.abort())
      .finally(() => {
        checking = undefined
      })
  }, 500)
  let result: SandboxResult
  try {
    const snapshot = RepositorySnapshot.parse(await source.read(permit, live))
    if (jobDigest(snapshot.permit) !== binding) throw new SandboxStopped()
    await recheck()
    result = await execute({ binding, files: snapshot.files }, live)
  } catch (error) {
    if (live.aborted) throw new SandboxStopped()
    throw error
  } finally {
    clearInterval(monitor)
    await checking
  }
  await recheck()
  if (recordCheck) {
    if (
      result.status !== 'ok' ||
      (result.output !== 'pass' && result.output !== 'fail') ||
      !(await recordCheck(permit, result.output))
    )
      throw new SandboxStopped()
  }
  return result
}
