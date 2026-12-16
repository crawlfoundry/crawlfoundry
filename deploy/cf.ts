import { resolve, join } from 'node:path'
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { ensureKey } from './archive.ts'
import { lockInstallation } from './lock.ts'
import { update, updating } from './update.ts'
import {
  backup,
  defaultKey,
  inactive,
  restoreInto,
  retirePrevious,
  recoveryInfo,
  verifyArchive,
} from './recovery.ts'
import { previewSettings } from './preview.ts'
import { atomicFile } from './files.ts'
import { recoveryReceipts } from './receipts.ts'
import { organizationProof, readRoles, requireActiveSource } from './recovery-roles.ts'
import { parseArgs } from 'node:util'
import { createInterface } from 'node:readline/promises'
import { z } from 'zod'
import {
  HttpsOrigin,
  HttpsProfile,
  PublicHttpsOrigin,
  PublicHttpsProfile,
  PublicCadence,
  verificationPath,
} from '@crawlfoundry/contracts/fetch'
import { localEngine, release } from './docker.ts'
import { Mode, open, prepare } from './config.ts'
import { readProviders } from './providers.ts'
import { setTracking } from './tracking-control.ts'
import { rendererSelection } from './renderer.ts'
import {
  control,
  firstDatabase,
  up,
  down,
  diagnose,
  capacity,
  databaseOnly,
  stopPreview,
  setProviders,
  setAutocomplete,
  setRenderer,
} from './control.ts'

const help =
  'Crawl Foundry ' +
  release.version +
  '\n' +
  '  node cf.mjs install --home DIR --origin URL --mode caddy|nginx [--upstream 3110] [--offline]\n' +
  '  node cf.mjs start|stop|status|code --home DIR\n' +
  '  node cf.mjs renderer --home DIR (--image sha256:<64 hex digits> | --disable)\n' +
  '    Enable a locally built renderer on a running installation. No download. Check with status.\n' +
  '  node cf.mjs autocomplete --home DIR (--direct google-web | --disable)\n' +
  '    Only change suggestions. Each confirmed request sends terms to Google.\n' +
  '  node cf.mjs providers --home DIR < private-provider-config.json\n' +
  '  node cf.mjs providers --home DIR --disable\n' +
  '    Replace optional data sources. See templates/providers.md for the private JSON format.\n' +
  '  node cf.mjs tracking --home DIR [--offline | --disable]\n' +
  '    Configure internal website analytics. See templates/tracking.md.\n' +
  '  node cf.mjs site --home DIR --origin http://site.example --directory PUBLIC_HTML --email OWNER --organization ID\n' +
  '  node cf.mjs approve-https-lab --home DIR --email OWNER --organization ID --workspace ID --origin https://site.example --slot N --minutes N --confirm\n' +
  '    Approve the exact isolated test site for up to 1440 minutes and print the browser profile. No public traffic.\n' +
  '  node cf.mjs revoke-https-lab --home DIR --email OWNER --organization ID --workspace ID --grant ID\n' +
  '  node cf.mjs approve-public-https --home DIR --email OWNER --organization ID --workspace ID --origin HTTPS_ORIGIN --minutes N [--verification-directory DIR] [--repeat hourly|daily|weekly] --confirm\n' +
  '    Single runs allow up to 1440 minutes. A schedule needs a separate confirmation in the app. Hourly, daily and weekly profiles expire within 1, 7 and 28 days. Configure isolated egress separately.\n' +
  '  node cf.mjs revoke-public-https --home DIR --email OWNER --organization ID --workspace ID --grant ID\n' +
  '  node cf.mjs erase --home DIR --email OWNER --organization ID --workspace ID --package ID --confirm\n' +
  '  node cf.mjs reset --home DIR --email EMAIL < password-file\n' +
  '  node cf.mjs reader --home DIR --email EMAIL --workspace ID < password-file\n' +
  '  node cf.mjs grant --home DIR --kind mcp|api --email EMAIL --workspace ID --client NAME\n' +
  '  node cf.mjs revoke --home DIR --grant ID\n' +
  '  node cf.mjs update --home DIR --archive FILE [--key FILE] [--offline]\n' +
  '  node cf.mjs backup --home DIR --archive FILE [--key FILE]\n' +
  '  node cf.mjs snapshot --home DIR --directory DIR [--key FILE]\n' +
  '  node cf.mjs restore --home NEW_DIR --archive FILE --key FILE --origin URL --mode caddy|nginx [--offline]\n' +
  '  node cf.mjs verify-backup --home DIR --archive FILE [--key FILE]\n' +
  '  node cf.mjs candidates --home NEW_DIR --email EMAIL\n' +
  '  node cf.mjs resume --home NEW_DIR (--from OLD_DIR | --source-lost) --email OPERATOR [--organization ID] --reconciled [--receipt HASH] < new-password-file\n' +
  '  node cf.mjs recover-organization --home NEW_DIR --email OWNER --organization ID --reconciled [--new-password < new-password-file]\n' +
  '    When the source is lost, independently confirm --verified-operator ACCOUNT_ID on resume\n' +
  '    and --verified-owner ORGANIZATION_ID:ACCOUNT_ID for each selected organization.'
