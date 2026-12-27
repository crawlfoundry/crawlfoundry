import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { OAuthStart } from '@crawlfoundry/contracts/google'
import { ConnectResult } from '@crawlfoundry/contracts/sources'
import { importSite, policy } from '@crawlfoundry/core'
import type { Transport } from '@crawlfoundry/core/providers'
import { processAudit } from '@crawlfoundry/core/worker'
import { openDatabase } from '@crawlfoundry/database'
import { sampleSource } from '@crawlfoundry/worker/sample'
import { ok, type featureClient } from '../features.ts'
import { googleFixture } from '../google.ts'
import type { product } from './product.ts'

type Site = Awaited<ReturnType<typeof product>>['site']

// Signs in with the synthetic Google account and stores the first report.
export async function connectSearch(
  accountClient: Awaited<ReturnType<typeof featureClient>>,
  workspaceId: WorkspaceId,
  domain: string,
) {
  const auth = OAuthStart.parse(
    await ok(
      await accountClient.call(
        'google/begin',
        { provider: 'gsc', label: 'Search Console', shared: false },
        workspaceId,
      ),
    ),
  )
  const state = new URL(auth.url).searchParams.get('state')
  assert.ok(state)
  const response = await accountClient.callback(new URLSearchParams({ state, code: 'fixture-gsc' }))
  assert.equal(response.status, 303)
  const account = new URLSearchParams(response.headers.get('location')?.split('?')[1]).get('google')
  const connected = ConnectResult.parse(
    await ok(
      await accountClient.call(
        'sources/connect',
        {
          request: randomUUID(),
          input: { login: { provider: 'gsc', account }, target: 'sc-domain:' + domain },
        },
        workspaceId,
      ),
    ),
  )
  assert.ok(connected.ok && connected.state.source?.snapshot?.kind === 'search')
  return connected.state.source.snapshot
}

// One audit of the given pages, `age` days old.
export async function readPages(
  site: Site,
  workspaceId: WorkspaceId,
  files: { path: string; html: string }[],
  age = 0,
) {
  const worker = await openDatabase({ url: site.urls.worker, role: 'worker', epoch: site.epoch, policy })
  try {
    const { operationId } = await importSite(site.db, site.fixture.owner, workspaceId, randomUUID(), {
      ...{ mode: 'export', pageLimit: 25, files },
    })
    await processAudit(worker, sampleSource, operationId, () => Date.now() - age * 86400000)
  } finally {
    await worker.close()
  }
}

// A page as Google shows it: clicks now and before, impressions, position now and before.
export type SearchPage = {
  title: string
  path: string
  phrase: string
  clicks: [now: number, before: number]
  impressions: number
  position: [now: number, before: number]
  sentences: number
}
const sentences = [
  'Bei diesem Thema zählt vor allem die saubere Arbeit am Holz.',
  'Wir planen den Aufbau mit dir und nennen dir vorher einen festen Preis.',
  'Die Bretter werden breiter, deshalb passt der Deckel oft nicht mehr.',
  'Laut einer Studie halten 80 % der Beete länger als zehn Jahre.',
]
export const pageFiles = (domain: string, pages: SearchPage[]) => [
  {
    path: '/',
    html: `<html lang="de"><title>Start</title><main><h1>Start</h1>${pages
      .map(({ path, title }) => `<a href="${path}">${title}</a>`)
      .join(' ')}</main></html>`,
  },
  ...pages.map(({ title, path, phrase, sentences: count }, seed) => ({
    path,
    html: `<html lang="de"><head><title>${title}</title><link rel="canonical" href="https://${domain}${path}"></head><body><main><h1>${title}</h1><h2>Ablauf</h2><p>Mehr zu ${phrase}. ${Array.from(
      { length: count },
      (_, i) => sentences[(i + seed) % sentences.length] + ((i + 1) % 5 === 0 ? '</p><p>' : ''),
    ).join(' ')}</p></main></body></html>`,
  })),
]

// Answers for these pages, also for one of them alone. No traffic leaves the test.
export function searchPages(
  domain: string,
  pages: SearchPage[],
): Pick<ReturnType<typeof googleFixture>, 'providers' | 'calls'> {
  const { providers, calls } = googleFixture()
  const send = providers.externalSend
  assert.ok(send)
  const origin = 'https://' + domain
  const externalSend: Transport = async (input) => {
    const data = (await send(input)).replaceAll('garten.example', domain)
    if (!input.url.endsWith('/searchAnalytics/query') || !input.body) return data
    const filter = z.object({ dimension: z.string(), operator: z.string(), expression: z.string() })
    const asked = z
      .object({
        ...{ startDate: z.string(), endDate: z.string(), dimensions: z.array(z.string()) },
        type: z.string(),
        dimensionFilterGroups: z.array(z.object({ filters: z.array(filter) })).optional(),
      })
      .parse(JSON.parse(input.body))
    if (asked.type !== 'web') return data
    const then = asked.endDate < '2026-11-15' ? 1 : 0
    const wanted = (asked.dimensionFilterGroups ?? []).flatMap(({ filters }) => filters)
    const shown = pages.filter(({ path }) =>
      wanted.every(
        ({ dimension, operator, expression }) =>
          dimension !== 'page' ||
          (operator === 'equals'
            ? expression === origin + path
            : new RegExp(expression).test(origin + path)),
      ),
    )
    const cell = (keys: string[], clicks: number, impressions: number, position: number) => ({
      ...{ keys, clicks, impressions, position, ctr: impressions ? clicks / impressions : 0 },
    })
    const clicks = shown.reduce((sum, page) => sum + page.clicks[then], 0)
    const impressions = shown.reduce((sum, page) => sum + page.impressions, 0)
    const days: string[] = []
    for (let at = Date.parse(asked.startDate); at <= Date.parse(asked.endDate); at += 86400000)
      days.push(new Date(at).toISOString().slice(0, 10))
    const key = asked.dimensions.join(',')
    const rows =
      key === 'date'
        ? days.map((day) => cell([day], 1, 10, 8))
        : key === 'page'
          ? shown.map((page) =>
              cell([origin + page.path], page.clicks[then], page.impressions, page.position[then]),
            )
          : key === 'query,page'
            ? shown.flatMap(({ path, phrase, ...page }) =>
                ['', ' kosten', ' anbieter'].map((more, i) =>
                  cell(
                    [phrase + more, origin + path],
                    Math.round(page.clicks[then] / (i + 2)),
                    Math.round(page.impressions / (i + 2)),
                    page.position[then] + i,
                  ),
                ),
              )
            : key === 'query'
              ? [...new Set(shown.map(({ phrase }) => phrase))].map((phrase) => {
                  const same = shown.filter((page) => page.phrase === phrase)
                  const sum = (value: (page: SearchPage) => number) =>
                    same.reduce((total, page) => total + value(page), 0)
                  return cell(
                    [phrase],
                    sum((page) => page.clicks[then]),
                    sum((page) => page.impressions),
                    sum((page) => page.position[then]) / same.length,
                  )
                })
              : key === ''
                ? [cell([], clicks, impressions, 8)]
                : null
    if (!rows) return data
    return JSON.stringify({ rows, responseAggregationType: 'byPage' })
  }
  return { providers: { ...providers, externalSend }, calls }
}
