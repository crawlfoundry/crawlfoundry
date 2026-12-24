import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { OAuthStart } from '@crawlfoundry/contracts/google'
import { MutationResult } from '@crawlfoundry/contracts/keywords'
import { ConnectResult } from '@crawlfoundry/contracts/sources'
import { countAnswers, importSite, policy, startAudit } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { openDatabase } from '@crawlfoundry/database'
import { sampleSource } from '@crawlfoundry/worker/sample'
import { type featureClient, ok } from '../features.ts'
import type { product } from './product.ts'

type Site = Awaited<ReturnType<typeof product>>['site']
type Owner = Awaited<ReturnType<typeof featureClient>>

// Fills one area of the overview after the other, always through the paths the product uses.
export function overviewFixture(site: Site, owner: Owner) {
  const save = async (title: string, body: unknown, target?: string) => {
    const id = randomUUID()
    const input = { id, title, body, maximumCents: 0, version: null }
    await ok(await owner.call('documents/save', input, target))
    return id
  }
  return {
    async connect(provider: 'gsc' | 'ga4', target: string) {
      const start = OAuthStart.parse(
        await ok(await owner.call('google/begin', { provider, label: provider, shared: false })),
      )
      const state = new URL(start.url).searchParams.get('state')
      assert.ok(state)
      const auth = await owner.callback(new URLSearchParams({ state, code: 'fixture-' + provider }))
      assert.equal(auth.status, 303)
      const account = new URLSearchParams(auth.headers.get('location')?.split('?')[1]).get('google')
      const result = ConnectResult.parse(
        await ok(
          await owner.call('sources/connect', {
            request: randomUUID(),
            input: { login: { provider, account }, target },
          }),
        ),
      )
      assert.ok(result.ok && result.state.source?.snapshot)
    },
    async keywords(phrases: [phrase: string, volume: number][], tracked: boolean) {
      const saved = MutationResult.parse(
        await ok(
          await owner.call('keywords/import', {
            market: 'DE',
            language: 'de',
            device: 'desktop',
            engine: 'google',
            location: null,
            source: 'manual',
            list: 'Pflanzen',
            tracked,
            maximumCents: 0,
            entries: phrases.map(([phrase]) => ({ phrase, topic: null })),
          }),
        ),
      )
      for (const [index, [, volume]] of phrases.entries())
        await ok(
          await owner.call('keywords/readings', {
            id: saved.ids[index],
            reading: {
              kind: 'metrics',
              costCents: 0,
              source: 'manual',
              observedAt: Date.now() - 4000,
              value: {
                volume,
                difficulty: null,
                competition: null,
                cpc: null,
                intent: null,
                trend: [],
              },
            },
          }),
        )
      return saved.ids
    },
    async position(id: string | undefined) {
      await ok(
        await owner.call('keywords/readings', {
          id,
          reading: {
            kind: 'serp',
            costCents: 0,
            source: 'manual',
            observedAt: Date.now() - 4000,
            value: {
              depth: 1,
              results: [{ absolute: 1, organic: 1, url: 'https://garten.example/rosen', title: null }],
            },
          },
        }),
      )
    },
    competitor: () =>
      save('rosengarten.example · DE', {
        kind: 'competitor',
        domain: 'rosengarten.example',
        market: 'DE',
        note: null,
      }),
    async visibility() {
      const prompt = await save('Rosen im Winter', {
        kind: 'prompt',
        text: 'Wer bietet Winterrosen an?',
        brand: 'Garten',
        market: 'DE',
        language: 'de',
        tracked: true,
      })
      await save('Antwort', {
        kind: 'answer',
        prompt,
        model: 'Assistant A',
        observedAt: Date.now() - 5000,
        response: 'Garten hat Winterrosen.',
        citations: ['https://garten.example/winterrosen'],
        sources: [],
        followUps: [],
      })
      // Without a worker nobody counts the answer.
      await countAnswers(site.db, new AbortController().signal)
    },
    links: () =>
      save('Empfehlungen', {
        kind: 'links',
        domain: 'garten.example',
        date: '2026-03-20',
        partial: true,
        links: [
          {
            from: 'https://verein.example/freunde',
            to: 'https://garten.example/',
            first: '2026-03-14',
            lost: null,
            anchor: null,
            follow: true,
          },
        ],
      }),
    // Queues a crawl. Calling the result lets a worker finish it. The demo website
    // measures its own sample, an added website takes an export.
    async audit(workspace: WorkspaceId) {
      const page = (title: string) =>
        '<html lang="de"><head>' + title + '</head><body><h1>Rosen</h1></body></html>'
      const { fixture, db } = site
      const { operationId } =
        workspace === fixture.a
          ? await startAudit(db, fixture.owner, workspace, randomUUID(), {
              mode: 'sample',
              pageLimit: 25,
            })
          : await importSite(db, fixture.owner, workspace, randomUUID(), {
              mode: 'export',
              pageLimit: 25,
              files: [
                { path: '/', html: page('') },
                { path: '/rosen.html', html: page('<title>Rosen schneiden im Garten</title>') },
              ],
            })
      return async () => {
        const worker = await openDatabase({
          url: site.urls.worker,
          role: 'worker',
          epoch: site.epoch,
          policy,
        })
        try {
          await processAudit(worker, sampleSource, operationId)
        } finally {
          await worker.close()
        }
      }
    },
  }
}
