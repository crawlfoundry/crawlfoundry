import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Client } from 'pg'
import { OAuthStart } from '@crawlfoundry/contracts/google'
import { ConnectResult } from '@crawlfoundry/contracts/sources'
import {
  PublicHttpsProfile,
  type PublicCadence,
  publicLifetime,
  verificationPath,
} from '@crawlfoundry/contracts/fetch'
import { publicHttpsGateway } from '@crawlfoundry/worker/gateway'
import { serveBridge } from '@crawlfoundry/worker/bridge'
import { localFetch } from '@crawlfoundry/worker/fetch-client'
import { checkOwnershipFile } from '@crawlfoundry/worker/run'
import { installation, openDatabase } from '@crawlfoundry/database'
import { maintain } from '@crawlfoundry/database/operator'
import { policy } from '@crawlfoundry/core'
import type { Local } from '../tools/local.ts'
import { googleFixture } from './google.ts'
import { featureClient, ok } from './features.ts'

// OAuth, the owner list and the isolated site are all synthetic. No external transport.
export function publicGoogle() {
  const { providers, calls, state } = googleFixture()
  const send = providers.externalSend
  assert.ok(send)
  const domain = 'garten.auditfixture'
  const origin = 'https://' + domain
  const proof: { owner: boolean; before?: () => Promise<void> } = { owner: true }
  providers.externalSend = async (input) => {
    const data = await send(input)
    if (input.url.endsWith('/webmasters/v3/sites')) await proof.before?.()
    return data
      .replaceAll('garten.example', domain)
      .replaceAll('siteOwner', proof.owner ? 'siteOwner' : 'siteFullUser')
  }
  return { domain, origin, calls, state, proof, providers }
}
export async function publicSite(
  handles: AsyncDisposableStack,
  t: Local,
  { domain, origin }: Pick<ReturnType<typeof publicGoogle>, 'domain' | 'origin'>,
) {
  const pg = new Client({ connectionString: t.urls.migrate })
  await pg.connect()
  handles.defer(() => pg.end())
  const { a, org, owner: person } = t.fixture
  const worker = await openDatabase({ url: t.urls.worker, role: 'worker', epoch: t.epoch, policy })
  handles.defer(() => worker.close())
  await pg.query('UPDATE app.installation SET operator_id=$1', [person.subject])
  await pg.query('UPDATE app.workspace SET offline=true,domain=$2 WHERE id=$1', [a, domain])
  const owner = await featureClient(t, 'owner')
  const command = {
    action: 'approve-public-https',
    email: 'owner@demo.example',
    organization: org,
    workspace: a,
    origin,
    confirmed: true,
    minutes: 60,
  } as const
  const profileCommand = (cadence?: PublicCadence) =>
    cadence ? { ...command, cadence, minutes: publicLifetime(cadence) / 60_000 } : command
  const approve = async (cadence?: PublicCadence) => {
    const result = await maintain(t.urls.migrate, t.epoch, profileCommand(cadence))
    assert.ok('profile' in result)
    return PublicHttpsProfile.parse(result.profile)
  }
  const revoke = (approvalId: string) =>
    maintain(t.urls.migrate, t.epoch, {
      action: 'revoke-public-https',
      email: command.email,
      workspace: a,
      organization: org,
      approvalId,
    })
  const connect = async (target = origin + '/') => {
    const auth = OAuthStart.parse(
      await ok(await owner.call('google/begin', { provider: 'gsc', label: 'Garten', shared: false })),
    )
    const state = new URL(auth.url).searchParams.get('state')
    assert.ok(state)
    const redirect = await owner.callback(new URLSearchParams({ state, code: 'fixture-gsc' }))
    assert.equal(redirect.status, 303)
    const account = new URLSearchParams(redirect.headers.get('location')?.split('?')[1]).get('google')
    assert.ok(account)
    const connected = ConnectResult.parse(
      await ok(
        await owner.call('sources/connect', {
          request: randomUUID(),
          input: { login: { provider: 'gsc', account }, target },
        }),
      ),
    )
    assert.ok(connected.ok && connected.state.source, JSON.stringify(connected).slice(0, 200))
    return connected.state.source.id
  }
  const pulse = (profile: PublicHttpsProfile) => installation.heartbeat(worker, true, profile)
  const fileGrant = async (cadence?: PublicCadence) => {
    const result = await maintain(t.urls.migrate, t.epoch, {
      ...profileCommand(cadence),
      verification: 'file',
    })
    assert.ok('profile' in result && 'file' in result && result.file)
    const profile = PublicHttpsProfile.parse(result.profile)
    // The test starts the gateway immediately at the maximum lifetime. On Windows,
    // PostgreSQL can observe the next clock tick before the Node process does.
    const issuedAt = profile.expiresAt - profileCommand(cadence).minutes * 60_000
    if (issuedAt > Date.now()) {
      const deadline = performance.now() + 100
      while (Date.now() < issuedAt && performance.now() < deadline) await delay(1)
    }
    const socket =
      process.platform === 'win32'
        ? '\\\\.\\pipe\\cf-' + randomUUID()
        : resolve('.agent-work/staging/' + randomUUID() + '.sock')
    const ip = '93.184.216.10'
    const received: string[] = []
    const contents = {
      file: result.file,
      redirect: false,
      deny: false,
      robots: Promise.resolve(),
    }
    handles.use(
      await serveBridge(
        socket,
        publicHttpsGateway(
          profile,
          {
            approvalId: profile.approvalId,
            nameserver: '93.184.216.11',
            destinations: [ip],
            own: ['93.184.216.12'],
            contact: 'crawler@' + domain,
          },
          {
            isolated: () => undefined,
            resolve: () => Promise.resolve([ip]),
            send: (url, _address, plain) => {
              received.push(url.pathname)
              if (url.pathname === '/robots.txt')
                return contents.robots.then(() => ({
                  status: 200,
                  body: 'User-agent: *\nDisallow: ' + (contents.deny ? '/' : ''),
                }))
              if (url.pathname === verificationPath) {
                assert.ok(plain)
                return Promise.resolve(
                  contents.redirect
                    ? { status: 302, body: '', location: '/other' }
                    : { status: 200, body: contents.file + '\n' },
                )
              }
              return Promise.resolve({
                status: 200,
                body: '<title>Garten</title><a href="' + verificationPath + '">File</a>',
              })
            },
          },
        ),
      ),
    )
    const fetch = localFetch(socket)
    const check = async () => {
      const end = Date.now() + 4000
      while (
        !(
          await pg.query("SELECT FROM app.public_https_approval WHERE id=$1 AND file_state='pending'", [
            profile.approvalId,
          ])
        ).rowCount
      ) {
        assert.ok(Date.now() < end, 'A pending, authenticated file check is required')
        await delay(50)
      }
      await checkOwnershipFile(worker, profile, AbortSignal.timeout(18000), fetch)
    }
    await pulse(profile)
    return { profile, contents, received, fetch, check }
  }
  return { pg, owner, worker, command, approve, revoke, connect, pulse, fileGrant }
}
