import { resolve, join } from 'node:path'
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { ensureKey } from './archive.ts'
import { lockInstallation } from './lock.ts'
import { update, updating } from './update.ts'
import { checkUpdate } from './check-update.ts'
import { updateChannel } from './update-channel.ts'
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
import { supplierCommand } from './supplier-contract.ts'
import { agentSellerCommand } from './agent-contract.ts'
import { recoveryReceipts } from './receipts.ts'
import { agentReceipt, matchAgentReceipt } from './agent-receipt.ts'
import { checkInvoice } from './invoice.ts'
import { redeliver } from './redeliver.ts'
import { prepareBankCommand, compareStatement } from './bank.ts'
import { isolateAgent, startAgent, stopAgent } from './agent.ts'
import { checkRepository, requireRepositoryHost } from './sandbox/check.ts'
import { repositoryPhase, requireRepositoryIdle } from './sandbox/prepare.ts'
import { startRepository, stopRepository } from './sandbox/runtime.ts'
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
import { MapProfile } from '@crawlfoundry/contracts/documents'
import { Mode, open, prepare } from './config.ts'
import { readProviders } from './providers.ts'
import { setTracking } from './tracking-control.ts'
import { rendererSelection } from './renderer.ts'
import {
  control,
  automaticUpdateReady,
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
  setMapProfile,
} from './control.ts'

const help =
  'Crawl Foundry ' +
  release.version +
  '\n' +
  '  node cf.mjs install --home DIR --origin URL --mode caddy|nginx [--upstream 3110] [--offline]\n' +
  '  node cf.mjs start|stop|status|code --home DIR\n' +
  '  node cf.mjs agent-isolate --home DIR --confirm   (stopped installation)\n' +
  '  node cf.mjs agent-start --home DIR --confirm     (eligible jobs can spend money)\n' +
  '  node cf.mjs agent-stop --home DIR               (keeps isolated keys)\n' +
  '  node cf.mjs repository-check --home DIR         (read-only local preflight, no jobs)\n' +
  '  node cf.mjs repository-start --home DIR --confirm (eligible jobs can spend money)\n' +
  '  node cf.mjs repository-stop --home DIR          (restore the regular app profile)\n' +
  '  node cf.mjs redeliver --home DIR --email OPERATOR --organization ID --workspace ID --order ID [--area|--review-all] --confirm\n' +
  '  node cf.mjs check-invoice --home DIR --email OPERATOR --organization ID --workspace ID --receipt FILE\n' +
  '  node cf.mjs check-statement --home DIR --email OPERATOR --organization ID --workspace ID --receipt FILE\n' +
  '  node cf.mjs record-payment --home DIR --email OPERATOR --organization ID --workspace ID --receipt FILE --confirm\n' +
  '  node cf.mjs approve-cloud-funding --home DIR --email OPERATOR --organization ID --workspace ID --receipt FILE --confirm\n' +
  '  node cf.mjs credit-cloud-payment --home DIR --email OPERATOR --organization ID --workspace ID --grant ID --receipt FILE --confirm\n' +
  '  node cf.mjs continue-connect-book --home DIR --email OPERATOR --organization ID --workspace ID --grant ID --receipt FILE --confirm\n' +
  '  node cf.mjs revoke-cloud-funding --home DIR --email OPERATOR --organization ID --workspace ID --grant ID --confirm\n' +
  '  node cf.mjs approve-agent-seller --home DIR --email OPERATOR --organization ID --workspace ID --receipt SELLER --receipt MODEL --receipt DISCLOSURE --confirm < terms.json\n' +
  '  node cf.mjs revoke-agent-seller --home DIR --email OPERATOR --organization ID --workspace ID --grant ID --confirm\n' +
  '  node cf.mjs agent-receipts --home DIR --email OPERATOR --organization ID --workspace ID [--receipt FILE --confirm]\n' +
  '  node cf.mjs reconcile-agent --home DIR --email OPERATOR --organization ID --workspace ID --receipt FILE --confirm < match.json\n' +
  '  node cf.mjs maps --home DIR < map-profile.json\n' +
  '  node cf.mjs renderer --home DIR (--image sha256:<64 hex digits> | --disable)\n' +
  '    Enable a locally built renderer on a running installation. No download. Check with status.\n' +
  '  node cf.mjs autocomplete --home DIR (--direct google-web | --disable)\n' +
  '    Only change suggestions. Each confirmed request sends terms to Google.\n' +
  '  node cf.mjs providers --home DIR [--confirm] < private-provider-config.json\n' +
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
  '  node cf.mjs approve-supplier --home DIR --receipt FILE --confirm < scope.json\n' +
  '  node cf.mjs revoke-supplier --home DIR --grant ID --confirm\n' +
  '  node cf.mjs check-update --home DIR --package DIST\n' +
  '    Preview a local signed release without installing it. Use the current controller.\n' +
  '  node cf.mjs check-channel --home DIR --source DIR_OR_HTTPS [--offline] [--notify | --trust-key SHA256 --confirm]\n' +
  '  node cf.mjs apply-channel --home DIR --source DIR_OR_HTTPS --archive FILE [--key FILE] [--offline]\n' +
  '    Choose --sequence N --confirm after preview, or --automatic with an explicit policy and UTC window.\n' +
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
async function readInput(limit: number) {
  if (process.stdin.isTTY) throw new Error('Supply a private file on standard input')
  process.stdin.setEncoding('utf8')
  let input = ''
  for await (const part of process.stdin) {
    if (typeof part !== 'string' || input.length + part.length > limit)
      throw new Error('Invalid input size')
    input += part
  }
  return input
}
async function readPassword() {
  const input = await readInput(130)
  return z
    .string()
    .min(12)
    .max(128)
    .regex(/^[^\n\r]+$/)
    .parse(input.replace(/\r?\n$/, ''))
}
function argumentsForCommand() {
  return parseArgs({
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
      order: string,
      'review-all': flag,
      area: flag,
      slot: string,
      minutes: string,
      repeat: string,
      package: string,
      source: string,
      sequence: string,
      automatic: flag,
      notify: flag,
      'trust-key': string,
      confirm: flag,
      client: string,
      grant: string,
      kind: string,
      help: flag,
    },
    allowPositionals: true,
  })
}
type Options = ReturnType<typeof argumentsForCommand>['values']

