import { BlockList, isIP } from 'node:net'
import type { ProviderReceipt } from '@crawlfoundry/contracts/provider-settings'
import { Answer, shortText, type Prompt } from '@crawlfoundry/contracts/documents'
import { WebsiteDomain } from '@crawlfoundry/contracts/settings'
import { PublicPage } from '@crawlfoundry/contracts/keywords'
import { outboundPolicy } from '@crawlfoundry/contracts/network'
import { beforeCut, mentions, type VisibilityProvider } from '@crawlfoundry/contracts/visibility'
import { googleRedirect } from './dataforseo-products.ts'
import { ProviderError } from '../fault.ts'
import {
  ProviderResponse,
  chatHttp,
  localChatOrigin,
  providerHttp,
  transportFor,
  type ProviderRequest,
  type Transport,
} from './provider-http.ts'
import { usageJson } from './receipt-json.ts'

const { AllowedOrigin } = outboundPolicy({ isIP, BlockList })

type VisibilityReceipt = Record<string, unknown> & { supplier?: ProviderReceipt }
export type ProviderOutcome =
  | {
      kind: 'completed'
      provider: VisibilityProvider
      model: string
      response: string
      citations: string[]
      sources: string[]
      followUps: string[]
      brands: string[]
      actualUsd: string | null
      receipt: VisibilityReceipt
    }
  | {
      kind: 'failed'
      issue: 'invalid' | 'unavailable' | 'revoked' | AiRefusal
      confirmedUnbilled: boolean
      billedNoAnswerUsd?: string
      receipt?: VisibilityReceipt
    }

// A rejected response can still be billable. Keep the original proof.
export function invalidAnswer(receipt: VisibilityReceipt, confirmedUnbilled = false): ProviderOutcome {
  return { kind: 'failed', issue: 'invalid', confirmedUnbilled, receipt }
}

const DEFAULT_TIMEOUT_MS = 60_000
const MAX_PAYLOAD_BYTES = 2 * 1024 * 1024

export function safePromptInstruction(prompt: Prompt) {
  return `Answer the question directly and accurately in language "${prompt.language}" for market "${prompt.market}". Cite verifiable public web sources where relevant.`
}

