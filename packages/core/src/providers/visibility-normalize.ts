import { BlockList, isIP } from 'node:net'
import { Answer, shortText, type Prompt } from '@crawlfoundry/contracts/documents'
import { PublicPage } from '@crawlfoundry/contracts/keywords'
import { outboundPolicy } from '@crawlfoundry/contracts/network'
import { mentions, type VisibilityProvider } from '@crawlfoundry/contracts/visibility'
import { ProviderError } from '../fault.ts'
import { ProviderResponse, providerHttp, type ProviderRequest, type Transport } from './provider-http.ts'

const { AllowedOrigin } = outboundPolicy({ isIP, BlockList })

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
      receipt: Record<string, unknown>
    }
  | {
      kind: 'failed'
      issue: 'invalid' | 'unavailable' | 'access' | 'revoked'
      confirmedUnbilled: boolean
      receipt?: Record<string, unknown>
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
  if (!outer) return null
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

export function partitionLinks(rawCitations: readonly unknown[], rawSources: readonly unknown[]) {
  const citations: string[] = []
  const seenCitations = new Set<string>()
  for (const entry of rawCitations) {
    const cleaned = cleanPublicUrl(entry)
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

function stripControlChars(raw: string, replacement: string) {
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
    out += forbidden ? replacement : ch
  }
  return out
}

export function cleanResponseText(raw: string): string {
  const cleaned = stripControlChars(raw, '').trim()
  const truncated = Array.from(cleaned).slice(0, 48000).join('').trim()
  const parsed = Answer.shape.response.safeParse(truncated)
  if (!parsed.success) throw new ProviderError('invalid')
  return parsed.data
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

export function extractBrands(
  response: string,
  targetBrand: string,
  extraEntities: readonly unknown[] = [],
): string[] {
  const found: string[] = []
  const seen = new Set<string>()
  const add = (candidate: string) => {
    const clean = candidate.replace(/\s+/gu, ' ').trim().slice(0, 120)
    if (!clean) return
    const parsed = shortText(120).safeParse(clean)
    if (!parsed.success) return
    const key = clean.toLowerCase()
    if (!seen.has(key)) {
      seen.add(key)
      found.push(parsed.data)
    }
  }
  if (targetBrand.trim() && mentions(response, targetBrand)) {
    add(targetBrand)
  }
  for (const item of extraEntities) {
    if (typeof item === 'string') add(item)
    else if (item && typeof item === 'object' && 'title' in item && typeof item.title === 'string')
      add(item.title)
    if (found.length >= 40) break
  }
  // Detect additional prominent brands formatted in markdown bold or numbered recommendations.
  if (found.length < 40) {
    for (const match of response.matchAll(
      /(?:\*\*|__|\d+\.\s+)([A-Z][\p{L}\p{N}&.+ -]{1,38}?)(?:\*\*|__|:|\s[-–—])/gu,
    )) {
      const candidate = match[1]?.trim()
      if (
        candidate &&
        candidate.split(' ').length <= 4 &&
        !/^(?:Note|Summary|Fazit|Hinweis|Quelle|Sources?)$/iu.test(candidate)
      ) {
        add(candidate)
        if (found.length >= 40) break
      }
    }
  }
  return found.slice(0, 40)
}

export async function dispatchJsonPost(params: {
  url: string
  headers: Record<string, string>
  body: unknown
  authorize: () => Promise<boolean>
  send?: Transport | undefined
  allowLoopback?: boolean | undefined
  timeoutMs?: number | undefined
}): Promise<
  | { ok: true; json: unknown }
  | { ok: false; issue: 'invalid' | 'unavailable' | 'access'; confirmedUnbilled: boolean }
> {
  const parsedUrl = URL.parse(params.url)
  if (!parsedUrl) return { ok: false, issue: 'invalid', confirmedUnbilled: true }
  if (!params.send && !params.allowLoopback) {
    if (parsedUrl.protocol !== 'https:' || !AllowedOrigin.safeParse(parsedUrl.origin).success) {
      return { ok: false, issue: 'invalid', confirmedUnbilled: true }
    }
  }
  const authorized = await params.authorize().catch(() => false)
  if (!authorized) return { ok: false, issue: 'access', confirmedUnbilled: true }

  const transport = params.send
    ? params.send
    : providerHttp(
        params.allowLoopback ? parsedUrl.origin : undefined,
        params.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        true,
        params.authorize,
      )

  const request: ProviderRequest = {
    url: params.url,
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
      const prebill = error.status >= 400 && error.status < 500
      return {
        ok: false,
        issue: error.issue === 'access' ? 'access' : 'unavailable',
        confirmedUnbilled: prebill,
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
    return { ok: true, json: JSON.parse(raw) }
  } catch {
    return { ok: false, issue: 'invalid', confirmedUnbilled: false }
  }
}

export async function dispatchJsonGet(params: {
  url: string
  headers: Record<string, string>
  authorize: () => Promise<boolean>
  send?: Transport | undefined
  timeoutMs?: number | undefined
}): Promise<{ ok: true; json: unknown } | { ok: false }> {
  const authorized = await params.authorize().catch(() => false)
  if (!authorized) return { ok: false }
  const transport = params.send
    ? params.send
    : providerHttp(undefined, params.timeoutMs ?? DEFAULT_TIMEOUT_MS, true, params.authorize)
  try {
    const raw = await transport({ url: params.url, method: 'GET', headers: params.headers })
    if (Buffer.byteLength(raw) > MAX_PAYLOAD_BYTES || raw.includes('\uFFFD')) return { ok: false }
    return { ok: true, json: JSON.parse(raw) }
  } catch {
    return { ok: false }
  }
}
