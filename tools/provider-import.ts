import { homedir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { z } from 'zod'
import { connectionKey } from '@crawlfoundry/core'
import {
  importProviderSettings,
  standardEurPerUsd,
  standardModels,
  type ProviderImportOutcome,
} from '@crawlfoundry/core/provider-settings'
import {
  ExchangeRate,
  type AiProviderKind,
  type ServiceMode,
} from '@crawlfoundry/contracts/provider-settings'

// Stores provider accounts from KEY=VALUE lines through the same validation
// and sealing as Admin area → Providers. Values come from stdin or,
// with --env, from the environment. The output names providers and limits,
// never a value. See docs/providers.md.

const aiNames: Record<string, AiProviderKind> = {
  OPENAI_API_KEY: 'openai',
  OPENROUTER_API_KEY: 'openrouter',
  GEMINI_API_KEY: 'gemini',
  GOOGLE_GENERATIVE_AI_API_KEY: 'gemini',
  ANTHROPIC_API_KEY: 'anthropic',
  PERPLEXITY_API_KEY: 'perplexity',
}
const known = new Set([...Object.keys(aiNames), 'DATAFORSEO_LOGIN', 'DATAFORSEO_PASSWORD'])
const labels: Record<ProviderImportOutcome['kind'], string> = {
  dataforseo: 'DataForSEO',
  seranking: 'SE Ranking',
  autocomplete: 'Autocomplete',
  openai: 'OpenAI',
  gemini: 'Google Gemini',
  anthropic: 'Anthropic',
  perplexity: 'Perplexity',
  openrouter: 'OpenRouter',
  crux: 'Chrome UX Report',
  bing: 'Bing Webmaster Tools',
  google: 'Google Search Console / Analytics',
}
const areaNames = ['keywords', 'domains', 'links', 'ai-search'] as const
// Rows per order for the domain overview and backlinks, as in the operator view.
const standardRows = 100

export class ImportError extends Error {}
const euros = z
  .string()
  .regex(/^\d{1,6}(?:\.\d{1,2})?$/)
  .transform((value) => Math.round(Number(value) * 100))

// Reads KEY=VALUE lines. Comments, blank lines and an "export" prefix are
// allowed. Only the recognized names are kept.
export function readValues(text: string) {
  const values = new Map<string, string>()
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const match = /^(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=\s*(.*)$/u.exec(line)
    if (!match?.[1]) continue
    const value = (match[2] ?? '').trim().replace(/^(['"])(.*)\1$/u, '$2')
    if (known.has(match[1]) && value) values.set(match[1], value)
  }
  return values
}

export function plan(values: ReadonlyMap<string, string>, args: string[]) {
  const { values: options } = parseArgs({
    args,
    strict: true,
    options: {
      'daily-eur': { type: 'string' },
      'monthly-eur': { type: 'string' },
      'eur-per-usd': { type: 'string' },
      areas: { type: 'string' },
      replace: { type: 'boolean', default: false },
      env: { type: 'boolean', default: false },
      production: { type: 'boolean', default: false },
    },
  })
  const daily = euros.safeParse(options['daily-eur'])
  const monthly = euros.safeParse(options['monthly-eur'])
  if (!daily.success || !monthly.success)
    throw new ImportError(
      'Set --daily-eur and --monthly-eur, for example --daily-eur 10 --monthly-eur 50.',
    )
  const rate = ExchangeRate.safeParse(options['eur-per-usd'] ?? standardEurPerUsd)
  if (!rate.success) throw new ImportError('Set --eur-per-usd as a decimal, for example 0.92.')
  const entries = []
  const login = values.get('DATAFORSEO_LOGIN')
  const password = values.get('DATAFORSEO_PASSWORD')
  if (login || password) {
    if (!login || !password)
      throw new ImportError('DataForSEO needs both DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD.')
    const listed = options.areas === 'all' ? [...areaNames] : (options.areas?.split(',') ?? [])
    if (!listed.length || listed.some((area) => !(areaNames as readonly string[]).includes(area)))
      throw new ImportError('Set --areas all or a list of ' + areaNames.join(',') + ' for DataForSEO.')
    entries.push({
      kind: 'dataforseo' as const,
      settings: {
        login,
        eurPerUsd: rate.data,
        keywords: listed.includes('keywords'),
        domainRows: listed.includes('domains') ? standardRows : null,
        linkRows: listed.includes('links') ? standardRows : null,
        aiSearch: listed.includes('ai-search'),
        dailyLimitCents: daily.data,
        monthlyLimitCents: monthly.data,
      },
      secret: password,
    })
  }
  const seen = new Set<AiProviderKind>()
  for (const [name, kind] of Object.entries(aiNames)) {
    const secret = values.get(name)
    if (!secret || seen.has(kind)) continue
    seen.add(kind)
    entries.push({
      kind,
      settings: {
        models: [standardModels[kind]],
        eurPerUsd: rate.data,
        monthlyLimitCents: monthly.data,
      },
      secret,
    })
  }
  if (!entries.length) throw new ImportError('No recognized provider names in the input.')
  return {
    entries,
    replace: options.replace,
    env: options.env,
    production: options.production,
    daily: daily.data,
    monthly: monthly.data,
  }
}

const money = (cents: number) => (cents / 100).toFixed(2) + ' EUR'
const results: Record<ProviderImportOutcome['issue'], string> = {
  ok: 'stored',
  exists: 'already set, kept (use --replace)',
  conflict: 'changed at the same time, try again',
  secret_required: 'not stored',
  check_failed: 'check failed, existing access kept',
  invalid: 'not stored, a value has the wrong form',
}
export function report(outcomes: readonly ProviderImportOutcome[], daily: number, monthly: number) {
  return outcomes.map((item) => {
    const limits =
      item.issue !== 'ok'
        ? ''
        : item.kind === 'dataforseo'
          ? ' · daily limit ' + money(daily) + ' · monthly limit ' + money(monthly)
          : ' · monthly limit ' + money(monthly)
    return labels[item.kind] + ': ' + results[item.issue] + limits
  })
}

export type Target = { migrate: string; epoch: string; signing: string; serviceMode?: ServiceMode }
export async function runImport(
  text: string,
  args: string[],
  target: () => Promise<Target>,
  send?: Parameters<typeof importProviderSettings>[6],
) {
  const chosen = plan(readValues(text), args)
  const where = await target().catch(() => {
    throw new ImportError(
      chosen.production
        ? 'The installation secrets are not readable here.'
        : 'Start the local installation first (corepack pnpm dev:local).',
    )
  })
  if (
    (where.serviceMode ?? 'selfhost') !== 'selfhost' &&
    chosen.entries.some((entry) => entry.kind === 'dataforseo')
  )
    throw new ImportError('This installation does not accept a direct market account.')
  const outcomes = await importProviderSettings(
    where.migrate,
    where.epoch,
    connectionKey(where.signing, where.epoch),
    chosen.entries,
    chosen.replace,
    where.serviceMode,
    send,
  ).catch(() => {
    throw new ImportError(
      'The database refused the import. Run corepack pnpm dev:update if the schema is older.',
    )
  })
  return {
    lines: report(outcomes, chosen.daily, chosen.monthly),
    failed: outcomes.some((item) => item.issue !== 'ok' && item.issue !== 'exists'),
  }
}

export async function developerTarget(): Promise<Target> {
  const { runningDeveloper } = await import('./postgres.ts')
  const base =
    process.platform === 'win32' && process.env.LOCALAPPDATA
      ? process.env.LOCALAPPDATA
      : join(homedir(), '.local', 'share')
  return runningDeveloper(join(base, 'CrawlFoundry', 'developer', 'postgres'))
}
export async function productionTarget(): Promise<Target> {
  const { configuration, secretFile } = await import('@crawlfoundry/database/runtime')
  const { url, epoch, serviceMode } = await configuration('migrate')
  return { migrate: url, epoch, serviceMode, signing: await secretFile('signing') }
}

async function main() {
  const args = process.argv.slice(2)
  let text = ''
  if (args.includes('--env'))
    text = Object.entries(process.env)
      .filter(([name]) => known.has(name))
      .map(([name, value]) => name + '=' + (value ?? ''))
      .join('\n')
  else {
    process.stdin.setEncoding('utf8')
    for await (const part of process.stdin) {
      text += String(part)
      if (text.length > 65536) throw new ImportError('The input is too long.')
    }
  }
  const { lines, failed } = await runImport(
    text,
    args,
    args.includes('--production') ? productionTarget : developerTarget,
  )
  for (const line of lines) console.log(line)
  if (failed) process.exitCode = 1
}

if (import.meta.main)
  // Only a fixed message is printed. An error object could carry a value.
  main().catch((error: unknown) => {
    console.error(
      error instanceof ImportError
        ? error.message
        : 'The import failed. Check the input names and options.',
    )
    process.exitCode = 1
  })
