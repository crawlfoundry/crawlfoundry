import { prepareProfiles, supplierAccess } from './supplier-access.ts'
import { spawnSync } from 'node:child_process'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chmodSync, copyFileSync, existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import {
  changeBackups,
  exportBackups,
  optionalBackup,
  provisionBackupKey,
  startBackups,
  stopBackups,
} from './backup-host.ts'
import { ensureKey } from './archive.ts'
import { previewRecovery } from './backup-readiness.ts'
import { lockInstallation } from './lock.ts'
import { exportWal, maintainWal } from './wal.ts'
import { requireWalIdle } from './wal-session.ts'
import { stopCapture } from './wal-host.ts'
import { requireOwnBuild } from './source-build.ts'
import { ownPackage } from './source-state.ts'
import { imageUpdate, update, updating } from './update.ts'
import { activeController, checkUpdate } from './check-update.ts'
import {
  commandProtocol,
  supportsCommand,
  updateChannel,
  withReleaseEvidence,
} from './update-channel.ts'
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
import type { CheckRankingProbe } from '@crawlfoundry/contracts/supplier-contract'
import { rankingPreview, rankingProbe, sealRankingKey } from '@crawlfoundry/core/provider-settings'
import { derivedProviderKey } from './mail.ts'
import {
  agreementActions,
  agreementCommand,
  checkAgreement,
  prepareAgreement,
  supplierCommand,
} from './supplier-contract.ts'
import { agentSellerCommand } from './agent-contract.ts'
import { reviewWelcomeOwner } from './welcome-owner.ts'
import { recoveryReceipts, reviewedReceipts } from './receipts.ts'
import { agentReceipt, matchAgentReceipt } from './agent-receipt.ts'
import { checkInvoice } from './invoice.ts'
import { redeliver } from './redeliver.ts'
import { prepareBankCommand, compareStatement } from './bank.ts'
import { isolateAgent, startAgent, stopAgent } from './agent.ts'
import { checkRepository } from './sandbox/check.ts'
import { repositoryPhase, requireRepositoryIdle } from './sandbox/prepare.ts'
import { startRepository, stopRepository } from './sandbox/runtime.ts'
import {
  organizationProof,
  readRecoveryReview,
  readRoles,
  requireActiveSource,
} from './recovery-roles.ts'
import { z } from 'zod'
import {
  HttpsOrigin,
  HttpsProfile,
  PublicHttpsOrigin,
  PublicHttpsProfile,
  PublicCadence,
  verificationPath,
} from '@crawlfoundry/contracts/fetch'
import { labNotice, setLab } from './lab-control.ts'
import { rendererDescription } from './renderer.ts'
import { localEngine, release } from './docker.ts'
import { requireKeptTarget } from './kept-path.ts'
import { MapProfile } from '@crawlfoundry/contracts/documents'
import { ConnectTicket, Mode, open, compose, prepare, serviceMode } from './config.ts'
import { requireOwnPort, requirePort } from './port.ts'
import { readProviders } from './providers.ts'
import { changingProviders } from './provider-change.ts'
import { setTracking } from './tracking-control.ts'
import {
  control,
  automaticUpdateReady,
  inspectSource,
  firstDatabase,
  secureDatabase,
  up,
  down,
  diagnose,
  capacity,
  databaseOnly,
  stopPreview,
  disablePreview,
  remove,
  setProviders,
  releaseConnect,
  resumeProviders,
  setAutocomplete,
  installRenderer,
  setRenderer,
  setMapProfile,
  setCrawler,
  setGithub,
} from './control.ts'
import {
  argumentsForCommand,
  required,
  help,
  localOrigin,
  place,
  validateOptions,
  type Options,
} from './cf-options.ts'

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
async function provision(action: 'install' | 'restore', home: string, v: Options) {
  const fresh = action === 'install'
  const origin = await required('Public origin', v.origin, fresh ? localOrigin : undefined)
  const mode = Mode.parse(await required('Proxy (caddy/nginx)', v.mode, fresh ? 'caddy' : undefined))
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
  const resumed = existsSync(marker)
  if (!resumed) {
    if (existsSync(join(home, 'instance.json')))
      throw new Error('Already installed in ' + home + '. Use start, or choose another ' + place + '.')
    await requirePort(origin, mode, port)
  }
  const cloud = v.cloud ? true : undefined
  const connectTicket = v.connect === undefined ? undefined : ConnectTicket.parse(v.connect)
  const i = resumed
    ? open(home)
    : prepare(home, origin, mode, port, Boolean(v.offline), true, { cloud, connectTicket })
  if (
    readFileSync(marker, 'utf8') !== i.id ||
    i.cloud !== cloud ||
    i.connectTicket !== connectTicket ||
    i.origin !== origin ||
    i.mode !== mode ||
    i.port !== port ||
    i.version !== release.version
  )
    throw new Error('Resume installation with the same package and settings')
  if (resumed) {
    requireOwnBuild(i, import.meta.dirname)
    await requireOwnPort(i)
  }
  const key = v.key ? resolve(v.key) : defaultKey(i)
  await ensureKey(key)
  await provisionBackupKey(i, key).catch(() => {
    console.warn('Check the recovery key before using automatic backups.')
  })
  console.log(JSON.stringify(capacity(i)))
  console.log('Starting isolated database')
  firstDatabase(i)
  console.log('Installing schema')
  control(i, { action: 'migrate' })
  secureDatabase(i)
  console.log('Starting services')
  up(i)
  const active = i.renderer ? open(home) : installRenderer(i, Boolean(v.offline))
  console.log('JavaScript rendering: ' + rendererDescription(active))
  if (i.mode === 'nginx') console.log('Install the generated nginx-location.conf in your HTTPS server.')
  const ticket = z.string().parse(control(i, { action: 'code' }).code)
  unlinkSync(marker)
  console.log('Open ' + origin + ' and enter the one-time setup code (15 minutes).')
  console.log(
    `Website crawls ${i.siteCrawl ? 'enabled' : 'disabled'}. See --help for crawler, tracking and autocomplete.`,
  )
  if (i.providers?.direct)
    console.log(
      'Google Web suggestions send terms, country and language as you type. Use autocomplete --disable to turn them off.',
    )
  console.log(ticket)
}