const string = { type: 'string' } as const
const flag = { type: 'boolean' } as const
async function required(label: string, value: string | undefined) {
  if (value) return value
  if (!process.stdin.isTTY) throw new Error('Provide ' + label)
  const prompt = createInterface({ input: process.stdin, output: process.stdout })
  try {
    return (await prompt.question(label + ' ')).trim()
  } finally {
    prompt.close()
  }
}
async function readPassword() {
  if (process.stdin.isTTY) throw new Error('Supply the new password on standard input')
  process.stdin.setEncoding('utf8')
  let input = ''
  for await (const part of process.stdin) {
    if (typeof part !== 'string' || input.length + part.length > 130)
      throw new Error('Invalid password input')
    input += part
  }
  return z
    .string()
    .min(12)
    .max(128)
    .regex(/^[^\n\r]+$/)
    .parse(input.replace(/\r?\n$/, ''))
}
async function main() {
  const { values: v, positionals } = parseArgs({
    options: {
      home: string,
      origin: string,
      mode: string,
      upstream: string,
      key: string,
      archive: string,
      directory: string,
      'verification-directory': string,
      organization: string,
      reconciled: flag,
      from: string,
      'source-lost': flag,
      'verified-operator': string,
      'verified-owner': string,
      'new-password': flag,
      receipt: { type: 'string', multiple: true },
      offline: flag,
      disable: flag,
      image: string,
      direct: string,
      email: string,
      workspace: string,
      slot: string,
      minutes: string,
      repeat: string,
      package: string,
      confirm: flag,
      client: string,
      grant: string,
      kind: string,
      help: flag,
    },
    allowPositionals: true,
  })
  const [action] = positionals
  if (!action || v.help) {
    console.log(help)
    return
  }
  if (positionals.length !== 1) throw new Error('Use one command at a time')
  if (v.image !== undefined && action !== 'renderer') throw new Error('Use --image with renderer only')
  const renderer = action === 'renderer' ? rendererSelection(v) : undefined
  if (v.direct !== undefined && action !== 'autocomplete')
    throw new Error('Use --direct with autocomplete only')
  if (
    action === 'autocomplete' &&
    (Object.keys(v).some((k) => !['direct', 'home', 'disable'].includes(k)) ||
      (v.disable ? v.direct !== undefined : v.direct !== 'google-web'))
  )
    throw new Error('Choose exactly one of --direct google-web or --disable')
  const home = resolve(v.home ?? '.local/crawlfoundry')
  localEngine()
  await using lock = await lockInstallation(home)
  void lock
  if (action === 'install' || action === 'restore') {
    const origin = await required('Public origin', v.origin)
    const mode = Mode.parse(await required('Proxy (caddy/nginx)', v.mode))
    const port = z.coerce
      .number()
      .int()
      .min(1024)
      .max(65535)
      .parse(v.upstream ?? 3110)
    if (action === 'restore') {
      const archive = resolve(z.string().min(1).parse(v.archive))
      const key = resolve(z.string().min(1).parse(v.key))
      const result = await restoreInto(home, archive, key, origin, mode, port, Boolean(v.offline))
      console.log(JSON.stringify(result))
      console.log('Quarantined. Reconcile changes, revocations and erasures before resume.')
      return
    }
    const marker = join(home, 'initializing')
    const i = existsSync(marker)
      ? open(home)
      : prepare(home, origin, mode, port, Boolean(v.offline), true)
    if (
      readFileSync(marker, 'utf8') !== i.id ||
      i.origin !== origin ||
      i.mode !== mode ||
      i.port !== port ||
      i.version !== release.version
    )
      throw new Error('Resume installation with the same package and settings')
    await ensureKey(v.key ? resolve(v.key) : defaultKey(i))
    console.log(JSON.stringify(capacity(i)))
    console.log('Starting isolated database')
    firstDatabase(i)
    console.log('Installing schema')
    control(i, { action: 'migrate' })
    console.log('Starting services')
    up(i)
    if (i.mode === 'nginx')
      console.log('Install the generated nginx-location.conf in your HTTPS server.')
    const ticket = z.string().parse(control(i, { action: 'code' }).code)
    unlinkSync(marker)
    console.log('Open ' + origin + ' and enter the one-time setup code (15 minutes).')
    console.log(
      'After setup, optional services: tracking for internal analytics, autocomplete for web suggestions. See --help.',
    )
    console.log(ticket)
    return
  }
  const i = open(home)
  if (existsSync(join(home, 'initializing')) && action !== 'stop')
    throw new Error('Repeat the install command to finish setup')
  if (action !== 'stop') requireActiveSource(home)
  if (updating(i) && !['update', 'status', 'stop'].includes(action))
    throw new Error('Resume the interrupted update first')
  const recovered = existsSync(join(home, 'restored.json'))
  const marker = join(home, 'approved')
  const approved = recovered && existsSync(marker) && readFileSync(marker, 'utf8') === i.epoch
  if (recovered && !approved && !['status', 'stop', 'start', 'candidates', 'resume'].includes(action))
    throw new Error('Restore awaits reconciliation')
  switch (action) {
    case 'renderer':
      setRenderer(i, renderer)
      console.log(renderer ? 'Isolated renderer enabled.' : 'Renderer disabled.')
      return
    case 'tracking': {
      if (v.disable && v.offline) throw new Error('Select either --disable or --offline')
      if (!v.disable) {
        const status = control(i, { action: 'status' })
        if (!status.installed || status.paused)
          throw new Error('Complete installation before enabling tracking')
      }
      setTracking(i, !!v.disable, !!v.offline)
      console.log(v.disable ? 'Internal tracking disabled.' : 'Internal tracking enabled.')
      return
    }
    case 'autocomplete': {
      setAutocomplete(i, !v.disable)
      console.log(
        v.disable
          ? 'Autocomplete disabled.'
          : 'Direct Google Web suggestions configured. Confirm each request in the app.',
      )
      return
    }
    case 'providers': {
      if (!v.disable && process.stdin.isTTY)
        throw new Error('Supply private provider settings on standard input')
      const settings = v.disable ? undefined : await readProviders(process.stdin)
      setProviders(i, settings)
      console.log(settings ? 'Provider settings replaced.' : 'Optional provider access disabled.')
      if (settings?.google) {
        console.log('Register the exact OAuth redirect URI ' + i.origin + '/api/v1/google/callback')
        if (i.mode === 'nginx')
          console.log(
            'Confirm that the generated Nginx snippet is active before connecting Google accounts.',
          )
      }
      return
    }
    case 'approve-public-https':
    case 'approve-https-lab': {
      const lab = action === 'approve-https-lab'
      if (lab && v.repeat !== undefined) throw new Error('Schedules require a public HTTPS approval')
      const directory = v['verification-directory']
      if (directory !== undefined && (!directory || lab))
        throw new Error('Verification files require a public HTTPS site and an existing directory')
      const path = directory && resolve(directory, verificationPath.slice(1))
      if (path && existsSync(path))
        throw new Error('Choose a directory without a previous verification file')
      const origin = (lab ? HttpsOrigin : PublicHttpsOrigin).parse(v.origin)
      if (!v.confirm || i.preview || new URL(origin).hostname === new URL(i.origin).hostname)
        throw new Error('Confirm an isolated HTTPS target with a distinct hostname and no HTTP preview')
      const result = control(i, {
        action,
        email: v.email,
        organization: v.organization,
        workspace: v.workspace,
        origin,
        ...(path ? { verification: 'file' } : {}),
        ...(v.repeat !== undefined ? { cadence: PublicCadence.parse(v.repeat) } : {}),
        ...(lab
          ? {
              slot: Number(
                z
                  .string()
                  .regex(/^\d{1,2}$/)
                  .parse(v.slot),
              ),
            }
          : {}),
        minutes: Number(
          z
            .string()
            .regex(/^\d{1,5}$/)
            .parse(v.minutes),
        ),
        confirmed: true,
      })
      const profile = (lab ? HttpsProfile : PublicHttpsProfile).parse(result.profile)
      if (path) {
        try {
          writeFileSync(
            path,
            z
              .string()
              .regex(/^[0-9a-f]{64}$/)
              .parse(result.file) + '\n',
            { flag: 'wx', mode: 0o600 },
          )
        } catch {
          control(i, {
            action: 'revoke-public-https',
            email: v.email,
            organization: v.organization,
            workspace: v.workspace,
            approvalId: profile.approvalId,
          })
          throw new Error('Could not write the verification file. The approval was revoked.')
        }
      }
      console.log(JSON.stringify(profile))
      return
    }
    case 'revoke-public-https':
    case 'revoke-https-lab':
      console.log(
        JSON.stringify(
          control(i, {
            action,
            email: v.email,
            organization: v.organization,
            workspace: v.workspace,
            approvalId: v.grant,
          }),
        ),
      )
      return
    case 'site': {
      const { command, next, save, undo } = previewSettings(
        i,
        v.email,
        v.organization,
        v.origin,
        v.directory,
      )
      if (control(i, { ...command, activate: false }).ready !== true)
        throw new Error('Check site authorization')
      save()
      try {
        up(next)
        const result = control(next, { ...command, activate: true })
        console.log(
          JSON.stringify({ workspace: z.uuid().parse(result.workspace), origin: command.origin }),
        )
      } catch (error) {
        stopPreview(next)
        if (!i.preview) {
          undo()
          up(i)
        }
        throw error
      }
      return
    }
    case 'erase': {
      if (!v.confirm)
        throw new Error('Confirm permanent removal of this package and its evidence with --confirm')
      console.log(
        JSON.stringify(
          control(i, {
            action,
            workspace: v.workspace,
            organization: v.organization,
            email: v.email,
            package: v.package,
            confirmed: true,
          }),
        ),
      )
      return
    }
    case 'update': {
      const path = resolve(z.string().min(1).parse(v.archive))
      console.log(
        JSON.stringify(
          await update(i, path, v.key ? resolve(v.key) : defaultKey(i), Boolean(v.offline)),
        ),
      )
      return
    }
    case 'candidates':
      recoveryInfo(i)
      databaseOnly(i)
      console.log(JSON.stringify(control(i, { action, email: v.email })))
      return
    case 'verify-backup':
    case 'snapshot':
    case 'backup': {
      const path =
        action === 'snapshot'
          ? join(resolve(z.string().min(1).parse(v.directory)), i.id + '-' + Date.now() + '.cfb')
          : resolve(z.string().min(1).parse(v.archive))
      const key = v.key ? resolve(v.key) : defaultKey(i)
      try {
        const saved = action === 'verify-backup' ? undefined : await backup(i, path, key)
        const checked = action === 'backup' ? undefined : await verifyArchive(i, path, key)
        console.log(JSON.stringify({ saved, checked }))
      } catch (error) {
        try {
          control(i, { action: 'backup_failed' })
        } catch {
          console.error('Could not record backup failure')
        }
        throw error
      }
      return
    }
    case 'resume': {
      const { source, at } = recoveryInfo(i)
      if (approved) throw new Error('Recovery already approved. Use start.')
      if (Boolean(v.from) === Boolean(v['source-lost']))
        throw new Error('Select exactly one prior source option')
      if (!v.reconciled) throw new Error('Confirm reconciliation explicitly')
      const password = await readPassword()
      const email = z.email().toLowerCase().parse(v.email)
      const organization = z.uuid().toLowerCase().optional().parse(v.organization)
      databaseOnly(i)
      const before = control(i, { action: 'status' })
      if (!before.paused)
        throw new Error(
          'Recovery was already committed. Use start to finish or reset to replace the password later.',
        )
      await using sourceLock = v.from ? await lockInstallation(resolve(v.from)) : null
      void sourceLock
      const supplied = z.array(z.string().regex(/^[0-9a-f]{64}$/)).parse(v.receipt ?? [])
      const { receipts: previous, admission } = retirePrevious(i, v.from, Boolean(v['source-lost']), {
        email,
        organization,
        verifiedOperator: v['verified-operator'],
        verifiedOwner: v['verified-owner'],
      })
      inactive(source)
      const receipts = recoveryReceipts(home, i.epoch, [...previous, ...supplied])
      for (let start = 0; start < receipts.length; start += 32) {
        control(i, {
          action: 'replay',
          ...admission,
          receipts: receipts.slice(start, start + 32),
        })
      }
      control(i, { action, ...admission, backupAt: at, reconciled: true, password })
      atomicFile(marker, i.epoch)
      up(i)
      console.log(i.origin)
      return
    }
    case 'recover-organization': {
      if (
        !approved ||
        !v.reconciled ||
        v.from ||
        v['source-lost'] ||
        v['verified-operator'] !== undefined
      )
        throw new Error('Resume recovery first and verify one organization explicitly')
      const { source } = recoveryInfo(i)
      inactive(source)
      const organization = z.uuid().toLowerCase().parse(v.organization)
      const ownerProof = organizationProof(readRoles(i, source), organization, v['verified-owner'])
      const result = control(i, {
        action,
        email: z.email().toLowerCase().parse(v.email),
        organization,
        ownerProof,
        reconciled: true,
        ...(v['new-password'] ? { password: await readPassword() } : {}),
      })
      if (result.released !== true) throw new Error('Organization approval failed')
      console.log('The confirmed owner can sign in to this organization.')
      return
    }
    case 'start':
      if (recovered) {
        const { source, at } = recoveryInfo(i)
        inactive(source)
        if (!approved) {
          // A crash between database commit and the local marker must not
          // silently accept a different recovery password or receipt list.
          databaseOnly(i)
          if (control(i, { action: 'approved', backupAt: at }).approved !== true)
            throw new Error('Restore awaits reconciliation')
          atomicFile(marker, i.epoch)
        }
      }
      if (!up(i)) process.exitCode = 2
      console.log(i.origin)
      return
    case 'stop':
      down(i)
      return
    case 'status': {
      const { healthy, results } = diagnose(i)
      console.log(JSON.stringify(results, null, 2))
      if (!healthy) process.exitCode = 2
      return
    }
    case 'code':
      console.log(z.string().parse(control(i, { action }).code))
      return
    case 'reader':
    case 'reset':
      control(i, {
        action,
        email: v.email,
        ...(action === 'reader' ? { workspace: v.workspace } : {}),
        password: await readPassword(),
      })
      return
    case 'grant':
      console.log(
        JSON.stringify(
          control(i, {
            action,
            email: v.email,
            workspace: v.workspace,
            client: v.client,
            kind: v.kind,
            origin: i.origin,
          }),
        ),
      )
      return
    case 'revoke':
      control(i, { action, id: v.grant })
      return
    default:
      throw new Error('Unknown command. Use --help.')
  }
}
main().catch((e: unknown) => {
  console.error(
    e instanceof Error && e.constructor === Error
      ? e.message
      : 'Check the private configuration and command arguments.',
  )
  process.exitCode = 1
})
