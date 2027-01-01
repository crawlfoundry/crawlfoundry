import { createInterface } from 'node:readline/promises'
import { requireRepositoryHost } from './sandbox/check.ts'
import { parseArgs } from 'node:util'
import { release } from './docker.ts'
import { rendererSelection } from './renderer.ts'

export const localOrigin = 'http://127.0.0.1:3100'
const helpText =
  'Crawl Foundry ' +
  release.version +
  '\n' +
  '  node cf.mjs install [--home DIR] [--origin URL] [--mode caddy|nginx] [--upstream 3110] [--offline] [--connect CODE] [--cloud --confirm]\n' +
  '    Defaults: --home .local/crawlfoundry --origin ' +
  localOrigin +
  ' --mode caddy\n' +
  '    Setup checks automatic backups. You can continue while the first backup is pending.\n' +
  '    Agent and backup notices use the operator account language, or both languages if unset.\n' +
  '  node cf.mjs start|stop|status|code --home DIR\n' +
  '  node cf.mjs recovery-key --home DIR --directory DIR   (copies the key needed to restore backups)\n' +
  '  node cf.mjs remove --home DIR --confirm   (deletes services and database, keeps the recovery key)\n' +
  '  node cf.mjs agent-isolate --home DIR --confirm   (stopped installation)\n' +
  '  node cf.mjs agent-start --home DIR [--slots 1..8] --confirm  (default 2, eligible jobs can spend money)\n' +
  '  node cf.mjs agent-stop --home DIR               (keeps isolated keys)\n' +
  '  node cf.mjs repository-check --home DIR         (read-only local preflight, no jobs)\n' +
  '  node cf.mjs repository-start --home DIR --confirm (eligible jobs can spend money)\n' +
  '  node cf.mjs repository-stop --home DIR          (restore the regular app profile)\n' +
  '  node cf.mjs redeliver --home DIR --email OPERATOR --organization ID --workspace ID --order UUID|REF [--area|--review-all|--discovery] --confirm\n' +
  '  node cf.mjs check-invoice --home DIR --email OPERATOR --organization ID --workspace ID [--grant ID] --receipt FILE\n' +
  '  node cf.mjs check-statement --home DIR --email OPERATOR --organization ID --workspace ID --receipt FILE\n' +
  '  node cf.mjs record-payment --home DIR --email OPERATOR --organization ID --workspace ID --receipt FILE --confirm\n' +
  '  node cf.mjs approve-cloud-funding --home DIR --email OPERATOR --organization ID --workspace ID --receipt FILE --confirm\n' +
  '  node cf.mjs welcome-owner --home CLOUD --relay-home RELAY --local-home LOCAL --email OPERATOR --organization ID --grant ID [--binding HASH --receipt FILE --confirm]\n' +
  '  node cf.mjs credit-cloud-payment --home DIR --email OPERATOR --organization ID --workspace ID --grant ID --receipt FILE --confirm\n' +
  '  node cf.mjs credit-connect-payment --home DIR --email OPERATOR --organization ID --workspace ID --grant ID --receipt FILE --confirm\n' +
  '  node cf.mjs reconcile-cloud --home DIR --email OPERATOR --organization ID --workspace ID --receipt FILE --confirm\n' +
  '  node cf.mjs reconcile-connect --home DIR --email OPERATOR --organization ID --workspace ID --grant ID --receipt FILE --confirm\n' +
  '  node cf.mjs continue-connect-book --home DIR --email OPERATOR --organization ID --workspace ID --grant ID --receipt FILE --confirm\n' +
  '  node cf.mjs revoke-cloud-funding --home DIR --email OPERATOR --organization ID --workspace ID --grant ID --confirm\n' +
  '  node cf.mjs approve-agent-seller --home DIR --email OPERATOR --organization ID --workspace ID --receipt SELLER --receipt MODEL --receipt DISCLOSURE --confirm < terms.json\n' +
  '  node cf.mjs revoke-agent-seller --home DIR --email OPERATOR --organization ID --workspace ID --grant ID --confirm\n' +
  '  node cf.mjs agent-receipts --home DIR --email OPERATOR --organization ID --workspace ID [--receipt FILE --confirm]\n' +
  '  node cf.mjs reconcile-agent --home DIR --email OPERATOR --organization ID --workspace ID --receipt FILE --confirm < match.json\n' +
  '  node cf.mjs maps --home DIR < map-profile.json\n' +
  '  node cf.mjs crawler --home DIR (--enable | --contact EMAIL | --disable)\n' +
  '    Enable website crawls without a contact or publish the supplied address to visited sites.\n' +
  '  node cf.mjs github --home DIR [--disable]\n' +
  '    Let people connect websites to GitHub projects. Set up the GitHub app in the browser afterwards.\n' +
  '  node cf.mjs lab --home DIR (--enable | --image sha256:<64 hex digits> | --disable)\n' +
  '  node cf.mjs renderer --home DIR (--enable | --image sha256:<64 hex digits> | --disable)\n' +
  '    Check this host for the pinned release image or use a local ID. Disable persists across updates.\n' +
  '  node cf.mjs autocomplete --home DIR (--direct google-web | --disable)\n' +
  '    Only change suggestions. Direct lookups send search terms to Google as you type.\n' +
  '  node cf.mjs providers --home DIR [--confirm] < private-provider-config.json\n' +
  '    For Cloud, import private cloud-secrets with {"cloudMetrics":true} and --confirm.\n' +
  '  node cf.mjs providers --home DIR --disable\n' +
  '    Replace optional data sources. See templates/providers.md for the private JSON format.\n' +
  '  node cf.mjs release-connect --home DIR --confirm\n' +
  '    Leave the former Connect profile. Afterwards connect again in the settings under Operator.\n' +
  '  node cf.mjs tracking --home DIR [--offline | --disable]\n' +
  '    Configure internal website analytics. See templates/tracking.md.\n' +
  '  node cf.mjs site --home DIR --origin http://site.example --directory PUBLIC_HTML --email OWNER --organization ID\n' +
  '  node cf.mjs site --home DIR --disable\n' +
  '    Remove the isolated preview before using crawler --enable. Keep the HTML files.\n' +
  '  node cf.mjs approve-https-lab --home DIR --email OWNER --organization ID --workspace ID --origin https://site.example --slot N --minutes N --confirm\n' +
  '    Approve the exact isolated test site for up to 1440 minutes and print the browser profile. No public traffic.\n' +
  '  node cf.mjs revoke-https-lab --home DIR --email OWNER --organization ID --workspace ID --grant ID\n' +
  '  node cf.mjs approve-public-https --home DIR --email OWNER --organization ID --workspace ID --origin HTTPS_ORIGIN --minutes N [--verification-directory DIR [--max-pages 10000]] [--repeat hourly|daily|weekly] --confirm\n' +
  '    Single runs allow up to 1440 minutes. A schedule needs a separate confirmation in the app. Hourly, daily and weekly profiles expire within 1, 7 and 28 days. Configure isolated egress separately.\n' +
  '  node cf.mjs revoke-public-https --home DIR --email OWNER --organization ID --workspace ID --grant ID\n' +
  '  node cf.mjs erase --home DIR --email OWNER --organization ID --workspace ID --package ID --confirm\n' +
  '  node cf.mjs reset --home DIR --email EMAIL < password-file\n' +
  '  node cf.mjs reader --home DIR --email EMAIL --workspace ID < password-file\n' +
  '  node cf.mjs grant --home DIR --kind mcp|api --email EMAIL --workspace ID --client NAME\n' +
  '  node cf.mjs revoke --home DIR --grant ID\n' +
  '  node cf.mjs approve-supplier --home DIR --receipt FILE --confirm < scope.json\n' +
  '  node cf.mjs revoke-supplier --home DIR --grant ID --confirm\n' +
  '  node cf.mjs supplier-access --directory DIR --channel cloud|connect|shared --supplier dataforseo|seranking\n' +
  '  node cf.mjs supplier-profiles --directory DIR\n' +
  '  node cf.mjs probe-seranking --home DIR --channel cloud|connect [--confirm] < private.json\n' +
  '    Preview one keyword export. Add maximumCents, validUntil and --confirm to buy. See docs/public/market-supplier.md.\n' +
  '    Preis für ein Keyword prüfen. Mit maximumCents, validUntil und --confirm kaufen. Siehe docs/public/de/market-supplier.md.\n' +
  '  node cf.mjs check-agreement --receipt FILE < agreement.json\n' +
  '  node cf.mjs prepare-agreement --receipt FILE < local-terms.json\n' +
  '  node cf.mjs import-agreement --home DIR --receipt HASH --confirm < prepared.json\n' +
  '    Supply the separately reviewed SHA-256 of the prepared line including its final LF.\n' +
  '  node cf.mjs model-account --home DIR\n' +
  '  node cf.mjs record-agreement --home DIR --receipt FILE --confirm < agreement.json\n' +
  '    Record a written supplier agreement for as long as the contract lasts. See docs/cloud-operator.md.\n' +
  '  node cf.mjs end-agreement --home DIR --grant ID --confirm\n' +
  '  node cf.mjs open-sales|close-sales --home DIR --channel cloud|connect --supplier dataforseo|seranking|openrouter --confirm\n' +
  '    SE Ranking requires separate accounts, a paid probe at the current price and a recorded agreement per channel.\n' +
  '    Für SE Ranking brauchst du je Kanal ein eigenes Konto, einen Probeabruf zum aktuellen Preis und die erfasste Vereinbarung.\n' +
  '  node cf.mjs limit-connect --home DIR --euros N --confirm\n' +
  '    Most the relay may spend at suppliers in one month. Nothing is sold without it.\n' +
  '  node cf.mjs check-update --home DIR --package DIST\n' +
  '    Preview a local signed release without installing it. Use the current controller.\n' +
  '  node cf.mjs check-channel --home DIR --source DIR_OR_HTTPS [--offline] [--notify | --trust-key SHA256 --confirm]\n' +
  '  node cf.mjs apply-channel --home DIR --source DIR_OR_HTTPS --archive FILE [--key FILE] [--offline]\n' +
  '    Choose --sequence N --confirm after preview, or --automatic with an explicit policy and UTC window.\n' +
  '  node cf.mjs update --home DIR --archive FILE [--key FILE] [--offline]\n' +
  '  node cf.mjs backup-auto --home DIR [--disable | --directory HOST_DIR]\n' +
  '  node cf.mjs backup-export --home DIR --directory HOST_DIR\n' +
  '  node cf.mjs backup --home DIR --archive FILE [--key FILE]\n' +
  '  node cf.mjs check-recovery --home DIR         (read source blockers only, no archive check)\n' +
  '  node cf.mjs wal-start --home DIR --vault NEW_DIR --confirm [--key FILE] (Linux, encrypted external volume)\n' +
  '  node cf.mjs wal-point|wal-status|wal-stop --home DIR --vault DIR [--key FILE] [--confirm for stop]\n' +
  '  node cf.mjs wal-export --vault DIR --point NAME --key FILE --archive FILE\n' +
  '  node cf.mjs snapshot --home DIR --directory DIR [--key FILE]\n' +
  '  node cf.mjs restore --home NEW_DIR --archive FILE --key FILE --origin URL --mode caddy|nginx [--offline]\n' +
  '  node cf.mjs verify-backup --home DIR --archive FILE [--key FILE]\n' +
  '  node cf.mjs candidates --home NEW_DIR --email EMAIL\n' +
  '  node cf.mjs resume --home NEW_DIR (--from OLD_DIR | --source-lost) --email OPERATOR [--organization ID] --reconciled [--receipt HASH] < new-password-file\n' +
  '  node cf.mjs recover-organization --home NEW_DIR --email OWNER --organization ID --reconciled [--new-password < new-password-file]\n' +
  '    When the source is lost, add --recovery-review FILE to each release, --verified-operator ACCOUNT_ID on resume\n' +
  '    and --verified-owner ORGANIZATION_ID:ACCOUNT_ID for each selected organization.\n' +
  '    Use --receipt-file FILE for a complete sorted list instead of repeated --receipt HASH.'