const recoveryPending =
  'Restore awaits reconciliation. Review candidates, changes and revocations, then use resume.'
// They belong to the package they are called from, which replaces the installed one.
const replacing = ['update', 'check-update', 'check-channel', 'apply-channel']
// Safe with every package when the own one is missing, as they only stop, show or copy something.
const anyBuild = [
  ...replacing,
  'stop',
  'remove',
  'status',
  'backup-export',
  'recovery-key',
  'welcome-peer',
]
function installationFor(action: string, home: string) {
  if (!existsSync(join(home, 'instance.json')))
    throw new Error('No installation in ' + home + '. Check ' + place + ' or run install first.')
  const i = open(home)
  if (i.siteCrawl && ['site', 'approve-https-lab', 'approve-public-https'].includes(action))
    throw new Error('Run crawler --disable before using another fetch profile')
  // Only a full stop guarantees that the regular app will not be restored.
  const stopping = action === 'stop' || action === 'remove'
  if (existsSync(join(home, 'initializing')) && !stopping)
    throw new Error('Repeat the install command to finish setup')
  if (!stopping) requireActiveSource(home)
  if (!stopping && action !== 'start' && changingProviders(home))
    throw new Error('Run start to finish the interrupted provider change first')
  if (updating(i) && !stopping && !['update', 'status'].includes(action))
    throw new Error('Resume the interrupted update first')
  if (!anyBuild.includes(action)) requireOwnBuild(i, import.meta.dirname)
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
      'release-connect',
      'autocomplete',
      'tracking',
      'renderer',
      'lab',
      'crawler',
      'github',
      'maps',
      'site',
      'resume',
    ].includes(action)
  )
    requireRepositoryIdle(i)
  if (['providers', 'release-connect', 'tracking', 'agent-isolate'].includes(action))
    requireWalIdle(i.home)
  return { i, recovered, marker, approved }
}

