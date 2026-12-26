import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { guides } from '../../packages/knowledge/src/index.ts'
import { agentServer, everyRight, without, type Program } from '../agent.ts'
import { setup } from '../setup.ts'

type Listed = { name: string; _meta?: Record<string, unknown> }
const allowance = 'crawl-foundry/display'

await test('displays reach a program as resources and never replace the text', async (suite) => {
  await using t = await setup()
  const webRoot = await mkdtemp(join(tmpdir(), 'displays-'))
  await using resources = new AsyncDisposableStack()
  resources.defer(() => rm(webRoot, { recursive: true, force: true }))
  await mkdir(join(webRoot, 'displays'))
  const page = (name: string) => `<!doctype html><title>${name}</title>`
  const list = [
    { name: 'purchase', shows: ['previews', 'purchases_confirm'], calls: ['purchases_confirm'] },
    {
      name: 'keywords',
      shows: ['keywords_list'],
      calls: ['keywords_save', 'unknown_tool', 'sites_list'],
    },
  ]
  await writeFile(join(webRoot, 'displays/index.json'), JSON.stringify(list))
  for (const { name } of list) await writeFile(join(webRoot, `displays/${name}.html`), page(name))
  const plain = resources.use(await agentServer(t))
  const server = resources.use(await agentServer(t, { webRoot }))
  const program = await server.connect('mcp')

  const listed = async (from: typeof server, who: Program, at?: string) => {
    const { body } = await from.rpc(who, 'tools/list', {}, at)
    return new Map((body.result as { tools: Listed[] }).tools.map((tool) => [tool.name, tool]))
  }
  const addressOf = (tool?: Listed) =>
    (tool?._meta?.ui as { resourceUri?: string } | undefined)?.resourceUri
  const read = async (uri: string, who = program) => server.rpc(who, 'resources/read', { uri })

  await suite.test('a tool names its display and every price has one', async () => {
    const tools = await listed(server, program)
    assert.match(
      addressOf(tools.get('keywords_list')) ?? '',
      /^ui:\/\/crawl-foundry\/keywords\/[0-9a-f]{12}$/,
    )
    for (const name of ['keyword_data_preview', 'purchases_confirm'])
      assert.match(addressOf(tools.get(name)) ?? '', /\/purchase\//)
    assert.equal(addressOf(tools.get('sites_list')), undefined)
    const compact = await listed(server, program, program.address + '?tools=compact')
    assert.equal(compact.get('keywords_list'), undefined)
    const { body } = await server.rpc(program, 'resources/list')
    assert.deepEqual(
      (body.result as { resources: { uri: string; name: string; mimeType: string }[] }).resources
        .filter(({ uri }) => uri.startsWith('ui:'))
        .map(({ name, mimeType }) => [name, mimeType]),
      list.map(({ name }) => [name, 'text/html;profile=mcp-app']),
    )
  })
  await suite.test('the page comes without any foreign address, also for an older version', async () => {
    for (const version of ['000000000000', 'older']) {
      const uri = `ui://crawl-foundry/keywords/${version}`
      const { body } = await read(uri)
      assert.deepEqual((body.result as { contents: object[] }).contents, [
        {
          uri,
          mimeType: 'text/html;profile=mcp-app',
          text: page('keywords'),
          _meta: { ui: { csp: { connectDomains: [], resourceDomains: [] }, prefersBorder: false } },
        },
      ])
    }
    for (const uri of ['ui://crawl-foundry/other/1', 'ui://elsewhere/keywords/1', 'file:///etc/passwd'])
      assert.ok((await read(uri)).body.error, uri)
  })
  await suite.test('an answer names the calls the rights of the connection allow', async () => {
    const beside = async (who: Program) => {
      const { body } = await server.rpc(who, 'tools/call', { name: 'keywords_list', arguments: {} })
      return (body.result as { _meta?: Record<string, unknown> })._meta?.[allowance]
    }
    assert.deepEqual(await beside(program), {
      tool: 'keywords_list',
      calls: { keywords_list: 'site', keywords_save: 'site', sites_list: 'team' },
    })
    const reader = await server.connect('mcp', { rights: without('keywords', 'write') })
    assert.deepEqual(await beside(reader), {
      tool: 'keywords_list',
      calls: { keywords_list: 'site', sites_list: 'team' },
    })
    const change = {
      action: 'bulk',
      keywordIds: [crypto.randomUUID()],
      change: { type: 'status', status: 'x' },
    }
    assert.equal((await server.call(reader, 'keywords_save', change)).body.error, 'forbidden')
  })
  await suite.test('without displays the same answer comes as text', async () => {
    const without = await plain.connect('mcp', { rights: everyRight })
    assert.equal(addressOf((await listed(plain, without)).get('keywords_list')), undefined)
    const [bare, shown] = await Promise.all([
      plain.call(without, 'keywords_list', {}),
      server.call(program, 'keywords_list', {}),
    ])
    assert.deepEqual(shown.body, bare.body)
    const { body } = await plain.rpc(without, 'resources/list')
    assert.doesNotMatch(JSON.stringify(body), /ui:\/\//)
  })
  await suite.test('a connection brings the guides along, word for word', async () => {
    const reader = await plain.connect('mcp', { rights: without('purchases', 'buy') })
    const { body } = await plain.rpc(reader, 'skills/list')
    const { skills } = body.result as {
      skills: { uri: string; frontmatter: { name: string; description: string } }[]
    }
    assert.deepEqual(
      skills.map(({ frontmatter }) => frontmatter.name).sort(),
      Object.keys(guides).sort(),
    )
    for (const { uri, frontmatter } of skills) {
      const { body: page } = await plain.rpc(reader, 'resources/read', { uri })
      const [content] = (page.result as { contents: { text: string }[] }).contents
      assert.equal(content?.text, guides[frontmatter.name])
    }
    assert.ok((await plain.rpc(reader, 'skills/get', { uri: 'skill://unknown/SKILL.md' })).body.error)
  })
  await suite.test('the newer protocol repeats the address in its header', async () => {
    const uri = 'ui://crawl-foundry/purchase/1'
    const version = '2026-07-28'
    const ask = (name: string) =>
      server.request(program.address, {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + program.token,
          accept: 'application/json, text/event-stream',
          'content-type': 'application/json',
          'mcp-protocol-version': version,
          'mcp-method': 'resources/read',
          'mcp-name': name,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'resources/read',
          params: {
            uri,
            _meta: {
              'io.modelcontextprotocol/protocolVersion': version,
              'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' },
              'io.modelcontextprotocol/clientCapabilities': {},
            },
          },
        }),
      })
    assert.match(await (await ask(uri)).text(), /<title>purchase/)
    assert.equal((await ask('ui://crawl-foundry/keywords/1')).status, 400)
  })
})