export const place = process.env.CRAWLFOUNDRY_IMAGE ? '--name NAME' : '--home DIR'
// The published image selects the installation with --name instead of a directory.
export const help = process.env.CRAWLFOUNDRY_IMAGE
  ? helpText
      .replaceAll('node cf.mjs', 'crawlfoundry')
      .replaceAll(' --home DIR', ' [--name NAME]')
      .replaceAll('--home NEW_DIR', '--name NEW_NAME')
      .replace('--home CLOUD', '--name CLOUD_NAME')
      .replace('--from OLD_DIR', '--from OLD_NAME')
      .replace('[--home DIR]', '[--name NAME]')
      .replace('Defaults: --home .local/crawlfoundry', 'Defaults: --name crawlfoundry') +
    '\n    Use Docker volume names for --name and --from. Add -i to docker run for input on stdin.'
  : helpText
const string = { type: 'string' } as const
const flag = { type: 'boolean' } as const
export function argumentsForCommand() {
  return parseArgs({
    args: process.argv.slice(2),
    options: {
      home: string,
      'relay-home': string,
      'local-home': string,
      binding: string,
      origin: string,
      mode: string,
      upstream: string,
      key: string,
      archive: string,
      directory: string,
      vault: string,
      point: string,
      'verification-directory': string,
      'max-pages': string,
      slots: string,
      organization: string,
      reconciled: flag,
      from: string,
      'source-lost': flag,
      'recovery-review': string,
      'receipt-file': { type: 'string', multiple: true },
      'verified-operator': string,
      'verified-owner': string,
      'new-password': flag,
      receipt: { type: 'string', multiple: true },
      offline: flag,
      cloud: flag,
      connect: string,
      enable: flag,
      disable: flag,
      image: string,
      direct: string,
      contact: string,
      email: string,
      workspace: string,
      order: string,
      'review-all': flag,
      area: flag,
      discovery: flag,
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
      channel: string,
      supplier: string,
      euros: string,
      kind: string,
      help: flag,
    },
    allowPositionals: true,
  })
}
export type Options = ReturnType<typeof argumentsForCommand>['values']