type Context = ReturnType<typeof installationFor> & {
  v: Options
  renderer: ReturnType<typeof validateOptions>
}
type Handler = (context: Context) => void | Promise<void>
const commands = new Map<string, Handler>()

function register<A extends string>(
  actions: readonly A[],
  run: (context: Context, action: A) => void | Promise<void>,
) {
  for (const action of actions) {
    if (commands.has(action)) throw new Error('Duplicate operator command')
    commands.set(action, (context) => run(context, action))
  }
}

export async function main() {
  const { values: v, positionals } = argumentsForCommand()
  const [action] = positionals
  if (!action || v.help) {
    console.log(help)
    return
  }
  const renderer = validateOptions(action, v, positionals)
  if (action === 'supplier-profiles') {
    prepareProfiles(v)
    console.log('Prepared profiles.next. Review before activation. No service changes.')
    return
  }
  if (action === 'supplier-access') {
    await supplierAccess(v)
    return
  }
  if (action === 'prepare-agreement') {
    console.log(prepareAgreement(v, await readInput(4096)))
    return
  }
  if (action === 'check-agreement') {
    console.log(JSON.stringify(checkAgreement(v, await readInput(4096))))
    return
  }
  const home = resolve(v.home ?? '.local/crawlfoundry')
  requireKeptTarget(action, v)
  localEngine()
  if (action === 'wal-export') {
    await using vault = await lockInstallation(resolve(z.string().min(1).parse(v.vault)))
    void vault
    console.log(JSON.stringify(await exportWal(v)))
    return
  }
  // dist can hold the package of another installation and changes with every build. A command
  // therefore continues in the stored package that its installation runs.
  const own = replacing.includes(action) ? undefined : ownPackage(home, import.meta.dirname)
  if (own) {
    const command = [join(own, 'cf.mjs'), ...process.argv.slice(2)]
    const { status } = spawnSync(process.execPath, command, { stdio: 'inherit', windowsHide: true })
    process.exitCode = status ?? 1
    return
  }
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
  const exclusive = [
    'backup',
    'snapshot',
    'verify-backup',
    'backup-export',
    'tracking',
    'providers',
    'release-connect',
  ].includes(action)
  const stopped = exclusive && stopBackups(state.i)
  if (action === 'start') optionalBackup(() => stopBackups(state.i))
  try {
    await run({ ...state, v, renderer })
  } finally {
    if (stopped) {
      const current = open(home)
      if (
        current.version === release.version &&
        ['tracking', 'providers', 'release-connect'].includes(action)
      )
        startBackups(current)
      else optionalBackup(() => compose(current, ['--profile', 'backup', 'start', 'backup']))
    }
  }
}

// Written approvals, payments and receipts
register(['welcome-owner'], async ({ i, v }) => {
  if (!i.cloud) throw new Error('A dedicated Cloud installation is required')
  const result = await reviewWelcomeOwner(v, (home, command) => {
    if (command.action === 'welcome-owner') return control(i, command)
    // Its own operator program answers, so the peer may run another build.
    const peer = installationFor(command.action, resolve(home)).i
    if (peer.providers?.connect?.side !== command.side)
      throw new Error('Select an active Connect installation')
    return control(peer, { ...command, organization: peer.providers.connect.organizationId })
  })
  console.log(JSON.stringify(result))
})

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

