import type { RouteObjects } from './route-access-objects.ts'
import type { RouteRequest } from './route-access-requests.ts'

// Questions to AI assistants, their answers and measurements.
export function visibilityRequests(
  x: RouteObjects,
  period: { from: string; to: string },
): Record<string, RouteRequest> {
  return {
    'POST site/documents/visibility-runs': { body: { action: 'status', prompt: x.promptId } },
    'POST site/documents/visibility-schedule': { body: {} },
    'POST site/documents/visibility': { body: { page: 1 } },
    'POST site/documents/visibility-summary': { body: { period } },
    'POST site/documents/visibility-measurements': { body: {} },
    'POST site/documents/visibility-measured-questions': { body: {} },
    'POST site/keywords/from-questions': { body: { promptIds: [x.promptId], list: 'Fragen' } },
    'POST site/documents/visibility-from-keywords': {
      body: { keywordIds: [x.keywordId], brand: 'Garten' },
    },
    'POST site/documents/visibility-questions': {
      body: { action: 'track', prompts: [x.promptId], tracked: true },
    },
    'POST site/documents/visibility-measured-topics': { body: {} },
    'POST site/documents/visibility-measured-sources': { body: {} },
    'POST site/documents/visibility-measured-source': {
      body: { view: 'domains', item: 'garten.example' },
    },
    'POST site/documents/visibility-measured-source-export': { body: {} },
    'POST site/documents/visibility-defaults': { body: {} },
    'POST site/documents/visibility-measurement-stop': { body: { run: x.visibilityRunId } },
    'POST site/documents/visibility-results': { body: { period } },
    'POST site/documents/visibility-changes': { body: { period } },
    'POST site/documents/visibility-answer': { body: { id: x.answerId } },
    'POST site/documents/visibility-history': { body: { prompts: [x.promptId] } },
    'POST site/documents/visibility-brand-report': { body: { brand: 'Garten' } },
    'POST site/documents/visibility-citations': { body: { period } },
    'POST site/documents/visibility-citation': {
      body: { period, view: 'domains', item: 'garten.example' },
    },
    'POST site/documents/visibility-citation-export': { body: { period } },
    'POST site/documents/visibility-answer-export': { body: { page: 1 } },
    'POST site/documents/visibility-rivals': { body: { domains: ['shop.example'] } },
    'POST site/documents/visibility-topics': { body: { period } },
    'POST site/documents/visibility-voice': { body: { period, interval: 'week' } },
    'POST site/documents/visibility-topic-move': { body: { topics: ['Beete'], to: 'Garten' } },
    'POST site/documents/visibility-topic-mark': { body: { topics: ['Beete'], important: true } },
    'POST site/documents/visibility-topic-assign': { body: { prompts: [x.promptId], topic: 'Beete' } },
    'POST site/documents/visibility-topic-undo': {
      body: { from: 'Beete', back: [{ topic: null, prompts: [x.promptId] }] },
    },
    'POST site/documents/visibility-brand': { body: {} },
    'POST site/documents/visibility-brand-save': { body: { version: null, names: [], excludes: [] } },
    'POST site/documents/visibility-rival-names': { body: {} },
    'POST site/documents/visibility-rival-rename': {
      body: { id: x.competitorId, version: 1, names: ['Beet'] },
    },
  }
}