function validateOperatorOptions(action: string, v: Options) {
  if (v['receipt-file'] && !v['recovery-review'])
    throw new Error('Use --receipt-file only with --recovery-review for a lost source')
  if (
    v['recovery-review'] !== undefined &&
    action !== 'recover-organization' &&
    !(action === 'resume' && v['source-lost'])
  )
    throw new Error('Use --recovery-review only for an independently reviewed recovery')
  if (
    v['max-pages'] !== undefined &&
    (action !== 'approve-public-https' ||
      !v['verification-directory'] ||
      v.repeat !== undefined ||
      v['max-pages'] !== '10000')
  )
    throw new Error('Use --max-pages 10000 only for a single file-verified public HTTPS approval')
  if (
    action !== 'welcome-owner' &&
    (v['relay-home'] !== undefined || v['local-home'] !== undefined || v.binding !== undefined)
  )
    throw new Error('Use owner link options only with welcome-owner')
  if (action !== 'redeliver' && (v.order !== undefined || v['review-all'] || v.area || v.discovery))
    throw new Error('Use --order, --area, --discovery and --review-all only for redeliver')
  if (v.connect !== undefined && (action !== 'install' || v.cloud))
    throw new Error('Use --connect only for a new self-hosted installation')
  if (v.cloud && (action !== 'install' || !v.confirm))
    throw new Error('Use --cloud only for a new dedicated installation with --confirm')
  if ((!action.startsWith('wal-') && v.vault) || (action !== 'wal-export' && v.point))
    throw new Error('Use vault and point with the matching WAL command')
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
}

