import assert from 'node:assert/strict'
import {
  Client,
  StreamableHTTPClientTransport,
  type JsonSchemaValidator,
  type jsonSchemaValidator,
} from '@modelcontextprotocol/client'
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/client/validators/ajv'
import { Problem } from '@crawlfoundry/contracts/access'
import type { Local } from '../tools/local.ts'
import './scrypt-cache.ts'
export const legacy = '2025-11-25'
export const modern = '2026-07-28'
type ReadGrant = { token: string; identity: { client: string } }
export const readHeaders = (grant: ReadGrant) => ({
  Authorization: 'Bearer ' + grant.token,
  'X-Crawl-Client': grant.identity.client,
})
export async function expectProblem(response: Response, status: number, code?: string) {
  const raw = await response.text()
  assert.equal(response.status, status, raw.slice(0, 200))
  assert.doesNotMatch(raw, /internalTrace|internal_trace|password|stack|secret/)
  const problem = Problem.safeParse(JSON.parse(raw))
  assert.ok(problem.success)
  if (code) assert.equal(problem.data.error, code)
}

export async function login(t: Local, profile: string) {
  const response = await fetch(t.origin + '/api/v1/login', {
    method: 'POST',
    headers: { origin: t.origin, 'content-type': 'application/json' },
    body: JSON.stringify({ email: profile + '@demo.example', password: t.password }),
  })
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { authenticated: true })
  const cookie = response.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ')
  assert.match(cookie, /cf\.session_token/)
  return cookie
}

// Every new client compiles the output schemas of all tools again, which takes longer than
// its requests. The same schema keeps its compiled check.
const compiler = new AjvJsonSchemaValidator()
const checks = new Map<string, JsonSchemaValidator<unknown>>()
const schemas: jsonSchemaValidator = {
  getValidator<T>(schema: Parameters<typeof compiler.getValidator>[0]) {
    const text = JSON.stringify(schema)
    const check = checks.get(text) ?? compiler.getValidator(schema)
    checks.set(text, check)
    return check as JsonSchemaValidator<T>
  },
}

export async function connect(
  t: Local,
  version: typeof legacy | typeof modern,
  grant: ReadGrant = t.fixture.grant,
) {
  const client = new Client(
    { name: grant.identity.client, version: '1.0.0' },
    {
      versionNegotiation: { mode: version === modern ? { pin: modern } : 'legacy' },
      supportedProtocolVersions: [version],
      jsonSchemaValidator: schemas,
    },
  )
  const transport = new StreamableHTTPClientTransport(new URL('/mcp', t.origin), {
    requestInit: { headers: readHeaders(grant) },
  })
  await client.connect(transport)
  assert.equal(client.getProtocolEra(), version === modern ? 'modern' : 'legacy')
  assert.notEqual(client.getServerCapabilities()?.tools?.listChanged, true)
  return client
}