register(['probe-seranking'], async ({ i, v }) => {
  const mode = serviceMode(i)
  if (mode !== 'cloud' && !(mode === 'connect-cloud' && v.channel === 'connect'))
    throw new Error('Select the operator installation for this channel')
  if (v.channel !== 'connect' && v.channel !== 'cloud') throw new Error('Select cloud or connect')
  if (v.channel === 'cloud' && !i.providers?.cloudMetrics)
    throw new Error('Set up the Cloud market worker')
  const input = await readInput(4096)
  const check = (request: CheckRankingProbe) => control(i, request)
  if (!v.confirm) {
    console.log(JSON.stringify(await rankingPreview(i.epoch, v.channel, input, check)))
    return
  }
  const request = await rankingProbe(i.epoch, v, input, check, (apiKey) => {
    const signing = readFileSync(join(i.home, 'secrets', 'signing'), 'utf8').trim()
    return sealRankingKey(Buffer.from(derivedProviderKey(signing, i.epoch), 'hex'), apiKey)
  })
  console.log(JSON.stringify(control(i, request)))
})

register(agreementActions, async ({ i, v }, action) => {
  const request = agreementCommand(
    action,
    v,
    i.epoch,
    action === 'record-agreement' || action === 'import-agreement' ? await readInput(4096) : undefined,
  )
  const result = control(i, request)
  if (action === 'model-account') {
    const accountHash = z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .nullable()
      .parse(result.accountHash)
    console.log(JSON.stringify({ accountHash }))
  } else console.log(JSON.stringify(result))
})