function validateOptions(action: string, v: Options, positionals: string[]) {
  if (action !== 'redeliver' && (v.order !== undefined || v['review-all'] || v.area))
    throw new Error('Use --order, --area and --review-all only for redeliver')
  if (positionals.length !== 1) throw new Error('Use one command at a time')
  if (['repository-check', 'repository-start', 'repository-stop'].includes(action)) {
    const start = action === 'repository-start'
    if (!v.home || !!v.confirm !== start || Object.keys(v).some((k) => k !== 'home' && k !== 'confirm'))
      throw new Error('Use --home DIR and add --confirm only for repository-start')
    requireRepositoryHost(action !== 'repository-stop')
  }
  if (
    action !== 'check-channel' &&
    action !== 'apply-channel' &&
    (v.source !== undefined ||
      v.sequence !== undefined ||
      v.automatic ||
      v.notify ||
      v['trust-key'] !== undefined)
  )
    throw new Error('Use channel options only with check-channel or apply-channel')
  if (['agent-isolate', 'agent-start', 'agent-stop'].includes(action)) {
    const confirm = action !== 'agent-stop'
    if (Object.keys(v).some((k) => k !== 'home' && k !== 'confirm') || !!v.confirm !== confirm)
      throw new Error('Use --confirm only for agent-isolate and agent-start. See --help.')
  }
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
  return renderer
}

async function provision(action: 'install' | 'restore', home: string, v: Options) {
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
  const i = existsSync(marker) ? open(home) : prepare(home, origin, mode, port, Boolean(v.offline), true)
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
  if (i.mode === 'nginx') console.log('Install the generated nginx-location.conf in your HTTPS server.')
  const ticket = z.string().parse(control(i, { action: 'code' }).code)
  unlinkSync(marker)
  console.log('Open ' + origin + ' and enter the one-time setup code (15 minutes).')
  console.log(
    'After setup, optional services: tracking for internal analytics, autocomplete for web suggestions. See --help.',
  )
  console.log(ticket)
}

const recoveryPending =
  'Restore awaits reconciliation. Review candidates, changes and revocations, then use resume.'
