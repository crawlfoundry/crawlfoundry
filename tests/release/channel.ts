import assert from 'node:assert/strict'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import type { StableIndex } from '../../deploy/update-index.ts'

type Lab = { index: StableIndex; previous: string; directory: string }
type Runner = (args: string[], status: number, env: NodeJS.ProcessEnv) => string | Promise<string>

// Use the predecessor's installed CLI throughout preview and admission.
// The signed target controller takes over only inside apply-channel.
export async function channelRequest({ index, previous, directory }: Lab, archive: string, run: Runner) {
  const { automation, sequence, version } = index
  const automatic = automation !== 'manual'
  const offer = ['--source', directory, '--offline']
  const apply = ['apply-channel', ...offer, '--archive', archive]
  // First establish a verified recovery point. The upgrade must independently
  // take and restore a second copy while the source is drained.
  mkdirSync(dirname(archive), { mode: 0o700, recursive: true })
  const baseline = join(dirname(archive), 'verified.cfb')
  for (const action of ['backup', 'verify-backup']) await run([action, '--archive', baseline], 0, {})
  const offset = (minutes: number) => new Date(Date.now() + minutes * 60000).toISOString().slice(11, 16)
  const env = { CF_UPDATE_POLICY: automation, CF_UPDATE_WINDOW_UTC: offset(-5) + '-' + offset(720) }
  const check = async (args: string[], status: number, settings = env) =>
    JSON.parse(await run(args, status, settings)) as unknown
  z.object({
    status: z.literal('available'),
    current: z.literal(previous),
    target: z.literal(version),
    sequence: z.literal(sequence),
    automation: z.literal(automation),
    matchesPolicy: z.literal(automatic),
    backup: z.literal('verified'),
  }).parse(await check(['check-channel', ...offer], 0))
  z.object({ status: z.literal('deferred') }).parse(
    await check([...apply, '--automatic'], 2, { ...env, CF_UPDATE_WINDOW_UTC: '' }),
  )
  assert.equal(existsSync(archive), false)
  const authorize = automatic ? ['--automatic'] : ['--confirm', '--sequence', String(sequence)]
  return { args: [...apply, ...authorize], env }
}

export async function exerciseChannel(lab: Lab, archive: string, run: Runner) {
  const { args, env } = await channelRequest(lab, archive, run)
  const { sequence, version, schema } = lab.index
  z.object({
    status: z.literal('installed'),
    sequence: z.literal(sequence),
    from: z.literal(lab.previous),
    version: z.literal(version),
    schema: z.literal(schema),
    archive: z.literal(archive),
  }).parse(JSON.parse(await run(args, 0, env)))
  assert.ok(statSync(archive).size > 0)
}
