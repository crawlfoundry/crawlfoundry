import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import type { Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import {
  githubClient,
  githubRuntime as applicationRuntime,
  type GithubRuntime,
} from '../apps/server/src/github-runtime.ts'
import { githubBroker, githubServer } from '../apps/server/src/github-broker.ts'
import type { Exchange } from '../apps/server/src/github-runtime-http.ts'
export async function githubRuntime(
  t: TestContext,
  ctx: { origin: string; epoch: string; connectionKey: Buffer },
  env: NodeJS.ProcessEnv,
  send: Exchange,
): Promise<GithubRuntime | undefined> {
  if (!env.CF_GITHUB_APP) return applicationRuntime(ctx, env)
  const server = githubServer(await githubBroker({ origin: ctx.origin, epoch: ctx.epoch }, env, send))
  return githubClient(ctx, await listen(t, server))
}
export async function listen(t: TestContext, server: Server) {
  const path =
    process.platform === 'win32'
      ? String.raw`\\.\pipe\cf-gh-${randomUUID()}`
      : join(tmpdir(), 'cf-gh-' + randomUUID() + '.sock')
  server.listen(path)
  await once(server, 'listening')
  t.after(() => server.close())
  return path
}

export async function mounted(t: TestContext, config: unknown) {
  const dir = await mkdtemp(join(tmpdir(), 'cf-gh-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(join(dir, 'github-app'), JSON.stringify(config), { mode: 0o400 })
  return { CF_GITHUB_APP: '1', CF_SECRET_DIR: dir }
}
