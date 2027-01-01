import assert from 'node:assert/strict'
import { createSecretKey, generateKeyPairSync, randomBytes, randomUUID, verify } from 'node:crypto'
import { test } from 'node:test'
import {
  createGithubForge,
  createGithubState,
  GithubChange,
  sealGithubQuarantine,
  type GithubQuarantine,
  type GithubConnection,
  type ApprovedChange,
} from '../../packages/core/src/github-forge.ts'

const connection: GithubConnection = {
  organizationId: randomUUID(),
  workspaceId: randomUUID(),
  revision: 2,
  owner: 'demo',
  repo: 'site',
  baseBranch: 'main',
  root: 'web',
  installationId: 23,
  repositoryId: 45,
  access: 'merge',
}
const stateKey = createSecretKey(randomBytes(32))
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const runId = randomUUID(),
  branch = 'cf/' + runId
const now = 1_800_000_000_000
// IDs independently calculated with git hash-object --stdin for the two
// blobs, the web/ trees, the root trees and the single-child commit.
const base = '1'.repeat(40),
  head = '66ae5b26c5741ea82516e68d19757593f2315c15',
  merged = '3'.repeat(40),
  other = '4'.repeat(40)
const original = '04149174f46a331e5685ee5132e48df4fbdd417f',
  changed = '707805def42461cd07195a5c1a37a24aec6e0bb7'
const oldBlob = '489ce0f857e7634a0eb9f328265a3e91fad49f61',
  newBlob = '3e5126c4e761fd09582fc517918a1601b218dff0'