function installationFor(action: string, home: string) {
  const i = open(home)
  // Only a full stop guarantees that the regular app will not be restored.
  const stopping = action === 'stop'
  if (existsSync(join(home, 'initializing')) && !stopping)
    throw new Error('Repeat the install command to finish setup')
  if (!stopping) requireActiveSource(home)
  if (updating(i) && !stopping && !['update', 'status'].includes(action))
    throw new Error('Resume the interrupted update first')
  const recovered = existsSync(join(home, 'restored.json'))
  const marker = join(home, 'approved')
  const approved = recovered && existsSync(marker) && readFileSync(marker, 'utf8') === i.epoch
  if (
    recovered &&
    !approved &&
    !stopping &&
    !['status', 'start', 'candidates', 'resume'].includes(action)
  )
    throw new Error(recoveryPending)
  if (
    [
      'start',
      'agent-isolate',
      'agent-start',
      'providers',
      'autocomplete',
      'tracking',
      'renderer',
      'maps',
      'site',
      'resume',
    ].includes(action)
  )
    requireRepositoryIdle(i)
  return { i, recovered, marker, approved }
}

type Context = ReturnType<typeof installationFor> & {
  v: Options
  renderer: ReturnType<typeof validateOptions>
}
type Handler = (context: Context) => void | Promise<void>
const commands = new Map<string, Handler>()

function register<A extends string>(
  actions: A[],
  run: (context: Context, action: A) => void | Promise<void>,
) {
  for (const action of actions) {
    if (commands.has(action)) throw new Error('Duplicate operator command')
    commands.set(action, (context) => run(context, action))
  }
}

async function main() {
  const { values: v, positionals } = argumentsForCommand()
  const [action] = positionals
  if (!action || v.help) {
    console.log(help)
    return
  }
  const renderer = validateOptions(action, v, positionals)
  const home = resolve(v.home ?? '.local/crawlfoundry')
  localEngine()
  await using lock = await lockInstallation(home)
  void lock
  if (action === 'install' || action === 'restore') {
    await provision(action, home, v)
    return
  }
  const state = installationFor(action, home)
  const run = commands.get(action)
  if (!run) throw new Error('Unknown command. Use --help.')
  // Hold the installation lock until the handler and any recovery locks have finished.
  await run({ ...state, v, renderer })
}

// Written approvals, payments and receipts
register(['approve-agent-seller', 'revoke-agent-seller'], async ({ i, v }, action) => {
  const { command, result } = agentSellerCommand(
    action,
    v,
    i.epoch,
    action === 'approve-agent-seller' ? await readInput(2048) : undefined,
  )
  console.log(JSON.stringify(result.parse(control(i, command))))
})

register(['approve-supplier', 'revoke-supplier'], async ({ i, v }, action) => {
  const request = supplierCommand(
    action,
    v,
    i.epoch,
    action === 'approve-supplier' ? await readInput(2048) : undefined,
  )
  console.log(JSON.stringify(control(i, request)))
})

register(
  [
    'check-statement',
    'approve-cloud-funding',
    'credit-cloud-payment',
    'continue-connect-book',
    'revoke-cloud-funding',
    'record-payment',
  ],
  ({ i, v }, action) => {
    const bank = prepareBankCommand(action, v)
    const result = control(i, bank.command)
    if (bank.action !== 'check-statement') console.log(JSON.stringify(result))
    else {
      const report = compareStatement(bank, result)
      console.log(JSON.stringify(report))
      if (!report.matched) process.exitCode = 2
    }
  },
)

register(['redeliver'], ({ i, v }) => {
  console.log(JSON.stringify(redeliver(i, v)))
})

register(['check-invoice'], ({ i, v }, action) => {
  const report = checkInvoice(v, (query) => control(i, { action, ...query }))
  console.log(JSON.stringify(report))
  if (!report.matched) process.exitCode = 2
})

register(['agent-receipts', 'reconcile-agent'], async ({ i, v }, action) => {
  const owner = { email: v.email, organization: v.organization, workspace: v.workspace }
  if (action === 'agent-receipts') {
    const review = control(i, { action, ...owner })
    if (!v.receipt) {
      console.log(JSON.stringify(review))
      return
    }
    const receipt = matchAgentReceipt(v.receipt, v.confirm, owner, review)
    const result = receipt
      ? control(i, { action: 'reconcile-agent', ...owner, confirmed: true, receipt })
      : { status: 'unmatched' }
    console.log(JSON.stringify(result))
    return
  }
  if (!v.confirm) throw new Error('Verify the original receipt and confirm with --confirm')
  const receipt = agentReceipt(v.receipt, await readInput(2048))
  console.log(JSON.stringify(control(i, { action, ...owner, confirmed: true, receipt })))
})