function validateHostOptions(action: string, v: Options) {
  if (v.slots !== undefined && (action !== 'agent-start' || !/^[1-8]$/.test(v.slots)))
    throw new Error('Use --slots 1 to 8 only with agent-start')
  if (action === 'check-recovery' && (!v.home || Object.keys(v).length !== 1))
    throw new Error('Use check-recovery with --home DIR only')
  if (['repository-check', 'repository-start', 'repository-stop'].includes(action)) {
    const start = action === 'repository-start'
    if (!v.home || !!v.confirm !== start || Object.keys(v).some((k) => k !== 'home' && k !== 'confirm'))
      throw new Error('Use --home DIR and add --confirm only for repository-start')
    requireRepositoryHost(action !== 'repository-stop')
  }
  if (['agent-isolate', 'agent-start', 'agent-stop'].includes(action)) {
    const confirm = action !== 'agent-stop'
    if (Object.keys(v).some((k) => !['home', 'confirm', 'slots'].includes(k)) || !!v.confirm !== confirm)
      throw new Error('Use --confirm only for agent-isolate and agent-start. See --help.')
  }
}

export function validateOptions(action: string, v: Options, positionals: string[]) {
  validateOperatorOptions(action, v)
  if (positionals.length !== 1) throw new Error('Use one command at a time')
  validateHostOptions(action, v)
  if (
    action === 'backup-auto' &&
    Object.keys(v).some((k) => !['home', 'disable', 'directory'].includes(k))
  )
    throw new Error('Choose a second backup directory or --disable')
  if (
    action === 'backup-export' &&
    (!v.directory || Object.keys(v).some((k) => !['home', 'directory'].includes(k)))
  )
    throw new Error('Choose --directory for the archives')
  const browser = action === 'renderer' || action === 'lab'
  if (v.image !== undefined && !browser) throw new Error('Use --image with renderer or lab only')
  const renderer = browser ? rendererSelection(v) : undefined
  if ((v.enable || v.contact !== undefined) && action !== 'crawler' && !browser)
    throw new Error('Use --enable with crawler, renderer or lab and --contact with crawler only')
  if (
    action === 'crawler' &&
    (Object.keys(v).some((k) => !['enable', 'contact', 'home', 'disable'].includes(k)) ||
      [v.enable, v.contact, v.disable].filter((value) => value !== undefined).length !== 1)
  )
    throw new Error('Choose exactly one of --enable, --contact EMAIL or --disable')
  if (action === 'github' && Object.keys(v).some((k) => !['home', 'disable'].includes(k)))
    throw new Error('Use github with --home DIR and optionally --disable only')
  if (action === 'site' && v.disable && Object.keys(v).some((k) => !['home', 'disable'].includes(k)))
    throw new Error('Use site --disable with --home DIR only')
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

export async function required(label: string, value: string | undefined, fallback?: string) {
  if (value) return value
  if (!process.stdin.isTTY) {
    if (fallback) return fallback
    throw new Error('Provide ' + label)
  }
  const prompt = createInterface({ input: process.stdin, output: process.stdout })
  try {
    const answer = await prompt.question(label + (fallback ? ' [' + fallback + '] ' : ' '))
    return answer.trim() || (fallback ?? '')
  } finally {
    prompt.close()
  }
}
