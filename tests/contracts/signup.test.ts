import assert from 'node:assert/strict'
import { test } from 'node:test'
import { solveChallenge } from 'altcha-lib'
import { deriveKey } from 'altcha-lib/algorithms/pbkdf2'
import type { Challenge } from 'altcha-lib/types'
import { issueCode } from '@crawlfoundry/database/operator'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { ModuleDefaults } from '@crawlfoundry/contracts/modules'
import { AccountState } from '@crawlfoundry/contracts/account'
import { Capabilities } from '@crawlfoundry/contracts/session'
import { SignupRequests } from '@crawlfoundry/contracts/signup'
import { blankInstallation } from '../../tools/local.ts'
import { secret } from '../../tools/postgres.ts'
import { totp } from '../totp.ts'

await test('a private server: owner account, request, approval, second step', async (s) => {
  await using t = await blankInstallation({ worker: false })
  const root = t.origin + '/api/v1'
  type Person = { cookie: string; session: string }
  const send = (path: string, body?: unknown, who?: Partial<Person>) =>
    fetch(root + path, {
      ...(body !== undefined && { method: 'POST', body: JSON.stringify(body) }),
      headers: {
        origin: t.origin,
        ...(body !== undefined && { 'content-type': 'application/json' }),
        ...(who?.cookie && { cookie: who.cookie }),
        ...(who?.session && { 'X-Crawl-Session': who.session }),
      },
    })
  const cookies = (response: Response) =>
    response.headers
      .getSetCookie()
      .filter((cookie) => !/Max-Age=0/i.test(cookie))
      .map((cookie) => cookie.split(';')[0])
      .join('; ')
  const enter = async (response: Response) => {
    const cookie = cookies(response)
    const data = Dashboard.parse(await (await send('/dashboard', undefined, { cookie })).json())
    return { cookie, session: data.identity.session, data }
  }
  const capabilities = async () => Capabilities.parse(await (await send('/capabilities')).json())
  const prove = async () => {
    const challenge = (await (await send('/human')).json()) as Challenge
    const solution = await solveChallenge({ challenge, deriveKey })
    return Buffer.from(JSON.stringify({ challenge, solution })).toString('base64')
  }
  const owner = { email: 'du@owner.example', password: secret() }
  const guest = { email: 'anna@guest.example', password: secret() }
  let operator!: Person

  await s.test('setting up needs only an address and a password', async () => {
    const code = await issueCode(t.urls.migrate, t.epoch)
    assert.equal((await send('/setup', { ...owner, code, domain: 'seo.example' })).status, 400)
    const made = await send('/setup', { ...owner, code })
    assert.equal(made.status, 200)
    const { data, ...person } = await enter(made)
    operator = person
    const account = AccountState.parse(await (await send('/account', undefined, operator)).json())
    assert.equal(account.appearance?.choice?.locale, 'en')
    const modules = ModuleDefaults.parse(
      await (await send('/operator/setup/modules', undefined, operator)).json(),
    )
    assert.equal(
      (
        await send(
          '/operator/setup/modules',
          { version: modules.version, enabled: ['keywords'] },
          operator,
        )
      ).status,
      200,
    )
    assert.equal(
      (
        await send(
          '/operator/setup/modules',
          { version: modules.version, enabled: ['keywords', 'keywords'] },
          operator,
        )
      ).status,
      400,
    )
    assert.equal(data.sites.length, 0)
    assert.equal(data.directory?.operator, true)
    assert.deepEqual(
      data.directory.organizations.map((o) => o.role),
      ['owner'],
    )
    assert.equal((await capabilities()).signup, 'closed')
    const org = data.directory.organizations[0]!
    const added = await fetch(root + '/organizations/' + org.organizationId + '/change', {
      method: 'POST',
      headers: {
        origin: t.origin,
        cookie: operator.cookie,
        'content-type': 'application/json',
        'X-Crawl-Session': operator.session,
        'X-Crawl-Access': org.accessRevision,
      },
      body: JSON.stringify({
        revision: org.revision,
        change: { action: 'addSite', domain: 'studio.example', confirmed: true },
      }),
    })
    assert.equal(added.status, 200)
    const after = Dashboard.parse(
      await (await send('/dashboard', undefined, { cookie: operator.cookie })).json(),
    )
    assert.deepEqual(after.sites[0]?.modules, ['keywords'])
  })

  await s.test(
    'nobody registers before the operator allows it, then the operator approves',
    async () => {
      assert.equal((await send('/signup', { ...guest, proof: await prove() })).status, 404)
      const chosen = SignupRequests.parse(
        await (await send('/operator/registration', { chosen: 'code' }, operator)).json(),
      )
      assert.equal(chosen.chosen, 'code')
      assert.equal(chosen.way, 'approval')
      const links = { terms: null, privacy: null, imprint: 'https://studio.example/legal' }
      const save = (value: unknown) => send('/operator/registration/links', value, operator)
      assert.equal((await save({ ...links, imprint: 'http://studio.example' })).status, 400)
      assert.equal((await save(links)).status, 200)
      assert.deepEqual((await capabilities()).links, links)
      await save({ terms: null, privacy: null })
      assert.deepEqual((await capabilities()).links, links)
      await save({ ...links, imprint: null })
      assert.equal((await capabilities()).links?.imprint, undefined)
      const allowed = await send('/operator/registration', { allowed: true }, operator)
      assert.equal(SignupRequests.parse(await allowed.json()).way, 'approval')
      assert.equal((await capabilities()).signup, 'approval')

      const proof = await prove()
      assert.equal((await send('/signup', { ...guest, proof: 'falsch' })).status, 400)
      const asked = await send('/signup', { ...guest, proof })
      assert.equal(asked.status, 202)
      assert.equal(((await asked.json()) as { step: string }).step, 'approval')
      // A solved task works once.
      assert.equal((await send('/signup', { ...guest, proof })).status, 400)
      assert.equal((await send('/login', guest)).status, 401)

      const list = SignupRequests.parse(
        await (await send('/operator/registration', undefined, operator)).json(),
      )
      assert.deepEqual(
        list.requests.map((r) => r.email),
        [guest.email],
      )
      const path = '/operator/registration/' + list.requests[0]!.id
      // Every writing request without a session header is refused.
      assert.equal((await send(path, { approve: true })).status, 403)
      assert.equal((await send(path, { approve: true }, operator)).status, 200)
      const person = await enter(await send('/login', guest))
      assert.equal(person.data.directory?.operator, false)
      assert.notEqual(person.data.directory?.organizations[0]?.organizationId, undefined)
      for (const path of ['', '/modules', '/services', '/sources']) {
        assert.equal((await send('/operator/setup' + path, undefined, person)).status, 403)
      }
      assert.equal(
        (await send('/operator/setup/modules', { version: 1, enabled: [] }, person)).status,
        403,
      )
      const refused = await send('/operator/registration', undefined, person)
      assert.ok(refused.status === 403 || refused.status === 404)
    },
  )

  await s.test('the second step: set up, asked for, spare code works once', async () => {
    const person = await enter(await send('/login', guest))
    const change = (body: unknown, who: Person) => send('/account/factor', body, who)
    assert.deepEqual(
      await (await change({ action: 'start', password: 'falsches Passwort' }, person)).json(),
      {
        ok: false,
        issue: 'password',
      },
    )
    type Started = { setup: { secret: string }; codes?: string[] }
    const started = (await (
      await change({ action: 'start', password: guest.password }, person)
    ).json()) as Started
    const confirmed = await change({ action: 'confirm', code: totp(started.setup.secret) }, person)
    const done = (await confirmed.json()) as {
      ok: boolean
      codes?: string[]
      state: { enabled: boolean }
    }
    assert.equal(done.ok && done.state.enabled, true)
    const codes = started.codes ?? []
    assert.equal(codes.length, 8)

    const half = await send('/login', guest)
    assert.deepEqual(await half.json(), { authenticated: false, factor: true })
    const waiting = { cookie: cookies(half) }
    assert.equal((await send('/dashboard', undefined, waiting)).status, 401)
    const finish = async (code: string, who = waiting) => {
      const answer = await send('/login/factor', { code }, who)
      return { answer, result: ((await answer.json()) as { result: string }).result }
    }
    assert.equal((await finish('000000')).result, 'wrong')
    const { answer, result } = await finish(codes[0]!)
    assert.equal(result, 'done')
    await enter(answer)
    const again = { cookie: cookies(await send('/login', guest)) }
    assert.equal((await finish(codes[0]!, again)).result, 'wrong')
    assert.equal((await finish(totp(started.setup.secret, Date.now() + 30000), again)).result, 'done')
  })
})