// Optional services and agent isolation
register(['repository-check'], async ({ i }) => {
  if (repositoryPhase(i) !== 'idle') throw new Error('Run repository-stop before checking a fresh start')
  console.log(JSON.stringify(await checkRepository(i)))
})

register(['repository-start', 'repository-stop'], async ({ i }, action) => {
  const result = action === 'repository-start' ? await startRepository(i) : await stopRepository(i)
  console.log(JSON.stringify(result))
})

register(['agent-isolate'], ({ i }) => {
  isolateAgent(i)
  console.log('Isolated key mode saved. Restart the app and re-enter the OpenRouter key.')
})

register(['agent-start'], ({ i }) => {
  startAgent(i)
  console.log('Agent service started.')
})

register(['agent-stop'], async ({ i }) => {
  if (i.agentKeyMode || repositoryPhase(i) !== 'idle') await stopRepository(i)
  stopAgent(i)
})

register(['maps'], async ({ i, v }) => {
  if (Object.keys(v).some((k) => k !== 'home'))
    throw new Error('Supply only --home and the map profile on stdin')
  const profile = MapProfile.parse(JSON.parse(await readInput(1024)))
  setMapProfile(i, profile)
  console.log('Street map provider: ' + profile.provider)
})

register(['renderer'], ({ i, renderer }) => {
  setRenderer(i, renderer)
  console.log(renderer ? 'Isolated renderer enabled.' : 'Renderer disabled.')
})

register(['tracking'], ({ i, v }) => {
  if (v.disable && v.offline) throw new Error('Select either --disable or --offline')
  if (!v.disable) {
    const status = control(i, { action: 'status' })
    if (!status.installed || status.paused)
      throw new Error('Complete installation before enabling tracking')
  }
  setTracking(i, !!v.disable, !!v.offline)
  console.log(v.disable ? 'Internal tracking disabled.' : 'Internal tracking enabled.')
})

register(['autocomplete'], ({ i, v }) => {
  setAutocomplete(i, !v.disable)
  console.log(
    v.disable
      ? 'Autocomplete disabled.'
      : 'Direct Google Web suggestions configured. Confirm each request in the app.',
  )
})

register(['providers'], async ({ i, v }) => {
  if (!v.disable && process.stdin.isTTY)
    throw new Error('Supply private provider settings on standard input')
  const settings = v.disable ? undefined : await readProviders(process.stdin)
  setProviders(i, settings, v.confirm)
  console.log(settings ? 'Provider settings replaced.' : 'Optional provider access disabled.')
  if (settings?.google) {
    console.log('Register the exact OAuth redirect URI ' + i.origin + '/api/v1/google/callback')
    if (i.mode === 'nginx')
      console.log(
        'Confirm that the generated Nginx snippet is active before connecting Google accounts.',
      )
  }
})

// Sites and HTTPS access
register(['approve-public-https', 'approve-https-lab'], ({ i, v }, action) => {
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
})

register(['revoke-public-https', 'revoke-https-lab'], ({ i, v }, action) => {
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
})

register(['site'], ({ i, v }) => {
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
    console.log(JSON.stringify({ workspace: z.uuid().parse(result.workspace), origin: command.origin }))
  } catch (error) {
    stopPreview(next)
    if (!i.preview) {
      undo()
      up(i)
    }
    throw error
  }
})

// Updates, backups and recovery
register(['check-channel', 'apply-channel'], async ({ i, v }, action) => {
  if (action === 'apply-channel' && !v.automatic) requireRepositoryIdle(i)
  const result = await updateChannel(
    i,
    { action, ...v },
    defaultKey(i),
    () => control(i, { action: 'status' }),
    () => automaticUpdateReady(i),
  )
  if (v.notify && (result.status === 'current' || result.status === 'announced')) return
  console.log(JSON.stringify(result, null, 2))
  if (result.status === 'unavailable' || result.status === 'deferred') process.exitCode = 2
})