// Unwrap redirect wrappers (e.g. DataForSEO /goto?url=...) and strip query
// strings/fragments so saved URLs strictly satisfy PublicPage without losing
// domain or path attribution.
export function cleanPublicUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 4096) return null
  let candidate = trimmed
  const outer = URL.parse(candidate)
  if (!outer || googleRedirect(trimmed)) return null
  if (outer.pathname.toLowerCase().includes('/goto') && outer.searchParams.has('url')) {
    const inner = outer.searchParams.get('url')
    if (inner) candidate = inner
  }
  const parsed = URL.parse(candidate)
  if (!parsed || (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')) return null
  if (parsed.username || parsed.password || parsed.port) return null
  const normalized = parsed.origin + parsed.pathname
  const checked = PublicPage.safeParse(normalized)
  return checked.success ? checked.data : null
}

const googleHost = /(^|\.)google\.[a-z.]{2,6}$/i
// An origin without a slash denotes a known website with no known page.
export function googleSource(entry: {
  url?: string | null | undefined
  domain?: string | null | undefined
}) {
  const outer = URL.parse(entry.url ?? '')
  if (!outer) return null
  const wrapper = googleHost.test(outer.hostname) && /^\/(?:goto|url)\/?$/i.test(outer.pathname)
  if (!wrapper) return cleanPublicUrl(entry.url)
  if (outer.protocol !== 'https:' || outer.username || outer.password || outer.port) return null
  const target = cleanPublicUrl(outer.searchParams.get('url') ?? outer.searchParams.get('q'))
  if (target) return target
  const host = WebsiteDomain.safeParse(entry.domain?.toLowerCase().replace(/^www\./u, ''))
  return host.success && !googleHost.test(host.data) ? 'https://' + host.data : null
}

export function partitionLinks(rawCitations: readonly unknown[], rawSources: readonly unknown[]) {
  const citations: string[] = []
  const seenCitations = new Set<string>()
  for (const entry of rawCitations) {
    const cleaned =
      typeof entry === 'object' && entry && 'url' in entry
        ? googleSource({
            url: typeof entry.url === 'string' ? entry.url : null,
            domain: 'domain' in entry && typeof entry.domain === 'string' ? entry.domain : null,
          })
        : cleanPublicUrl(entry)
    if (cleaned && !seenCitations.has(cleaned)) {
      seenCitations.add(cleaned)
      citations.push(cleaned)
      if (citations.length >= 50) break
    }
  }
  const sources: string[] = []
  const seenSources = new Set<string>()
  for (const entry of rawSources) {
    const cleaned = cleanPublicUrl(entry)
    if (cleaned && !seenCitations.has(cleaned) && !seenSources.has(cleaned)) {
      seenSources.add(cleaned)
      sources.push(cleaned)
      if (sources.length >= 50) break
    }
  }
  return { citations, sources }
}

function stripControlChars(raw: string, replacement: string, limit = Infinity) {
  let out = ''
  for (const ch of raw) {
    const code = ch.codePointAt(0) ?? 0
    const forbidden =
      replacement === ''
        ? (code >= 0x00 && code <= 0x08) ||
          code === 0x0b ||
          code === 0x0c ||
          (code >= 0x0e && code <= 0x1f) ||
          (code >= 0x7f && code <= 0x9f) ||
          code === 0xfffd
        : (code >= 0x00 && code <= 0x1f) || (code >= 0x7f && code <= 0x9f)
    const next = forbidden ? replacement : ch
    if (!next || (!out && !next.trim())) continue
    if (limit-- === 0) return answerPrefix(out, next)
    out += next
  }
  return out
}

export function answerPrefix(prefix: string, next: string) {
  // Keep a single oversized token. It is longer than any possible brand.
  return (/^[\p{L}\p{N}\p{M}]/u.test(next) ? beforeCut(prefix) || prefix : prefix).trimEnd()
}

export function cleanResponseText(raw: string): string {
  const truncated = stripControlChars(raw, '', 48000).trimEnd()
  const parsed = Answer.shape.response.safeParse(truncated)
  if (!parsed.success) throw new ProviderError('invalid')
  return parsed.data
}

// Providers decide which links were cited and which searches were observed.
// Apply the same public URL, follow-up and brand rules to every delivered answer.
export function normalizeAnswer(
  brand: string,
  output: {
    joined: string
    rawCitations: readonly unknown[]
    rawSources?: readonly unknown[]
    rawQueries?: readonly unknown[]
  },
) {
  let response: string
  try {
    response = cleanResponseText(output.joined)
  } catch {
    return null
  }
  return {
    response,
    ...partitionLinks(output.rawCitations, output.rawSources ?? []),
    followUps: cleanFollowUps(output.rawQueries ?? []),
    brands: extractBrands(response, brand),
  }
}

export function cleanFollowUps(items: readonly unknown[]): string[] {
  const result: string[] = []
  const seen = new Set<string>()
  for (const item of items) {
    if (typeof item !== 'string') continue
    const normalized = stripControlChars(item, ' ').replace(/\s+/gu, ' ').trim().slice(0, 200)
    if (!normalized) continue
    const key = normalized.toLowerCase()
    if (seen.has(key)) continue
    const parsed = shortText(200).safeParse(normalized)
    if (parsed.success) {
      seen.add(key)
      result.push(parsed.data)
      if (result.length >= 25) break
    }
  }
  return result
}

// Formatting alone says nothing about the identity of a brand. Read names
// only after an explicit label, in a recommendation naming the target as a
// peer, or as part of a company name with a legal form.
const label =
  /\b(?:Marken?|Firmen|Firma|Unternehmen|Anbieter|Hersteller|Wettbewerber|Konkurrenten|Brands?|Company|Companies|Competitors?)\s*:\s*|\b(?:die Marken?|die Firma|die Firmen|das Unternehmen|der Hersteller|der Anbieter|the brand|the company|Wettbewerber sind|Competitors include|Brands include)\s+/giu
const recommendation = /\b(?:beliebt sind|empfehlen sich|wir empfehlen|we recommend)\s+/giu
const alternatives =
  /\b(?:Alternativen zu|Alternatives to|Competitors of|Wettbewerber von) (.{1,120}?) (?:sind etwa|sind|are|include)\s+/giu
const legalForm = /\b(?:GmbH(?: & Co\. KG)?|AG|KG|SE|UG|Ltd|LLC|Inc|Corp|PLC)\b/gu
const namePart = /^(?:\p{Lu}|[a-z]+\p{Lu})[\p{L}\p{M}\p{N}'’-]{0,60}$/u
const brandName = shortText(120)

function listedNames(line: string, match: RegExpMatchArray) {
  const start = match.index! + match[0].length
  const names: string[] = []
  const list = line.slice(start, start + 512).split(/,|\bund\b|\band\b|\boder\b|\bor\b/iu, 40)
  for (const entry of list) {
    const words: string[] = []
    const tokens = entry
      .trim()
      .replace(/^[„"“]/u, '')
      .split(' ', 8)
    for (const token of tokens) {
      if (token === 'Co.' && words.at(-1) === '&') {
        words.push(token)
        continue
      }
      const word = token.replace(/[.",;“”!?]+$/u, '')
      if (!namePart.test(word) && !(word === '&' && words.length)) break
      words.push(word)
      if (token !== word) break
    }
    if (!words.length || words.length > 7 || words.at(-1) === '&') break
    names.push(words.join(' '))
    if (words.length !== tokens.length || /[.!?;:]/u.test(entry)) break
  }
  return names
}

function companyNames(line: string) {
  const names: string[] = []
  for (const match of line.matchAll(legalForm)) {
    const previous = line
      .slice(Math.max(0, match.index - 121), match.index)
      .trimEnd()
      .split(' ')
    const words: string[] = []
    for (const word of previous.reverse()) {
      if (/^(?:Die|Der|Das|Ein|Eine|Bei|Mit|Von|The|Firma|Unternehmen|Marke)$/u.test(word)) break
      if (words.length > 5 || word === match[0] || (!namePart.test(word) && word !== '&')) break
      words.unshift(word)
    }
    if (words.length && words.length <= 5 && words[0] !== '&') names.push([...words, match[0]].join(' '))
  }
  return names
}

export function linkText(value: string) {
  // Consume the remainder of an unfinished address only up to the next line.
  return value.replace(/\[([^\][\n]+)\]\(https?:\/\/[^)\n]+(?:\)|\n|$)/gu, (match, name: string) =>
    match.endsWith(')') ? name : match,
  )
}

export function extractBrands(
  response: string,
  targetBrand: string,
  extraEntities: readonly unknown[] = [],
): string[] {
  const found = new Map<string, string>()
  const add = (value: string) => {
    const name = brandName.safeParse(value.replace(/\s+/gu, ' '))
    if (!name.success) return
    const key = name.data.normalize('NFKC').toLowerCase()
    if (found.size < 40 && !found.has(key)) found.set(key, name.data)
  }
  if (mentions(response, targetBrand)) add(targetBrand)
  for (const item of extraEntities) {
    if (found.size >= 40) break
    if (typeof item === 'string' && mentions(response, item)) add(item)
    else if (
      item &&
      typeof item === 'object' &&
      'type' in item &&
      (item.type === 'brand' || item.type === 'organization') &&
      'title' in item &&
      typeof item.title === 'string' &&
      mentions(response, item.title)
    )
      add(item.title)
  }
  for (const raw of response.split(/\r?\n/u)) {
    if (found.size >= 40) break
    if (raw.length < 4 || /^\s*#{1,6}\s/u.test(raw)) continue
    const line = linkText(raw)
      .replace(/https?:\/\/\S+/gu, ' ')
      .replace(/[*_]/gu, '')
      .replace(/\s+/gu, ' ')
    for (const match of line.matchAll(label)) listedNames(line, match).forEach(add)
    for (const match of line.matchAll(alternatives)) {
      if (mentions(match[1]!, targetBrand)) listedNames(line, match).forEach(add)
    }
    for (const match of line.matchAll(recommendation)) {
      const peers = listedNames(line, match)
      if (peers.some((name) => mentions(name, targetBrand))) peers.forEach(add)
    }
    companyNames(line).forEach(add)
  }
  return [...found.values()]
}

type JsonTransport = {
  signal?: AbortSignal
  authorize: () => Promise<boolean>
  send?: Transport | undefined
  timeoutMs?: number | undefined
}

// Discovery records a one-shot intent. Only the transport may consume it:
// after resolving the permitted origin, immediately before sending.
function authorizedTransport(params: JsonTransport, local?: string) {
  const authorize = async () => {
    try {
      return await params.authorize()
    } catch {
      return false
    }
  }
  return params.send
    ? transportFor(authorize)(params.send)
    : providerHttp(local, params.timeoutMs ?? DEFAULT_TIMEOUT_MS, true, authorize)
}

export type AiRefusal = 'balance' | 'access' | 'provider_limit' | 'busy'
// Only a code that names it proves an empty account. insufficient_quota covers every billing
// error of OpenAI, so it counts as a limit.
// https://developers.openai.com/api/docs/guides/error-codes
// https://platform.claude.com/docs/en/api/errors
const refusals: Partial<Record<string, AiRefusal>> = {
  credit_balance_exhausted: 'balance',
  insufficient_credits: 'balance',
  insufficient_balance: 'balance',
  insufficient_quota: 'provider_limit',
  organization_spend_limit_exceeded: 'provider_limit',
  project_spend_limit_exceeded: 'provider_limit',
  api_key_spend_limit_exceeded: 'provider_limit',
  organization_usage_limit_exceeded: 'provider_limit',
  billing_hard_limit_reached: 'provider_limit',
  enforced_spend_limit_reached: 'provider_limit',
  invalid_api_key: 'access',
  authentication_error: 'access',
  billing_error: 'access',
  API_KEY_INVALID: 'access',
}
const statuses: Partial<Record<number, AiRefusal>> = {
  401: 'access',
  402: 'balance',
  403: 'access',
  429: 'busy',
}
export const aiRefusal = ({ status, diagnostic }: ProviderResponse) =>
  refusals[diagnostic.errorCode ?? ''] ?? statuses[status]

function preExecution(status: number, directAi?: boolean) {
  return [400, 401, 403, 404, 422, 429].includes(status) || (directAi === true && status === 402)
}

export const openRouterOrigin = 'https://openrouter.ai'
export async function dispatchStreamPost(
  params: JsonTransport & {
    local?: { host: string; port: number }
    headers: Record<string, string>
    body: unknown
    signal: AbortSignal
    consume: (bytes: Uint8Array) => boolean
  },
) {
  let admitted = false
  let received = 0
  const { signal, local } = params
  const authorize = async () => {
    if (signal.aborted || !(await params.authorize()) || signal.aborted) return false
    admitted = true
    return true
  }
  try {
    const origin = local ? localChatOrigin(local.host, local.port) : openRouterOrigin
    const transport = params.send ? transportFor(authorize)(params.send) : chatHttp(local, authorize)
    await transport({
      url: origin + (local ? '/v1/chat/completions' : '/api/v1/chat/completions'),
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'text/event-stream', ...params.headers },
      body: JSON.stringify(params.body),
      signal,
      onChunk(bytes) {
        signal.throwIfAborted()
        received += bytes.byteLength
        if (received > MAX_PAYLOAD_BYTES) throw new ProviderError('invalid')
        return params.consume(bytes)
      },
    })
    return { ok: true } as const
  } catch (error) {
    const refused = error instanceof ProviderResponse && preExecution(error.status, true)
    return {
      ok: false,
      confirmedUnbilled: !admitted || refused,
      issue: refused ? aiRefusal(error) : undefined,
      endpointMissing: refused && error.status === 404,
    } as const
  }
}

export async function dispatchJsonPost(
  params: JsonTransport & {
    directAi?: boolean
    url: string
    headers: Record<string, string>
    body: unknown
    allowLoopback?: boolean | undefined
  },
): Promise<
  | { ok: true; json: unknown }
  | {
      ok: false
      issue: 'invalid' | 'unavailable' | AiRefusal
      confirmedUnbilled: boolean
      receipt?: VisibilityReceipt
    }
> {
  const parsedUrl = URL.parse(params.url)
  if (!parsedUrl) return { ok: false, issue: 'invalid', confirmedUnbilled: true }
  if (!params.send && !params.allowLoopback) {
    if (parsedUrl.protocol !== 'https:' || !AllowedOrigin.safeParse(parsedUrl.origin).success) {
      return { ok: false, issue: 'invalid', confirmedUnbilled: true }
    }
  }
  const transport = authorizedTransport(params, params.allowLoopback ? parsedUrl.origin : undefined)

  const request: ProviderRequest = {
    url: params.url,
    ...(params.signal && { signal: params.signal }),
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...params.headers,
    },
    body: JSON.stringify(params.body),
  }

  let raw: string
  try {
    raw = await transport(request)
  } catch (error) {
    if (error instanceof ProviderResponse) {
      // HTTP 400 / 401 / 403 / 404 / 422 before billable execution = confirmed unbilled;
      // HTTP 429 is also pre-execution rate-limit; HTTP 5xx / network error is ambiguous!
      const prebill = preExecution(error.status, params.directAi)
      const refusal = params.directAi && prebill ? aiRefusal(error) : undefined
      return {
        ok: false,
        issue:
          refusal ??
          (error.issue === 'access'
            ? 'access'
            : prebill && error.issue === 'invalid'
              ? 'invalid'
              : 'unavailable'),
        confirmedUnbilled: prebill,
        receipt: { httpStatus: error.status, ...error.diagnostic },
      }
    }
    if (error instanceof ProviderError && error.issue === 'access') {
      return { ok: false, issue: 'access', confirmedUnbilled: true }
    }
    return { ok: false, issue: 'unavailable', confirmedUnbilled: false }
  }

  if (Buffer.byteLength(raw) > MAX_PAYLOAD_BYTES || raw.includes('\uFFFD')) {
    return { ok: false, issue: 'invalid', confirmedUnbilled: false }
  }
  try {
    return { ok: true, json: usageJson(raw) }
  } catch {
    return { ok: false, issue: 'invalid', confirmedUnbilled: false }
  }
}

export async function dispatchJsonGet(
  params: JsonTransport & {
    url: string
    headers: Record<string, string>
  },
): Promise<{ ok: true; json: unknown } | { ok: false }> {
  const transport = authorizedTransport(params)
  try {
    const raw = await transport({ url: params.url, method: 'GET', headers: params.headers })
    if (Buffer.byteLength(raw) > MAX_PAYLOAD_BYTES || raw.includes('\uFFFD')) return { ok: false }
    return { ok: true, json: usageJson(raw) }
  } catch {
    return { ok: false }
  }
}