const path = 'web/page.tsx'
const repository = { id: 45, full_name: 'demo/site', permissions: { admin: true } }
const appInstallation = {
  id: 23,
  app_id: 78,
  account: { login: 'demo' },
  suspended_at: null,
  repository_selection: 'selected',
  permissions: {
    metadata: 'read',
    contents: 'write',
    pull_requests: 'write',
    deployments: 'read',
    checks: 'read',
    statuses: 'read',
  },
}
const allow = () => Promise.resolve(true)
type ResponseOverride = (path: string, data: unknown) => unknown
function fixture(override: ResponseOverride = (_, x) => x, quarantine?: GithubQuarantine) {
  let published = !quarantine
  let pullState: 'absent' | 'draft' | 'ready' | 'merged' = 'absent'
  let body = ''
  const calls: string[] = []
  const writes: { path: string; method: string; body: unknown }[] = []
  const grants: { repository_ids: number[]; permissions: Record<string, string> }[] = []
  const jwts: string[] = []
  function git(pathname: string) {
    if (pathname === '/git/matching-refs/heads/' + branch)
      return published ? [{ ref: 'refs/heads/' + branch }] : []
    if (pathname === '/git/trees') return { sha: changed }
    if (pathname === '/git/commits') return { sha: head }
    if (pathname === '/git/refs') {
      published = true
      return { ref: 'refs/heads/' + branch, object: { type: 'commit', sha: head } }
    }
    if (pathname.startsWith('/git/ref/heads/')) {
      const ref = pathname.slice('/git/ref/heads/'.length)
      if (ref === branch && !published) throw new Error('Missing ref')
      return { ref: 'refs/heads/' + ref, object: { type: 'commit', sha: ref === 'main' ? base : head } }
    }
    const sha = pathname.split('/').at(-1)
    if (pathname.startsWith('/git/commits/'))
      return {
        sha,
        tree: { sha: sha === base ? original : changed },
        parents: sha === merged ? [{ sha: base }, { sha: head }] : [{ sha: base }],
      }
    if (pathname.startsWith('/git/trees/'))
      return {
        sha,
        truncated: false,
        tree: [
          {
            path: 'web',
            type: 'tree',
            mode: '040000',
            sha:
              sha === original
                ? '2d216198f1c856e8527658bdd061b70aa2f4d039'
                : '13817cb08de4ecf255cab56e12576c70e4c7b0d3',
          },
          { path, sha: sha === original ? oldBlob : newBlob, mode: '100644', type: 'blob', size: 3 },
        ],
      }
    if (pathname.startsWith('/git/blobs/'))
      return {
        sha,
        encoding: 'base64',
        size: 3,
        content: Buffer.from(sha === oldBlob ? 'old' : 'new').toString('base64'),
      }
    throw new Error('Unplanned Git request')
  }
  function response(url: URL, pathname: string, payload: unknown) {
    switch (pathname) {
      case '/repos/demo/site':
        return {
          ...repository,
          allow_merge_commit: true,
          allow_squash_merge: true,
          allow_rebase_merge: true,
        }
      case '/branches/main':
        return { name: 'main', commit: { sha: base }, protected: false }
      case '/rules/branches/main':
        return []
      case '/user/installations':
        return { installations: [appInstallation] }
      case '/user/installations/23/repositories':
        return { total_count: 1, repositories: [repository] }
      case '/app/installations/23':
        return appInstallation
      case '/app/installations/23/access_tokens': {
        const grant = payload as (typeof grants)[number]
        grants.push(grant)
        return {
          token: 'simulated',
          expires_at: new Date(now + 3599000).toISOString(),
          permissions: grant.permissions,
          repositories: [repository],
          repository_selection: 'selected',
        }
      }
      case '/commits/' + head + '/check-runs':
        return {
          total_count: 1,
          check_runs: [{ head_sha: head, status: 'completed', conclusion: 'success' }],
        }
      case '/commits/' + head + '/status':
        return { sha: head, total_count: 1, state: 'success', statuses: [{ state: 'success' }] }
      case '/deployments':
        return [
          {
            id: 65,
            sha: url.searchParams.get('sha'),
            environment: url.searchParams.get('sha') === merged ? 'Production' : 'Preview',
            production_environment: url.searchParams.get('sha') === merged,
          },
        ]
      case '/deployments/65/statuses':
        return [{ state: 'success', environment: 'Preview', environment_url: 'https://demo.example/' }]
      case '/pulls':
        if (payload) {
          body = (payload as { body: string }).body
          pullState = 'draft'
          return { number: 42 }
        }
        return pullState === 'absent' ? [] : [{ number: 42 }]
      case '/pulls/42':
        return {
          number: 42,
          node_id: 'node',
          body,
          user: { id: 99 },
          merged: pullState === 'merged',
          merged_by: pullState === 'merged' ? { id: 99 } : null,
          mergeable: pullState === 'ready',
          mergeable_state: pullState === 'ready' ? 'clean' : 'draft',
          draft: pullState === 'draft',
          state: pullState === 'merged' ? 'closed' : 'open',
          head: { repo: repository, ref: branch, sha: head },
          base: { repo: repository, ref: 'main', sha: base },
          merge_commit_sha: pullState === 'merged' ? merged : null,
        }
      case '/graphql':
        if ((payload as { query: string }).query.startsWith('query ')) {
          const ref = {
            target: { oid: base },
            branchProtectionRule: { requiresLinearHistory: true, lockBranch: false },
          }
          return { data: { repository: { databaseId: 45, ref } } }
        }
        pullState = 'ready'
        return {}
      case '/pulls/42/merge':
        pullState = 'merged'
        return { merged: true, sha: merged }
      default:
        return git(pathname)
    }
  }
  const forge = createGithubForge({
    ...(quarantine ? { quarantine } : {}),
    appId: 78,
    botId: 99,
    stateKey,
    privateKey: () => Promise.resolve(privateKey),
    now: () => now,
    async transport(request) {
      const url = new URL(request.url)
      if (url.origin !== 'https://api.github.com' || request.redirect !== 'error')
        throw new Error('Unplanned destination')
      const pathname = url.pathname.replace(/^\/repos\/demo\/site\//, '/')
      calls.push(pathname)
      if (pathname.startsWith('/app/')) jwts.push(request.headers.get('authorization')?.slice(7) ?? '')
      const payload: unknown = request.body ? await request.json() : undefined
      const read = pathname === '/graphql' && (payload as { query: string }).query.startsWith('query ')
      if (payload && !pathname.startsWith('/app/') && !read)
        writes.push({ path: pathname, method: request.method, body: payload })
      const answer = override(pathname, response(url, pathname, payload))
      return answer instanceof Response ? answer : Response.json(answer)
    },
  })
  async function proposal(): Promise<ApprovedChange> {
    const { diffDigest, mergePolicy } = await forge.inspectResult(connection, runId)
    assert.ok(mergePolicy === 'merge' || mergePolicy === 'squash' || mergePolicy === 'rebase')
    return {
      mergeMethod: mergePolicy,
      base,
      head,
      runId,
      diffDigest,
      expiresAt: now + 60_000,
      operationKey: randomUUID(),
      action: 'draft',
    }
  }
  async function draft(): Promise<ApprovedChange> {
    const change = await proposal()
    assert.deepEqual(await forge.applyApproved(connection, change, allow), {
      status: 'applied',
      pullNumber: 42,
      mergeCommit: null,
    })
    return { ...change, action: 'merge', pullNumber: 42 }
  }
  return { forge, calls, writes, grants, jwts, proposal, draft }
}

await test('installation checks the signed actor, scope, revision, app, selected repository and short-lived JWT', async () => {
  const { forge, calls, jwts } = fixture()
  const grant = {
    actorId: 'alice',
    state: createGithubState(stateKey, connection, 'alice', now),
    userToken: 'simulated',
  }
  for (const altered of [
    { ...connection, workspaceId: randomUUID() },
    { ...connection, revision: 1 },
    { ...connection, repositoryId: 46 },
  ]) {
    await assert.rejects(forge.verifyInstallation(altered, grant))
  }
  await assert.rejects(forge.verifyInstallation(connection, { ...grant, actorId: 'bob' }))
  await assert.rejects(
    forge.verifyInstallation(connection, {
      ...grant,
      state: createGithubState(stateKey, connection, 'alice', now - 600000),
    }),
  )
  assert.equal(calls.length, 0)
  await forge.verifyInstallation(connection, grant)
  assert.deepEqual(calls, [
    '/user/installations',
    '/user/installations/23/repositories',
    '/app/installations/23',
    '/app/installations/23/access_tokens',
  ])
  for (const selection of ['selected', 'all']) {
    const many = fixture((path, data) => {
      if (path === '/app/installations/23')
        return { ...appInstallation, repository_selection: selection }
      if (path === '/user/installations/23/repositories')
        return { total_count: 2, repositories: [{ id: 46, full_name: 'demo/shop' }, repository] }
      return data
    })
    await many.forge.verifyInstallation(connection, grant)
    assert.deepEqual(many.grants, [{ repository_ids: [45], permissions: { contents: 'read' } }])
  }
  for (const jwt of jwts) {
    const [alg, claims, sig] = jwt.split('.')
    assert.ok(alg && claims && sig)
    assert.ok(
      verify('RSA-SHA256', Buffer.from(alg + '.' + claims), publicKey, Buffer.from(sig, 'base64url')),
    )
    assert.deepEqual(JSON.parse(Buffer.from(claims, 'base64url').toString()), {
      iss: '78',
      iat: now / 1000 - 60,
      exp: now / 1000 + 480,
    })
  }
  for (const [route, result] of [
    ['/user/installations', { installations: [] }],
    [
      '/user/installations/23/repositories',
      { total_count: 1, repositories: [{ ...repository, id: 46 }] },
    ],
    ['/user/installations/23/repositories', { total_count: 2, repositories: [repository, repository] }],
    [
      '/user/installations/23/repositories',
      { total_count: 1, repositories: [{ ...repository, permissions: { admin: false } }] },
    ],
    ['/user/installations/23/repositories', { total_count: 2, repositories: [repository] }],
    ['/app/installations/23', { ...appInstallation, suspended_at: 'yesterday' }],
    ['/app/installations/23', { ...appInstallation, permissions: { workflows: 'write' } }],
  ] as const) {
    const denied = fixture((p, data) => (p === route ? result : data))
    await assert.rejects(denied.forge.verifyInstallation(connection, grant))
    assert.equal(denied.grants.length, 0)
  }
})

await test('an oversized grant, expired token, or extra repository is refused before reading any file', async () => {
  for (const bad of [
    { permissions: { contents: 'write' } },
    { expires_at: new Date(now + 3600001).toISOString() },
    { expires_at: new Date(now).toISOString() },
    { repository_selection: 'all' },
    { repositories: [repository, repository] },
    { repositories: [{ ...repository, id: 46 }] },
  ]) {
    const f = fixture((p, data) => (p.endsWith('/access_tokens') ? Object.assign({}, data, bad) : data))
    await assert.rejects(f.forge.readVersion(connection))
    assert.equal(f.calls.length, 2)
  }
})

await test('read-only sandbox source uses a frozen base before and after the read, with abort and root checks', async () => {
  const c = { ...connection, access: 'read' } as const
  const { forge, grants, calls } = fixture()
  await assert.rejects(forge.readFiles(c, base, [path], AbortSignal.abort()))
  assert.equal(calls.length, 0)
  assert.equal(await forge.readVersion(c), base)
  assert.deepEqual(await forge.readFiles(c, base, [path]), [
    { path, type: 'blob', mode: '100644', content: 'old' },
  ])
  await assert.rejects(forge.readFiles(c, base, ['web2/page.tsx']))
  await assert.rejects(forge.readFiles(c, head, [path]))
  assert.deepEqual(grants[1], { repository_ids: [45], permissions: { contents: 'read' } })
  let refReads = 0
  const moved = fixture((p, data) =>
    p.endsWith('/main') && ++refReads === 2
      ? { ref: 'refs/heads/main', object: { type: 'commit', sha: other } }
      : data,
  )
  await assert.rejects(moved.forge.readFiles(c, base, [path]))
})

await test('project hints stay inside the root and never give agents access to tooling', async () => {
  const hint = async (paths: string[], manifest = '{}', mode = '100644') => {
    const f = fixture((p, data) => {
      if (p.endsWith(original))
        return {
          sha: original,
          truncated: false,
          tree: paths.map((path) => ({ path, mode, type: 'blob', size: manifest.length, sha: oldBlob })),
        }
      if (p.endsWith(oldBlob))
        return {
          sha: oldBlob,
          size: manifest.length,
          encoding: 'base64',
          content: Buffer.from(manifest).toString('base64'),
        }
      return data
    })
    const found = await f.forge.detectProject!(connection)
    assert.deepEqual(f.writes, [])
    assert.ok(f.calls.filter((p) => p.startsWith('/git/blobs/')).length <= 1)
    assert.deepEqual(f.grants[0], { repository_ids: [45], permissions: { contents: 'read' } })
    return found
  }
  assert.deepEqual(await hint(['web/package.json'], '{"dependencies":{"next":"15"}}'), {
    kind: 'Next.js',
    file: 'web/package.json',
  })
  assert.deepEqual(await hint(['web/astro.config.mjs', 'web2/next.config.js']), {
    kind: 'Astro',
    file: 'web/astro.config.mjs',
  })
  assert.equal((await hint(['web/wp-blog-header.php']))?.kind, 'WordPress')
  assert.equal((await hint(['web/index.html']))?.kind, 'HTML')
  assert.equal(await hint(['web/next.config.js', 'web/nuxt.config.ts']), null)
  assert.equal(await hint(['web/package.json'], 'x'.repeat(16_385)), null)
  assert.equal(await hint(['web/index.html'], '{}', '120000'), null)
  await assert.rejects(fixture().forge.readFiles(connection, base, ['web/package.json']))
})

await test('the complete patch excludes out-of-root, hidden, build, sensitive, binary, executable, symbolic and truncated input', async () => {
  for (const entry of [
    { path: 'web2/x.ts' },
    { path: 'web/.env.ts' },
    { path: 'web/ci.js' },
    { path: '.github/workflows/x.yml' },
    { path: 'web/secret.ts' },
    { path: 'web/package-lock.json' },
    { mode: '100755' },
    { mode: '120000' },
    { type: 'commit', mode: '160000' },
    { size: 65536 },
  ]) {
    const f = fixture((p, data) =>
      p.endsWith(changed)
        ? {
            sha: changed,
            truncated: false,
            tree: [{ path, type: 'blob', mode: '100644', sha: head, size: 3, ...entry }],
          }
        : data,
    )
    await assert.rejects(f.proposal())
  }
  for (const [route, bad] of [
    ['/git/trees/' + original, { truncated: true }],
    ['/git/commits/' + head, { parents: [{ sha: other }] }],
    ['/git/blobs/' + newBlob, { content: 'AAAA' }],
  ] as const) {
    await assert.rejects(
      fixture((p, data) => (p === route ? Object.assign({}, data, bad) : data)).proposal(),
    )
  }
})

await test('preview and production require matching deployments, never navigate to the URL', async () => {
  const { forge, calls } = fixture()
  assert.deepEqual(await forge.readPreview(connection, head), {
    head,
    deploymentId: 65,
    url: 'https://demo.example/',
  })
  assert.equal(await forge.readDeployment(connection, merged), null)
  const production = fixture((p, data) =>
    p.endsWith('/statuses')
      ? [{ state: 'success', environment: 'Production', environment_url: 'https://site.example/' }]
      : data,
  )
  assert.deepEqual(await production.forge.readDeployment(connection, merged), {
    head: merged,
    deploymentId: 65,
    url: 'https://site.example/',
  })
  assert.equal(calls.length, 8)
})

await test('draft, ready and merge bind the reviewed SHA and mint narrow credentials at every step', async () => {
  const f = fixture()
  const approved = await f.draft()
  let checks = 0
  assert.deepEqual(
    await f.forge.applyApproved(connection, approved, () => Promise.resolve(++checks <= 2)),
    { status: 'applied', pullNumber: 42, mergeCommit: merged },
  )
  assert.equal(checks, 2)
  assert.deepEqual(
    f.writes.map((w) => w.path),
    ['/pulls', '/graphql', '/pulls/42/merge'],
  )
  assert.deepEqual(f.writes[2]?.body, { sha: head, merge_method: 'merge' })
  assert.equal((f.writes[0]?.body as { draft: boolean }).draft, true)
  assert.equal((f.writes[0]?.body as { head: string }).head, branch)
  assert.equal(JSON.stringify(f.writes).includes(approved.operationKey), false)
  assert.deepEqual(
    f.grants.filter((g) => Object.values(g.permissions).includes('write')),
    ['pull_requests', 'pull_requests', 'contents'].map((key) => ({
      repository_ids: [45],
      permissions: { [key]: 'write' },
    })),
  )
})

await test('project and branch select one method and a lost reply needs the exact rewritten tree and base', async () => {
  for (const mode of ['squash', 'rebase', 'classic', 'rules']) {
    let wrong = ''
    const f = fixture((p, data) => {
      if (p === '/repos/demo/site' && (mode === 'squash' || mode === 'rebase'))
        return {
          ...repository,
          allow_merge_commit: false,
          allow_squash_merge: mode === 'squash',
          allow_rebase_merge: mode === 'rebase',
        }
      if (p === '/branches/main' && (mode === 'classic' || mode === 'rules'))
        return Object.assign({}, data, { protected: true })
      if (p === '/rules/branches/main' && mode === 'rules')
        return [{ type: 'pull_request', parameters: { allowed_merge_methods: ['rebase'] } }]
      if (p.endsWith('/merge')) throw new Error('lost')
      if (p === '/pulls/42' && wrong === 'actor')
        return Object.assign({}, data, { merged_by: { id: 98 } })
      if (p === '/pulls/42' && wrong === 'open') return Object.assign({}, data, { state: 'open' })
      if (p.endsWith(merged))
        return {
          sha: merged,
          parents: [{ sha: wrong === 'base' ? other : base }],
          tree: { sha: wrong === 'tree' ? other : changed },
        }
      return data
    })
    const approved = await f.draft()
    const method = mode === 'classic' || mode === 'squash' ? 'squash' : 'rebase'
    assert.equal(approved.mergeMethod, method)
    const receipt = { status: 'applied', pullNumber: 42, mergeCommit: merged }
    assert.deepEqual(await f.forge.applyApproved(connection, approved, allow), receipt)
    assert.deepEqual(f.writes[2]?.body, { sha: head, merge_method: method })
    assert.deepEqual(await f.forge.reconcile(connection, approved), receipt)
    const foreign = { ...approved, runId: randomUUID() }
    assert.equal((await f.forge.reconcile(connection, foreign)).status, 'acceptance_unknown')
    for (wrong of ['tree', 'base', 'open', 'actor']) {
      assert.equal((await f.forge.reconcile(connection, approved)).status, 'acceptance_unknown')
      const read = () => f.forge.readPull(connection, runId, 42)
      if (wrong === 'actor') assert.equal((await read())?.mergeCommit, merged)
      else await assert.rejects(read())
    }
    assert.equal(f.writes.length, 3)
  }
})

await test('missing rights, no method, merge queues and new protection stop the write', async () => {
  for (const reason of ['read', 'none', 'queue', 'blocked', 'changed']) {
    let ready = false
    const f = fixture((p, data) => {
      if (p === '/graphql' && !(data as { data?: unknown }).data) ready = true
      if (p === '/branches/main' && (reason === 'queue' || reason === 'read'))
        return Object.assign({}, data, { protected: true })
      if (p === '/rules/branches/main')
        return reason === 'read' ? new Response('{}', { status: 403 }) : [{ type: 'merge_queue' }]
      if (p === '/repos/demo/site' && (reason === 'none' || (ready && reason === 'changed')))
        return {
          ...repository,
          allow_merge_commit: false,
          allow_squash_merge: ready,
          allow_rebase_merge: false,
        }
      if (p === '/pulls/42' && ready && reason === 'blocked')
        return Object.assign({}, data, { mergeable_state: 'blocked' })
      return data
    })
    if (reason === 'changed' || reason === 'blocked') {
      const result = await f.forge.applyApproved(connection, await f.draft(), allow)
      assert.equal(result.reason, 'merge_restricted')
      assert.deepEqual(
        f.writes.map((w) => w.path),
        ['/pulls', '/graphql'],
      )
    } else {
      const result = await f.forge.inspectResult(connection, runId)
      assert.equal(result.mergePolicy, reason === 'read' ? 'merge_unreadable' : 'merge_restricted')
      assert.equal(f.writes.length, 0)
    }
  }
})

await test('branch rules change or become unreadable after the draft is marked ready', async () => {
  for (const reason of ['merge_restricted', 'merge_unreadable']) {
    let ready = false
    const f = fixture((p, data) => {
      if (p === '/branches/main') return Object.assign({}, data, { protected: true })
      if (p === '/graphql' && !(data as { data?: unknown }).data) ready = true
      if (ready && p === '/rules/branches/main')
        return reason === 'merge_unreadable'
          ? new Response('{}', { status: 403 })
          : [{ type: 'pull_request', parameters: { allowed_merge_methods: ['rebase'] } }]
      return data
    })
    const approved = await f.draft()
    assert.equal(approved.mergeMethod, 'squash')
    const result = await f.forge.applyApproved(connection, approved, allow)
    assert.deepEqual([result.status, result.reason], ['blocked', reason])
    assert.deepEqual(
      f.writes.map((w) => w.path),
      ['/pulls', '/graphql'],
    )
  }
})

await test('expiry, digest mismatch, read-only scope and revoked authorization block every write', async () => {
  const f = fixture()
  const proposal = await f.proposal()
  for (const change of [
    { ...proposal, expiresAt: now },
    { ...proposal, diffDigest: '0'.repeat(64) },
    { ...proposal, head: other },
  ]) {
    assert.equal((await f.forge.applyApproved(connection, change, allow)).status, 'blocked')
  }
  assert.equal(
    (await f.forge.applyApproved({ ...connection, access: 'read' }, proposal, allow)).status,
    'blocked',
  )
  assert.equal(
    (await f.forge.applyApproved(connection, proposal, () => Promise.resolve(false))).status,
    'blocked',
  )
  assert.equal(f.writes.length, 0)
})

await test('lost draft or merge response is resolved using the unique pull and the two exact merge parents', async () => {
  const f = fixture((p, data) => {
    if ((p === '/pulls' && !Array.isArray(data)) || p.endsWith('/merge')) throw new Error('lost')
    return data
  })
  const approved = await f.draft()
  assert.equal((await f.forge.applyApproved(connection, approved, allow)).status, 'applied')
  assert.equal((await f.forge.reconcile(connection, approved)).status, 'applied')
  assert.equal(f.writes.length, 3)
})

await test('no repeat after an uncertain draft or a concurrent change to the merge base', async () => {
  let invisible = true
  const f = fixture((p, data) => {
    if (invisible && p === '/pulls') return []
    if (p.endsWith(merged)) return Object.assign({}, data, { parents: [{ sha: other }, { sha: head }] })
    return data
  })
  const approved = await f.proposal()
  assert.equal((await f.forge.applyApproved(connection, approved, allow)).status, 'acceptance_unknown')
  assert.equal((await f.forge.reconcile(connection, approved)).status, 'acceptance_unknown')
  invisible = false
  assert.equal((await f.forge.reconcile(connection, approved)).status, 'applied')
  assert.equal(
    (await f.forge.applyApproved(connection, { ...approved, action: 'merge', pullNumber: 42 }, allow))
      .status,
    'acceptance_unknown',
  )
  assert.equal(f.writes.length, 3)
})

await test('no merge after a ref move, failed checks, changed head identity or revocation at ready transition', async () => {
  for (const reason of ['head', 'base', 'checks', 'revoked', 'fork']) {
    let ready = false
    const f = fixture((p, data) => {
      if (p === '/graphql') ready = true
      if (ready) {
        if ((reason === 'head' && p.endsWith(branch)) || (reason === 'base' && p.endsWith('/main')))
          return Object.assign({}, data, { object: { type: 'commit', sha: other } })
        if (reason === 'checks' && p.endsWith('/check-runs'))
          return {
            total_count: 1,
            check_runs: [{ head_sha: head, status: 'completed', conclusion: 'failure' }],
          }
        if (reason === 'fork' && p === '/pulls/42')
          return Object.assign({}, data, { head: { repo: { id: 46 }, ref: branch, sha: head } })
      }
      return data
    })
    const approved = await f.draft()
    assert.notEqual(
      (
        await f.forge.applyApproved(connection, approved, () =>
          Promise.resolve(reason !== 'revoked' || !ready),
        )
      ).status,
      'applied',
    )
    assert.deepEqual(
      f.writes.map((w) => w.path),
      ['/pulls', '/graphql'],
    )
  }
})
await test('incomplete evidence and changed refs before dispatch fail closed, even after an earlier review', async () => {
  for (const reason of ['head', 'base', 'status', 'checks', 'suspended']) {
    let changed = false
    const f = fixture((p, data) => {
      if (!changed) return data
      if ((reason === 'head' && p.endsWith(branch)) || (reason === 'base' && p.endsWith('/main')))
        return Object.assign({}, data, { object: { type: 'commit', sha: other } })
      if (reason === 'status' && p.endsWith('/status'))
        return { sha: head, total_count: 2, state: 'success', statuses: [{ state: 'success' }] }
      if (reason === 'checks' && p.endsWith('/check-runs'))
        return { total_count: 1, check_runs: [{ head_sha: head, status: 'queued', conclusion: null }] }
      if (reason === 'suspended' && p === '/app/installations/23')
        return { ...appInstallation, suspended_at: 'today' }
      return data
    })
    const approved = await f.draft()
    changed = true
    assert.equal((await f.forge.applyApproved(connection, approved, allow)).status, 'blocked')
    assert.deepEqual(
      f.writes.map((w) => w.path),
      ['/pulls'],
    )
  }
})

await test('the title of a pull request names kind and number, never text of the task', async () => {
  const cases = [
    [{ language: 'de', kind: 'linksRedirected', count: 5 }, '5 weiterleitende Links korrigieren'],
    [{ language: 'en', kind: 'titles', count: 1 }, 'Improve 1 page title'],
    [{ language: 'en' }, 'Changes from Crawl Foundry'],
    [undefined, 'Änderungen aus Crawl Foundry'],
  ] as const
  for (const [topic, title] of cases) {
    const f = fixture()
    const change = { ...(await f.proposal()), ...(topic && { topic }) }
    assert.equal((await f.forge.applyApproved(connection, change, allow)).status, 'applied')
    assert.equal((f.writes[0]?.body as { title: string }).title, title)
    // Another attempt recognizes the draft by its marker, whatever the title says.
    assert.equal(
      (await f.forge.reconcile(connection, { ...change, topic: { language: 'en' } })).status,
      'applied',
    )
  }
  const change = await fixture().proposal()
  for (const topic of [
    { language: 'de', kind: 'kunde.example', count: 1 },
    { language: 'de', kind: 'titles', count: 1, text: 'kunde.example' },
  ])
    assert.equal(GithubChange.strict().safeParse({ ...change, topic }).success, false)
})

await test('replay identifies the existing draft and never accepts a different operation key', async () => {
  const f = fixture()
  const draft = await f.proposal()
  const receipt = await f.forge.applyApproved(connection, draft, allow)
  assert.equal(receipt.status, 'applied')
  assert.deepEqual(await f.forge.applyApproved(connection, draft, allow), receipt)
  const different = { ...draft, operationKey: randomUUID() }
  assert.equal((await f.forge.reconcile(connection, different)).status, 'acceptance_unknown')
  assert.equal((await f.forge.applyApproved(connection, different, allow)).status, 'blocked')
  assert.equal(f.writes.length, 1)
})

await test('errors never contain transport responses or credentials and invalid deployment URLs are discarded', async () => {
  const unavailable = fixture(() => {
    throw new Error('confidential response')
  })
  await assert.rejects(unavailable.forge.readVersion(connection), { message: 'unavailable' })
  for (const url of [
    'http://site.example',
    'https://user@site.example',
    'https://site.example/?key=value',
  ]) {
    const f = fixture((p, data) =>
      p.endsWith('/statuses')
        ? [{ state: 'success', environment: 'Preview', environment_url: url }]
        : data,
    )
    assert.equal(await f.forge.readPreview(connection, head), null)
  }
})

const quarantineKey = createSecretKey(randomBytes(32))
const proposal = { packageId: randomUUID(), proposalId: randomUUID(), digest: 'd'.repeat(64) }
const target = { connection, runId, proposal }
const replacement = { path, type: 'blob' as const, mode: '100644' as const, content: 'new' }
const evidence = { base, createdAt: now, checks: 'passed' as const, files: [replacement] }
const sealed = sealGithubQuarantine(quarantineKey, target, evidence)
const source = { key: quarantineKey, read: () => Promise.resolve(sealed) }
async function reviewed(f: ReturnType<typeof fixture>): Promise<ApprovedChange> {
  const result = await f.forge.inspectResult(connection, runId, proposal)
  assert.equal(result.quarantined, true)
  assert.equal(result.mergePolicy, 'merge')
  assert.deepEqual(result.before, [{ ...replacement, content: 'old' }])
  assert.deepEqual(result.files, [replacement])
  assert.equal(result.head, head)
  assert.equal(result.base, base)
  assert.equal(result.pullNumber, null)
  assert.equal(f.writes.length, 0)
  return {
    base,
    head,
    runId,
    proposal,
    quarantined: true,
    mergeMethod: result.mergePolicy,
    diffDigest: result.diffDigest,
    operationKey: randomUUID(),
    expiresAt: now + 60_000,
    action: 'draft',
  }
}

await test('quarantine freezes one Git-compatible child commit locally and creates only its run ref after consent', async () => {
  const f = fixture(undefined, source)
  const change = await reviewed(f)
  assert.ok(f.grants.every((g) => !Object.values(g.permissions).includes('write')))
  let checks = 0
  const result = await f.forge.applyApproved(connection, change, () => Promise.resolve(++checks <= 4))
  assert.equal(result.status, 'applied')
  assert.equal(checks, 4)
  assert.deepEqual(
    f.writes.map((w) => [w.method, w.path]),
    ['/git/trees', '/git/commits', '/git/refs', '/pulls'].map((p) => ['POST', p]),
  )
  assert.deepEqual(f.writes[0]?.body, { base_tree: original, tree: [replacement] })
  const author = {
    name: 'Crawl Foundry',
    email: 'forge@crawl-foundry.invalid',
    date: new Date(now).toISOString().replace('.000Z', 'Z'),
  }
  assert.deepEqual(f.writes[1]?.body, {
    tree: changed,
    parents: [base],
    message: 'Crawl Foundry\n',
    author,
    committer: author,
  })
  assert.deepEqual(f.writes[2]?.body, { ref: 'refs/heads/' + branch, sha: head })
  assert.deepEqual(
    f.grants.filter((g) => Object.values(g.permissions).includes('write')).map((g) => g.permissions),
    [{ contents: 'write' }, { pull_requests: 'write' }],
  )
  const remote = await f.forge.inspectResult(connection, runId, proposal)
  assert.equal(remote.diffDigest, change.diffDigest)
  assert.deepEqual(remote.before, [{ ...replacement, content: 'old' }])
  assert.deepEqual(remote.files, [replacement])
  assert.equal(remote.pullStatus, 'draft')
  assert.equal(remote.quarantined, undefined)
  assert.equal((await f.forge.applyApproved(connection, change, allow)).status, 'applied')
  assert.equal(f.writes.length, 4)
})

await test('draft recovery checks the final branch tips and rejects contradictory pull evidence', async () => {
  for (const reason of ['head', 'base', 'merged']) {
    let read = false
    let changed = true
    const f = fixture((p, data) => {
      if (!changed) return data
      if (p === '/pulls/42') {
        read = true
        if (reason === 'merged') return Object.assign({}, data, { merged: true })
      }
      if (
        read &&
        ((reason === 'head' && p.endsWith(branch)) || (reason === 'base' && p.endsWith('/main')))
      )
        return Object.assign({}, data, { object: { type: 'commit', sha: other } })
      return data
    }, source)
    const change = await reviewed(f)
    assert.equal((await f.forge.applyApproved(connection, change, allow)).status, 'acceptance_unknown')
    const issued = f.grants.length
    assert.equal((await f.forge.reconcile(connection, change)).status, 'acceptance_unknown')
    changed = false
    assert.equal((await f.forge.reconcile(connection, change)).status, 'applied')
    assert.ok(f.grants.slice(issued).every((g) => !Object.values(g.permissions).includes('write')))
    assert.deepEqual(
      f.writes.map((w) => w.path),
      ['/git/trees', '/git/commits', '/git/refs', '/pulls'],
    )
  }
})

await test('a clear refusal without a pull or merge ends the operation, a lost answer never does', async () => {
  for (const status of [422, 403, 408, 502]) {
    const refused = status === 422 || status === 403
    const f = fixture((p, data) => {
      if (p !== '/pulls') return data
      return Array.isArray(data) ? [] : new Response('{}', { status })
    }, source)
    const g = fixture((p, data) => {
      if (p === '/pulls/42') return Object.assign({}, data, { merged: false, state: 'open' })
      return p.endsWith('/merge') ? new Response('{}', { status }) : data
    })
    const change = await reviewed(f)
    const draft = await f.forge.applyApproved(connection, change, allow)
    const merge = await g.forge.applyApproved(connection, await g.draft(), allow)
    const expected = refused ? 'blocked' : 'acceptance_unknown'
    assert.deepEqual([status, draft.status, merge.status], [status, expected, expected])
  }
})

await test('a competing pull after branch transfer cannot release the pending intent', async () => {
  let published = false
  const f = fixture((p, data) => {
    if (p === '/git/refs') published = true
    if (published && p === '/pulls') return [{ number: 42 }]
    return data
  }, source)
  const change = await reviewed(f)
  assert.equal((await f.forge.applyApproved(connection, change, allow)).status, 'acceptance_unknown')
  assert.equal((await f.forge.reconcile(connection, change)).status, 'acceptance_unknown')
  assert.deepEqual(
    f.writes.map((w) => w.path),
    ['/git/trees', '/git/commits', '/git/refs'],
  )
})

await test('quarantine binds the verified files to the exact package, run, task version and repository revision', async () => {
  const f = fixture(undefined, source)
  const change = await reviewed(f)
  for (const altered of [
    { ...proposal, packageId: randomUUID() },
    { ...proposal, proposalId: randomUUID() },
    { ...proposal, digest: 'f'.repeat(64) },
  ]) {
    await assert.rejects(f.forge.inspectResult(connection, runId, altered))
  }
  await assert.rejects(f.forge.inspectResult({ ...connection, revision: 3 }, runId, proposal))
  // The approval belongs to one connection. Another level never inherits it.
  for (const access of ['read', 'pull_request'] as const) {
    assert.equal(
      (await f.forge.applyApproved({ ...connection, access }, change, allow)).status,
      'blocked',
    )
  }
  for (const change2 of [
    { ...change, quarantined: undefined },
    { ...change, head: other },
    { ...change, diffDigest: '0'.repeat(64) },
    { ...change, expiresAt: now },
  ]) {
    assert.equal((await f.forge.applyApproved(connection, change2, allow)).status, 'blocked')
  }
  assert.equal(
    (await f.forge.applyApproved(connection, change, () => Promise.resolve(false))).status,
    'blocked',
  )
  assert.equal(f.writes.length, 0)
  const tampered = fixture(undefined, {
    ...source,
    read: () =>
      Promise.resolve({
        ...sealed,
        evidence: { ...evidence, files: [{ ...replacement, content: 'changed' }] },
      }),
  })
  assert.equal((await tampered.forge.applyApproved(connection, change, allow)).status, 'blocked')
  assert.equal(tampered.writes.length, 0)
})

await test('collector refuses build paths, credentials, missing source and non-text or executable input', async () => {
  for (const bad of [
    { path: 'web/build.js' },
    { path: 'web/../page.tsx' },
    { path: 'web2/x.txt' },
    { path: 'web/.env.ts' },
    { path: 'web/credentials.ts' },
    { content: '\0' },
    { content: 'A'.repeat(16385) },
  ]) {
    assert.throws(() =>
      sealGithubQuarantine(quarantineKey, target, { ...evidence, files: [{ ...replacement, ...bad }] }),
    )
  }
  for (const bad of [{ path: 'web/missing.txt' }, { content: 'old' }]) {
    const local = sealGithubQuarantine(quarantineKey, target, {
      ...evidence,
      files: [{ ...replacement, ...bad }],
    })
    await assert.rejects(
      fixture(undefined, { ...source, read: () => Promise.resolve(local) }).forge.inspectResult(
        connection,
        runId,
        proposal,
      ),
    )
  }
  const mode = fixture(
    (p, data) =>
      p.endsWith(original)
        ? {
            sha: original,
            truncated: false,
            tree: [{ path, sha: oldBlob, type: 'blob', mode: '100755', size: 3 }],
          }
        : data,
    source,
  )
  await assert.rejects(mode.forge.inspectResult(connection, runId, proposal))
})

await test('uncertain transfer is read-only on recovery, including a lost branch receipt', async () => {
  const paths = ['/git/trees', '/git/commits', '/git/refs']
  for (const [index, lost] of paths.entries()) {
    const f = fixture((p, data) => {
      if (p === lost) throw new Error('lost response')
      return data
    }, source)
    const change = await reviewed(f)
    assert.equal((await f.forge.applyApproved(connection, change, allow)).status, 'acceptance_unknown')
    const priorCalls = f.calls.length
    assert.equal((await f.forge.reconcile(connection, change)).status, 'acceptance_unknown')
    assert.ok(f.calls.slice(priorCalls).includes('/git/ref/heads/' + branch))
    assert.deepEqual(
      f.writes.map((w) => w.path),
      paths.slice(0, index + 1),
    )
  }
})

await test('a moved base, competing branch, changed Git receipt or revoked approval stops transfer before creating a ref', async () => {
  for (const reason of ['base', 'race', 'tree', 'commit', 'revoked']) {
    let started = false
    const f = fixture((p, data) => {
      if (p === '/git/trees') started = true
      if (started) {
        if (reason === 'base' && p.endsWith('/main'))
          return { ref: 'refs/heads/main', object: { type: 'commit', sha: other } }
        if (reason === 'race' && p.endsWith(branch)) return [{ ref: 'refs/heads/' + branch }]
        if ((reason === 'tree' && p === '/git/trees') || (reason === 'commit' && p === '/git/commits'))
          return { sha: other }
      }
      return data
    }, source)
    const change = await reviewed(f)
    assert.equal(
      (
        await f.forge.applyApproved(connection, change, () =>
          Promise.resolve(reason !== 'revoked' || !started),
        )
      ).status,
      'acceptance_unknown',
    )
    assert.deepEqual(
      f.writes.map((w) => w.path),
      reason === 'commit' ? ['/git/trees', '/git/commits'] : ['/git/trees'],
    )
  }
})
