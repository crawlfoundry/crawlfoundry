// Run with "smoke" for eight open views or "full" for 300. Only this
// disposable installation is used. Add "fallback" for sustained polling
// with concurrent writes. For a growing history use "full fallback 900".
// No developer data, browsers or providers.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { Worker } from 'node:worker_threads'
import { Client } from 'pg'
import { z } from 'zod'
import { local } from './local.ts'
import { login } from '../tests/client.ts'

const profile = z.enum(['smoke', 'full']).parse(process.argv[2] ?? 'smoke')
const scenario = z.enum(['normal', 'fallback']).parse(process.argv[3] ?? 'normal')
if (
  process.argv.length > 5 ||
  (process.argv[4] != null && (profile !== 'full' || scenario !== 'fallback'))
)
  throw new Error('Only full fallback accepts a duration in seconds')
const duration = z.coerce.number().int().min(20).max(900)
const seconds = profile === 'full' ? duration.parse(process.argv[4] ?? 20) : 8
const budget = scenario === 'fallback' ? seconds * 4 : 4
const count = profile === 'full' ? 150 : 4
await using t = await local()
await using resources = new AsyncDisposableStack()
const admin = new Client({ connectionString: t.urls.migrate })
await admin.connect()
resources.defer(() => admin.end())
const { a, b, org, customerA, customerB, owner } = t.fixture
const ids = Array.from({ length: count }, () => randomUUID())
const names = ids.map((_, i) => 'live' + i)
await admin.query(
  `INSERT INTO auth."user"(id,name,email,"emailVerified","createdAt","updatedAt")
   SELECT id,profile,profile||'@demo.example',true,now(),now() FROM unnest($1::text[],$2::text[]) u(id,profile)`,
  [ids, names],
)
await admin.query(
  `INSERT INTO auth.account(id,"accountId","providerId","userId",password,"createdAt","updatedAt")
   SELECT gen_random_uuid(),id,'credential',id,
    (SELECT password FROM auth.account WHERE "userId"=$2 AND "providerId"='credential'),now(),now()
   FROM unnest($1::text[]) u(id)`,
  [ids, owner.subject],
)
await admin.query(
  `INSERT INTO app.membership(user_id,organization_id,role,scope,level)
   SELECT id,$2,'member','site','read' FROM unnest($1::text[]) u(id)`,
  [ids, org],
)
await admin.query(
  `INSERT INTO app.assignment(user_id,organization_id,target)
   SELECT id,$2,$3 FROM unnest($1::text[]) u(id)`,
  [ids, org, a],
)
await admin.query("INSERT INTO billing.budget VALUES ($1,'organization',$2,'jobs','lifetime',$3)", [
  randomUUID(),
  org,
  budget,
])
const accounts = []
for (let i = 0; i < count; i += 4) {
  accounts.push(
    ...(await Promise.all(
      names.slice(i, i + 4).map(async (name, j) => ({
        cookie: await login(t, name),
        id: z.uuid().parse(ids[i + j]),
      })),
    )),
  )
}
const setup = {
  profile,
  seconds,
  budget,
  origin: t.origin,
  pg: t.urls.migrate,
  password: t.password,
  owner: await login(t, 'owner'),
  accounts,
  a,
  b,
  org,
  customerA,
  customerB,
}
export type Setup = typeof setup
const script = scenario === 'fallback' ? './measure-fallback.ts' : './measure-live-run.ts'
const worker = new Worker(new URL(script, import.meta.url), { workerData: setup })
resources.defer(async () => {
  await worker.terminate()
})
const code: unknown = (await once(worker, 'exit'))[0]
assert.equal(code, 0, 'Live measurement failed')