register(['check-update'], ({ i, v }) => {
  const report = checkUpdate(
    i,
    resolve(z.string().min(1).parse(v.package)),
    process.env.CF_RELEASE_EVIDENCE,
    process.env.CF_RELEASE_PUBLIC_KEY,
    () => control(i, { action: 'status' }),
  )
  console.log(JSON.stringify(report, null, 2))
  if (report.compatibility !== 'compatible') process.exitCode = 2
})

register(['update'], async ({ i, v }) => {
  const path = resolve(z.string().min(1).parse(v.archive))
  console.log(
    JSON.stringify(await update(i, path, v.key ? resolve(v.key) : defaultKey(i), Boolean(v.offline))),
  )
})

register(['candidates'], ({ i, v }, action) => {
  recoveryInfo(i)
  databaseOnly(i)
  console.log(JSON.stringify(control(i, { action, email: v.email })))
})

register(['verify-backup', 'snapshot', 'backup'], async ({ i, v }, action) => {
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
})

register(['resume'], async ({ i, v, approved, marker }, action) => {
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
  if (v.from) requireRepositoryIdle(open(resolve(v.from)))
  const supplied = z.array(z.string().regex(/^[0-9a-f]{64}$/)).parse(v.receipt ?? [])
  const retired = retirePrevious(i, v.from, Boolean(v['source-lost']), {
    email,
    organization,
    verifiedOperator: v['verified-operator'],
    verifiedOwner: v['verified-owner'],
  })
  inactive(source)
  const { receipts: previous, admission } = retired
  const receipts = recoveryReceipts(i.home, i.epoch, [...previous, ...supplied])
  for (let start = 0; start < receipts.length; start += 32) {
    control(i, {
      action: 'replay',
      ...admission,
      receipts: receipts.slice(start, start + 32),
    })
  }
  control(i, {
    action,
    ...admission,
    ...('retiredConnect' in retired && { retiredConnect: retired.retiredConnect }),
    backupAt: at,
    reconciled: true,
    password,
  })
  atomicFile(marker, i.epoch)
  up(i)
  console.log(i.origin)
})

register(['recover-organization'], async ({ i, v, approved }, action) => {
  if (!approved || !v.reconciled || v.from || v['source-lost'] || v['verified-operator'] !== undefined)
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
})

// Service lifecycle
register(['start'], ({ i, recovered, approved, marker }) => {
  if (recovered) {
    const { source, at } = recoveryInfo(i)
    inactive(source)
    if (!approved) {
      // A crash between database commit and the local marker must not
      // silently accept a different recovery password or receipt list.
      databaseOnly(i)
      if (
        control(i, { action: 'status' }).paused !== false ||
        control(i, { action: 'approved', backupAt: at }).approved !== true
      )
        throw new Error(recoveryPending)
      atomicFile(marker, i.epoch)
    }
  }
  if (!up(i)) process.exitCode = 2
  console.log(i.origin)
})

register(['stop'], async ({ i }) => {
  if (i.agentKeyMode || repositoryPhase(i) !== 'idle') await stopRepository(i, false)
  down(i)
})

register(['status'], ({ i }) => {
  const { healthy, results } = diagnose(i)
  console.log(JSON.stringify(results, null, 2))
  if (!healthy) process.exitCode = 2
})

// Accounts, access and erasure
register(['code'], ({ i }, action) => {
  console.log(z.string().parse(control(i, { action }).code))
})

register(['reader', 'reset'], async ({ i, v }, action) => {
  control(i, {
    action,
    email: v.email,
    ...(action === 'reader' ? { workspace: v.workspace } : {}),
    password: await readPassword(),
  })
})

register(['grant'], ({ i, v }, action) => {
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
})

register(['revoke'], ({ i, v }, action) => {
  control(i, { action, id: v.grant })
})

register(['erase'], ({ i, v }, action) => {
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
})

// A verified successor runs under the installed controller's existing installation lock.
export { update }
if (import.meta.main)
  main().catch((e: unknown) => {
    console.error(
      e instanceof Error && e.constructor === Error
        ? e.message
        : 'Check the private configuration and command arguments.',
    )
    process.exitCode = 1
  })