register(
  [
    'check-statement',
    'approve-cloud-funding',
    'credit-cloud-payment',
    'credit-connect-payment',
    'reconcile-cloud',
    'reconcile-connect',
    'continue-connect-book',
    'revoke-cloud-funding',
    'record-payment',
  ],
  ({ i, v }, action) => {
    const bank = prepareBankCommand(action, v)
    const result = control(i, bank.command)
    if (bank.action !== 'check-statement') {
      console.log(JSON.stringify(result))
      if (result.status === 'reconciliation_required') process.exitCode = 2
    } else {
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

register(['agent-start'], ({ i, v }) => {
  startAgent(i, undefined, v.slots === undefined ? undefined : Number(v.slots))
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

register(['renderer', 'lab'], ({ i, renderer }, action) => {
  if (action === 'lab') return setLab(i, renderer)
  const active = setRenderer(i, renderer)
  console.log('JavaScript rendering: ' + rendererDescription(active))
})

register(['crawler'], ({ i, v }) => {
  setCrawler(i, v.disable ? undefined : { contact: v.contact })
  console.log(v.disable ? 'Website crawls disabled.' : 'Website crawls enabled.')
})

register(['github'], ({ i, v }) => {
  const running = setGithub(i, !v.disable)
  if (v.disable) {
    console.log('GitHub disabled. Its keys and connections stay here for the next time.')
    return
  }
  console.log(
    'GitHub service enabled. ' +
      (running ? '' : 'Run start, then open the app. ') +
      'The operator account connects GitHub in ' +
      i.origin +
      ' under Action Center, Agents.',
  )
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
      : 'Direct Google Web suggestions configured. Keyword research sends terms as you type.',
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

register(['release-connect'], ({ i, v }) => {
  releaseConnect(i, v.confirm)
  console.log(
    'The former Connect profile is gone. Connect again in the settings under Operator, Providers.',
  )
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
    ...(v['max-pages'] && { maxPages: Number(v['max-pages']) }),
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
  if (v.disable) {
    disablePreview(i)
    console.log('Isolated preview disabled. Use crawler --enable to start website crawls.')
    return
  }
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
export async function lockedChannel({ i, v }: Context, action: 'check-channel' | 'apply-channel') {
  if (i.version !== release.version) throw new Error('Require the installed channel controller')
  if (action === 'apply-channel' && !v.automatic) requireRepositoryIdle(i)
  // Share one local probe with --notify, including a failed probe.
  let status: Record<string, unknown> | null | undefined
  const readStatus = () => {
    if (status === undefined) {
      status = null
      status = control(i, { action: 'status' })
    }
    if (!status) throw new Error('Operator status unavailable')
    return status
  }
  const result = await updateChannel(
    i,
    { action, ...v },
    defaultKey(i),
    readStatus,
    () => automaticUpdateReady(i),
    inspectSource(i),
    (notice) => {
      try {
        const state = readStatus()
        if (state.updateNotice !== true)
          return console.warn('This installation has no operator preview. Use the host notification.')
        if (
          state.installed !== true ||
          state.paused !== false ||
          control(i, { action: 'update-notice', notice }).ok !== true
        )
          throw new Error('Operator preview unavailable')
      } catch {
        console.warn('Operator preview unavailable. Check the installation status and repeat --notify.')
      }
    },
  )
  if (v.notify && (result.status === 'current' || result.status === 'announced')) return
  console.log(JSON.stringify(result, null, 2))
  if (result.status === 'unavailable' || result.status === 'deferred') process.exitCode = 2
}
lockedChannel.protocol = commandProtocol

// Keep the original host command's lock while the verified installed release runs.
async function installedCommands(i: Context['i']) {
  const { controller, evidence } = activeController(i, release)
  const active = (await import(pathToFileURL(controller).href)) as {
    lockedChannel: typeof lockedChannel
    lockedBackup: typeof lockedBackup
  }
  if (!supportsCommand(active.lockedChannel))
    throw new Error('Switch to the installed channel controller')
  return { active, evidence }
}

register(['check-channel', 'apply-channel'], async (context, action) => {
  if (context.i.version === release.version) return lockedChannel(context, action)
  const { active } = await installedCommands(context.i)
  await active.lockedChannel(context, action)
})

register(['check-update'], ({ i, v }) => {
  const report = checkUpdate(
    i,
    resolve(z.string().min(1).parse(v.package)),
    process.env.CF_RELEASE_EVIDENCE,
    process.env.CF_RELEASE_PUBLIC_KEY,
    () => control(i, { action: 'status' }),
    process.env,
    inspectSource(i),
  )
  console.log(JSON.stringify(report, null, 2))
  if (report.compatibility !== 'compatible') process.exitCode = 2
})

register(['update'], async ({ i, v }) => {
  if (process.env.CRAWLFOUNDRY_IMAGE) return imageUpdate(i, v, failed)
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

register(['wal-start', 'wal-stop', 'wal-status', 'wal-point'], async ({ i, v }, action) => {
  const { home, ...args } = v
  if (!home) throw new Error('Specify the original installation')
  await using vault = await lockInstallation(resolve(z.string().min(1).parse(v.vault)))
  void vault
  const result = await maintainWal(i, { action, ...args })
  console.log(JSON.stringify(result))
  if ('overdue' in result && result.overdue) process.exitCode = 2
})

export async function lockedBackup({ i, v }: Context, action: 'verify-backup' | 'snapshot' | 'backup') {
  if (i.version !== release.version) throw new Error('Require the installed backup controller')
  labNotice(i)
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
}
lockedBackup.protocol = commandProtocol

register(['verify-backup', 'snapshot', 'backup'], async (context, action) => {
  if (context.i.version === release.version) return lockedBackup(context, action)
  const { active, evidence } = await installedCommands(context.i)
  if (!supportsCommand(active.lockedBackup)) throw new Error('Switch to the installed backup controller')
  await withReleaseEvidence(evidence, () => active.lockedBackup(context, action))
})

register(['resume'], async ({ i, v, approved, marker }, action) => {
  const { source, at } = recoveryInfo(i)
  if (approved) throw new Error('Recovery already approved. Use start.')
  if (Boolean(v.from) === Boolean(v['source-lost']))
    throw new Error('Select exactly one prior source option')
  if (!v.reconciled) throw new Error('Confirm reconciliation explicitly')
  await requireOwnPort(i)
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
  if (v.from) {
    const prior = open(resolve(v.from))
    requireRepositoryIdle(prior)
    requireWalIdle(prior.home)
  }
  const request = {
    email,
    organization,
    verifiedOperator: v['verified-operator'],
    verifiedOwner: v['verified-owner'],
    reviewFile: v['recovery-review'],
  }
  const retired = retirePrevious(i, v.from, Boolean(v['source-lost']), request, v)
  inactive(source)
  const { receipts: previous, admission } = retired
  const receipts = recoveryReceipts(i.home, i.epoch, previous)
  // Only a stopped source uses the original multi-command replay. A lost
  // source needs an atomic check of the reviewed list before approval.
  if (!admission.review) {
    for (let start = 0; start < receipts.length; start += 32)
      control(i, { action: 'replay', ...admission, receipts: receipts.slice(start, start + 32) })
  }
  control(i, {
    action,
    ...admission,
    ...(admission.review && { erasureReceipts: receipts }),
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
  const info = recoveryInfo(i)
  const { source } = info
  inactive(source)
  const organization = z.uuid().toLowerCase().parse(v.organization)
  const state = readRoles(i, source)
  const ownerProof = organizationProof(state, organization, v['verified-owner'])
  if (state.mode === 'source' && v['recovery-review'] !== undefined)
    throw new Error('Use the owner verified by the stopped source')
  const review =
    state.mode === 'manual' ? readRecoveryReview(v['recovery-review'], info, state) : undefined
  const result = control(i, {
    action,
    email: z.email().toLowerCase().parse(v.email),
    organization,
    ownerProof,
    review,
    ...(review && { erasureReceipts: reviewedReceipts(i.home, i.epoch, v, review) }),
    reconciled: true,
    ...(v['new-password'] ? { password: await readPassword() } : {}),
  })
  if (result.released !== true) throw new Error('Organization approval failed')
  console.log('The confirmed owner can sign in to this organization.')
})

// Service lifecycle
register(['start'], async ({ i, v, recovered, approved, marker }) => {
  await requireOwnPort(i)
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
  const current = resumeProviders(i)
  if (!up(current, !!v.offline)) process.exitCode = 2
  else if (!current.renderer && (current.rendererLocal || current.rendererState === 'sandbox')) {
    const active = installRenderer(current, true)
    console.log('JavaScript rendering: ' + rendererDescription(active))
  }
  console.log(i.origin)
})

register(['stop'], async ({ i }) => {
  if (i.agentKeyMode || repositoryPhase(i) !== 'idle') await stopRepository(i, false)
  try {
    stopCapture(i)
  } finally {
    down(i)
  }
})

register(['check-recovery'], ({ i }) => {
  const report = previewRecovery(release.schema, () =>
    i.version === release.version ? control(i, { action: 'status', recovery: true }) : undefined,
  )
  console.log(JSON.stringify(report))
  if (report.status !== 'clear') process.exitCode = 2
})

register(['remove'], ({ i, v }) => {
  if (!v.confirm) throw new Error('This deletes the database. Take a backup first, then add --confirm.')
  remove(i)
  console.log('Removed ' + i.id + '. The recovery key remains at ' + defaultKey(i))
})

register(['backup-auto'], ({ i, v }) => changeBackups(i, !!v.disable, v.directory))
register(['backup-export'], ({ i, v }) => {
  console.log(exportBackups(i, z.string().min(1).parse(v.directory)))
})
register(['recovery-key'], ({ i, v }) => {
  const target = join(resolve(z.string().min(1).parse(v.directory)), i.id + '.key')
  if (existsSync(target)) throw new Error('The key already exists in that directory')
  copyFileSync(defaultKey(i), target)
  if (process.platform !== 'win32') chmodSync(target, 0o600)
  console.log('Recovery key copied to ' + target + '. Keep it apart from the backups.')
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
export function failed(e: unknown) {
  console.error(
    e instanceof Error && e.constructor === Error
      ? e.message
      : 'Check the private configuration and command arguments.',
  )
  process.exitCode = 1
}
if (import.meta.main) main().catch(failed)
