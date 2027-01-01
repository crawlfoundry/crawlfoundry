import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync } from 'node:crypto'
import type { Exchange } from '../apps/server/src/github-runtime-http.ts'

type Commit = { tree: string; parents: string[] }
type Pull = {
  number: number
  head: string
  body: string
  draft: boolean
  merged: string | null
  mergedBy?: number
  sha: string
  closed: boolean
}

function object(kind: 'blob' | 'tree' | 'commit', body: Buffer) {
  return createHash('sha1')
    .update(kind + ' ' + body.length + '\0')
    .update(body)
    .digest('hex')
}

// A small GitHub with one repository and one host. Object ids are real Git ids,
// so a wrong tree or commit cannot pass. Every write needs the narrow token it
// was minted for and is recorded.
export function githubSimulator(files: Record<string, string>) {
  const blobs = new Map<string, string>()
  const trees = new Map<string, Map<string, { sha: string; tree: boolean }>>()
  const flat = new Map<string, Record<string, string>>()
  const commits = new Map<string, Commit>()
  const refs = new Map<string, string>()
  const pulls: Pull[] = []
  const writes: string[] = []
  const tokens = new Map<string, Record<string, string>>()
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' })
  const clientSecret = createHash('sha256').update(pem).digest('hex')
  const state = {
    all: false,
    revoked: false,
    removed: false,
    checks: 'success' as 'none' | 'pending' | 'success' | 'failure',
    preview: true,
    previewReadable: true,
    previewShows: 'head' as 'head' | 'main',
    deployed: false,
    live: '',
    // Visitors still get this older page. A new address passes the cache.
    cached: null as string | null,
    down: false,
    // The write arrives, its answer does not.
    lose: null as string | null,
    // GitHub says no to this write, for example for a protected branch.
    refuse: null as 'pull' | 'merge' | null,
  }
  function store(content: Record<string, string>) {
    const listing = new Map<string, { sha: string; tree: boolean }>()
    function folder(prefix: string): string {
      const names = new Map<string, boolean>()
      for (const path of Object.keys(content))
        if (path.startsWith(prefix)) {
          const [first = '', ...rest] = path.slice(prefix.length).split('/')
          names.set(first, rest.length > 0)
        }
      const entries = [...names].map(([entry, isTree]) => {
        const path = prefix + entry
        let sha: string
        if (isTree) sha = folder(path + '/')
        else {
          const text = content[path] ?? ''
          sha = object('blob', Buffer.from(text))
          blobs.set(sha, text)
        }
        listing.set(path, { sha, tree: isTree })
        return { sort: Buffer.from(entry + (isTree ? '/' : '\0')), entry, isTree, sha }
      })
      entries.sort((x, y) => Buffer.compare(x.sort, y.sort))
      const body = Buffer.concat(
        entries.flatMap(({ entry, isTree, sha }) => [
          Buffer.from((isTree ? '40000 ' : '100644 ') + entry + '\0'),
          Buffer.from(sha, 'hex'),
        ]),
      )
      return object('tree', body)
    }
    const root = folder('')
    trees.set(root, listing)
    flat.set(root, content)
    return root
  }
  function commit(tree: string, parents: string[], identity: string, message: string) {
    const lines = ['tree ' + tree, ...parents.map((p) => 'parent ' + p)]
    lines.push('author ' + identity, 'committer ' + identity, '', message)
    const sha = object('commit', Buffer.from(lines.join('\n')))
    commits.set(sha, { tree, parents })
    return sha
  }
  const at = (ref: string) => {
    const sha = refs.get(ref)
    assert.ok(sha, 'missing ref ' + ref)
    return sha
  }
  const content = (sha: string) => flat.get(commits.get(sha)?.tree ?? '') ?? {}
  // Someone else pushes to the main branch.
  function push(changes: Record<string, string>) {
    const parent = refs.get('main')
    const tree = store({ ...(parent ? content(parent) : {}), ...changes })
    refs.set('main', commit(tree, parent ? [parent] : [], 'Dev <dev@example.invalid> 1 +0000', 'work'))
  }
  push(files)
  state.live = at('main')

  const account = { login: 'studio', type: 'User' }
  const repository = { id: 45, full_name: 'studio/site' }
  const allowed = {
    metadata: 'read',
    contents: 'write',
    pull_requests: 'write',
    checks: 'read',
    statuses: 'read',
    deployments: 'read',
  }
  // The host builds every branch. Its preview shows the one asked for last.
  let built = ''
  function record(action: string, token: string, permission: string) {
    assert.equal(tokens.get(token)?.[permission], 'write', action + ' without permission')
    writes.push(action)
  }
  const view = (pull: Pull) => ({
    number: pull.number,
    node_id: 'node' + pull.number,
    body: pull.body,
    user: { id: 94 },
    merged: pull.merged !== null,
    merged_by: pull.mergedBy ? { id: pull.mergedBy } : null,
    mergeable: !pull.draft,
    mergeable_state: pull.draft ? 'draft' : 'clean',
    draft: pull.draft,
    state: pull.merged || pull.closed ? 'closed' : 'open',
    head: { repo: { id: 45 }, ref: pull.head, sha: pull.sha },
    base: {
      repo: { id: 45 },
      ref: 'main',
      sha: pull.merged ? commits.get(pull.merged)?.parents[0] : at('main'),
    },
    merge_commit_sha: pull.merged,
  })
  function repo(path: string, url: URL, method: string, token: string, body: Record<string, unknown>) {
    if (path === '/branches/main') return { name: 'main', commit: { sha: at('main') }, protected: false }
    const sha = path.split('/').at(-1) ?? ''
    if (path.startsWith('/git/ref/heads/')) {
      const ref = path.slice('/git/ref/heads/'.length)
      return { ref: 'refs/heads/' + ref, object: { type: 'commit', sha: at(ref) } }
    }
    if (path.startsWith('/git/matching-refs/heads/')) {
      const ref = path.slice('/git/matching-refs/heads/'.length)
      return refs.has(ref) ? [{ ref: 'refs/heads/' + ref }] : []
    }
    if (path === '/git/trees') {
      record('tree', token, 'contents')
      const base = flat.get(body.base_tree as string)
      assert.ok(base)
      const next = { ...base }
      for (const file of body.tree as { path: string; content: string }[]) next[file.path] = file.content
      return { sha: store(next) }
    }
    if (path === '/git/commits') {
      record('commit', token, 'contents')
      const { name, email, date } = body.author as Record<string, string>
      const seconds = Date.parse(date ?? '') / 1000
      const identity = `${name} <${email}> ${seconds} +0000`
      const { tree, parents, message } = body as { tree: string; parents: string[]; message: string }
      return { sha: commit(tree, parents, identity, message) }
    }
    if (path === '/git/refs') {
      record('branch', token, 'contents')
      const { ref, sha } = body as { ref: string; sha: string }
      const branch = ref.replace('refs/heads/', '')
      assert.ok(!refs.has(branch) && commits.has(sha))
      refs.set(branch, sha)
      return { ref, object: { sha, type: 'commit' } }
    }
    if (path.startsWith('/git/commits/')) {
      const found = commits.get(sha)
      assert.ok(found)
      return { sha, tree: { sha: found.tree }, parents: found.parents.map((p) => ({ sha: p })) }
    }
    if (path.startsWith('/git/trees/')) {
      const entries = [...(trees.get(sha) ?? [])].map(([path, entry]) =>
        entry.tree
          ? { path, type: 'tree', mode: '040000', sha: entry.sha }
          : {
              path,
              type: 'blob',
              mode: '100644',
              sha: entry.sha,
              size: Buffer.byteLength(blobs.get(entry.sha) ?? ''),
            },
      )
      return { sha, truncated: false, tree: entries }
    }
    if (path.startsWith('/git/blobs/')) {
      const bytes = Buffer.from(blobs.get(sha) ?? '')
      return { sha, encoding: 'base64', size: bytes.length, content: bytes.toString('base64') }
    }
    if (path.endsWith('/check-runs')) {
      const head_sha = path.split('/')[2]
      const done = state.checks !== 'pending'
      const run = {
        head_sha,
        status: done ? 'completed' : 'in_progress',
        conclusion: done ? state.checks : null,
      }
      const check_runs = state.checks === 'none' ? [] : [run]
      return { total_count: check_runs.length, check_runs }
    }
    if (path.endsWith('/status'))
      return { sha: path.split('/')[2], total_count: 0, state: 'pending', statuses: [] }
    if (path === '/deployments') {
      const wanted = url.searchParams.get('sha') ?? ''
      const id = parseInt(wanted.slice(0, 8), 16) + 1
      const main = at('main') === wanted
      if (main ? !state.deployed : !state.preview) return []
      if (!main) built = wanted
      const environment = main ? 'Production' : 'Preview – site'
      return [{ id, sha: wanted, environment, production_environment: main }]
    }
    if (/^\/deployments\/\d+\/statuses$/.test(path)) {
      const id = Number(path.split('/')[2])
      const main = id === parseInt(at('main').slice(0, 8), 16) + 1
      const environment = main ? 'Production' : 'Preview – site'
      const environment_url = main ? 'https://site-x1.example' : 'https://site-git-x2.example'
      return [{ state: 'success', environment, environment_url }]
    }
    if (path === '/pulls' && method === 'POST') {
      record('pull', token, 'pull_requests')
      const { head, body: text, draft } = body as { head: string; body: string; draft: boolean }
      assert.ok(!pulls.some((pull) => pull.head === head), 'second pull request')
      const pull = {
        number: pulls.length + 1,
        head,
        body: text,
        draft,
        merged: null,
        sha: at(head),
        closed: false,
      }
      pulls.push(pull)
      return view(pull)
    }
    if (path === '/pulls') {
      const head = url.searchParams.get('head')?.replace('studio:', '')
      return pulls.filter((pull) => pull.head === head).map(view)
    }
    const pull = pulls[Number(path.split('/')[2]) - 1]
    assert.ok(pull, 'unexpected GitHub request ' + path)
    if (!path.endsWith('/merge')) return view(pull)
    record('merge', token, 'contents')
    assert.equal(body.merge_method, 'merge')
    assert.ok(!pull.draft && !pull.merged && body.sha === at(pull.head), 'second or stale merge')
    const tree = commits.get(at(pull.head))?.tree ?? ''
    pull.mergedBy = 94
    pull.merged = commit(tree, [at('main'), at(pull.head)], 'Studio <s@example.invalid> 2 +0000', 'm')
    refs.set('main', pull.merged)
    return { merged: true, sha: pull.merged }
  }

  function api(url: URL, method: string, token: string, body: Record<string, unknown>): unknown {
    const { pathname } = url
    switch (pathname) {
      case '/repos/studio/site':
        return {
          ...repository,
          allow_merge_commit: true,
          allow_squash_merge: true,
          allow_rebase_merge: true,
        }
      case '/app-manifests/manifestcode/conversions':
        return {
          id: 78,
          slug: 'crawl-foundry-test',
          client_id: 'Iv1test',
          client_secret: clientSecret,
          pem,
          webhook_secret: null,
        }
      case '/users/crawl-foundry-test%5Bbot%5D':
        return { id: 94, login: 'crawl-foundry-test[bot]', type: 'Bot' }
      case '/user/installations':
        return {
          installations: [
            {
              id: 23,
              app_id: 78,
              account,
              repository_selection: state.all ? 'all' : 'selected',
              suspended_at: null,
            },
            { id: 24, app_id: 999, account, repository_selection: 'selected', suspended_at: null },
          ],
        }
      case '/user/installations/23/repositories': {
        const row = { default_branch: 'main', archived: false }
        return {
          repositories: [
            ...(state.removed
              ? []
              : [{ ...row, ...repository, name: 'site', permissions: { admin: true } }]),
            ...(state.all || state.removed
              ? [
                  {
                    ...row,
                    id: 47,
                    full_name: 'studio/news',
                    name: 'news',
                    permissions: { admin: true },
                  },
                ]
              : []),
            { ...row, id: 46, full_name: 'studio/shop', name: 'shop', permissions: { admin: false } },
          ],
        }
      }
      case '/app/installations/23':
        return {
          id: 23,
          app_id: 78,
          account,
          suspended_at: null,
          repository_selection: state.all ? 'all' : 'selected',
          permissions: allowed,
        }
      case '/app/installations/23/access_tokens': {
        const permissions = body.permissions as Record<string, string>
        const minted = 'token' + tokens.size
        tokens.set(minted, permissions)
        return {
          token: minted,
          expires_at: new Date(Date.now() + 3_500_000).toISOString(),
          permissions: { metadata: 'read', ...permissions },
          repositories: [repository],
          repository_selection: 'selected',
        }
      }
      case '/graphql': {
        record('ready', token, 'pull_requests')
        const { id } = body.variables as { id: string }
        const pull = pulls.find((item) => 'node' + item.number === id)
        assert.ok(pull)
        pull.draft = false
        return {}
      }
      default:
        assert.ok(pathname.startsWith('/repos/studio/site/'), 'unexpected request ' + pathname)
        return repo(pathname.slice('/repos/studio/site'.length), url, method, token, body)
    }
  }
  const html = (text: string | undefined) =>
    text === undefined
      ? new Response('missing', { status: 404 })
      : new Response(text, { headers: { 'content-type': 'text/html; charset=utf-8' } })
  const send: Exchange = async (request) => {
    const url = new URL(request.url)
    if (url.host === 'garten.example')
      return html(content((!url.search && state.cached) || state.live)['web/index.html'])
    if (url.host === 'site-git-x2.example') {
      if (!state.previewReadable) return new Response('login', { status: 401 })
      const sha = state.previewShows === 'main' ? at('main') : built || at('main')
      return html(content(sha)['web/index.html'])
    }
    if (state.down) throw new Error('GitHub is down')
    if (request.url === 'https://github.com/login/oauth/access_token') {
      const form = new URLSearchParams(await request.text())
      assert.equal(form.get('client_secret'), clientSecret)
      return Response.json({ access_token: 'ghu_simulated', token_type: 'bearer', scope: '' })
    }
    assert.equal(url.origin, 'https://api.github.com')
    const token = (request.headers.get('authorization') ?? '').replace('Bearer ', '')
    const text = await request.text()
    const body = (text ? JSON.parse(text) : {}) as Record<string, unknown>
    if (url.pathname === '/app/installations/23' && state.revoked)
      return Response.json({}, { status: 404 })
    if (url.pathname === '/app/installations/23/access_tokens') {
      assert.deepEqual(body.repository_ids, [45])
      if (state.removed) return Response.json({}, { status: 422 })
    }
    const wanted = url.pathname.endsWith('/merge')
      ? 'merge'
      : url.pathname.endsWith('/pulls') && request.method === 'POST' && 'pull'
    if (state.refuse && state.refuse === wanted) return Response.json({}, { status: 422 })
    const before = writes.length
    const answer = api(url, request.method, token, body)
    if (state.lose && writes.length > before && writes.at(-1) === state.lose) {
      state.lose = null
      throw new Error('answer lost')
    }
    return Response.json(answer, { status: request.method === 'POST' ? 201 : 200 })
  }
  return {
    state,
    writes,
    pulls,
    push,
    send,
    secrets: [clientSecret, 'PRIVATE KEY', 'ghu_simulated'],
    count: (action: string) => writes.filter((item) => item === action).length,
    main: () => content(at('main')),
    // A person uses the pull request on GitHub instead of Crawl Foundry.
    byHand(number: number, how: 'squash' | 'close') {
      const pull = pulls[number - 1]
      assert.ok(pull && !pull.merged && !pull.closed)
      if (how === 'close') pull.closed = true
      else {
        const tree = commits.get(pull.sha)?.tree ?? ''
        pull.draft = false
        pull.mergedBy = 95
        pull.merged = commit(tree, [at('main')], 'Dev <dev@example.invalid> 3 +0000', 'squash')
        refs.set('main', pull.merged)
        refs.delete(pull.head)
      }
    },
    // The host finished building what is on the main branch.
    publish() {
      state.deployed = true
      state.live = at('main')
    },
  }
}
