import {
  BriefFact,
  BriefFactSaved,
  Opportunities,
  OpportunityFilter,
  PageClicks,
  PageClicksInput,
  PageScore,
  ScoreInput,
  StepTask,
} from '@crawlfoundry/contracts/agent/content'
import { BriefOnly, sample } from '@crawlfoundry/contracts/agent/content-api'
import { TaskCreated } from '@crawlfoundry/contracts/task-work'
import {
  addBriefFact,
  addresses,
  briefTask,
  contentOpportunities,
  contentScore,
  Fault,
  measurementOf,
  pageClicks,
  stepTask,
} from '../index.ts'
import { wrong } from './execute.ts'
import { nextPage, offset } from './paging.ts'
import { capability } from './registry.ts'

const link = addresses.sitePaths.content
export const opportunities = capability({
  id: 'content.opportunities',
  own: ['strategist', 'content_maker'],
  right: 'read',
  paged: true,
  usual: 5,
  title: { de: 'Chancen finden', en: 'Find opportunities' },
  text: {
    de: 'Zeigt Chancen für Seiten und Keywords. Bei gone zeigt careAction, ob du Links entfernen oder eine Weiterleitung prüfen solltest. Mögliche Klicks sind aus eigenen Daten geschätzt.',
    en: 'Find opportunities for pages and keywords. For gone pages, careAction suggests removing links or checking a redirect. Potential clicks are estimates from your own data.',
  },
  input: OpportunityFilter,
  output: Opportunities,
  rest: { method: 'GET', path: '/content/opportunities' },
  untrusted: ['items.title', 'items.url', 'items.keyword', 'items.market.location'],
  example: { sort: 'potential' },
  async run({ db, actor, site, page }, filter) {
    const data = await contentOpportunities(db, actor, site.id, {
      ...filter,
      limit: page.limit,
      offset: offset(page),
    })
    return {
      data,
      total: data.total,
      next: nextPage(page, data.total),
      link,
      source: 'mixed',
      asOf: data.auditAt ? Date.parse(data.auditAt) : null,
      missing: Object.entries(data.countReasons).flatMap(([name, reason]) =>
        reason ? [{ fields: ['counts.' + name], reason }] : [],
      ),
    }
  },
})
export const score = capability({
  id: 'content.score',
  own: ['strategist', 'content_maker'],
  right: 'read',
  title: { de: 'Seite bewerten', en: 'Score a page' },
  text: {
    de: 'Sieben Teile mit Belegen, Schritten und Verlauf. Unter 60 gemessenen Gewichtspunkten ist die Bewertung vorläufig.',
    en: 'Seven parts with evidence, next steps and history. Provisional below 60 measured weight points.',
  },
  input: ScoreInput,
  output: PageScore,
  rest: { method: 'GET', path: '/content/scores/{pageId}' },
  untrusted: [
    'url',
    'features.outline.text',
    'features.terms',
    'coverage',
    'parts.evidence',
    'steps.evidence',
  ],
  example: { pageId: sample.page },
  async run({ db, actor, site }, { pageId }) {
    const data = await contentScore(db, actor, site.id, pageId)
    return { data, link, asOf: Date.parse(data.at), source: 'mixed' }
  },
})
export const clicks = capability({
  id: 'content.clicks',
  own: ['strategist', 'content_maker'],
  right: 'read',
  outward: true,
  title: { de: 'Klickverlauf einer Seite', en: 'Clicks of a page over time' },
  text: {
    de: 'Klicks je Woche aus der Search Console mit dem Zeitraum davor. load holt einen fehlenden Zeitraum einmal kostenlos bei Google.',
    en: 'Clicks per week from Search Console with the period before. load reads a missing period from Google once, free of charge.',
  },
  input: PageClicksInput,
  output: PageClicks,
  rest: { method: 'POST', path: '/content/clicks' },
  untrusted: ['url'],
  example: { pageId: sample.page, period: '3m' },
  async run({ db, actor, site, as }, input) {
    const loader = as('search_console', 'run')
    if (input.load && !loader) throw wrong('load', 'needs_search_console_run')
    const searcher = as('search_console', 'read')
    const data = await pageClicks(
      db,
      measurementOf(db).sources,
      { reader: actor, searcher, loader },
      site.id,
      input,
    )
    return {
      data,
      link,
      source: 'search_console',
      asOf: data.readAt ? Date.parse(data.readAt) : null,
      missing: data.missing ? [{ fields: ['current', 'previous', 'weeks'], reason: data.missing }] : [],
    }
  },
})
export const fact = capability({
  id: 'content.fact',
  right: 'write',
  additive: true,
  idempotent: true,
  title: { de: 'Fakt ergänzen', en: 'Add a fact' },
  text: {
    de: 'Ergänzt das Wissen zum Keyword. Ein Mensch bestätigt den Eintrag. Du brauchst Schreibrechte im Wissen.',
    en: 'Adds knowledge about a keyword for a person to confirm. Requires permission to write knowledge.',
  },
  input: BriefFact,
  output: BriefFactSaved,
  rest: { method: 'POST', path: '/content/facts' },
  example: { keyword: 'rosen pflegen', text: 'Wir bieten im März einen Schnittkurs an.' },
  async run({ db, actor, site, as }, input) {
    const writer = as('knowledge', 'write')
    if (!writer) throw new Fault('forbidden')
    const data = await addBriefFact(db, { reader: actor, writer }, site.id, input)
    return { data, link, source: 'entered' }
  },
})
export const task = capability({
  id: 'content.brief_task',
  right: 'write',
  additive: true,
  idempotent: true,
  title: { de: 'Entwurf beauftragen', en: 'Request a draft' },
  text: {
    de: 'Legt zum gespeicherten Briefing eine Aufgabe im Action Center an. Du brauchst dort Schreibrechte.',
    en: 'Creates an Action Center task for a saved brief. Requires write permission there.',
  },
  input: BriefOnly,
  output: TaskCreated,
  rest: { method: 'POST', path: '/content/tasks' },
  example: { briefId: sample.brief },
  async run({ db, actor, site, as }, { briefId }) {
    const writer = as('actions', 'write')
    if (!writer) throw new Fault('forbidden')
    return {
      data: await briefTask(db, { reader: actor, writer }, site.id, briefId),
      link,
      source: 'entered',
    }
  },
})
export const steps = capability({
  id: 'content.step_task',
  right: 'write',
  additive: true,
  idempotent: true,
  title: { de: 'Schritte beauftragen', en: 'Request steps' },
  text: {
    de: 'Legt aus den nächsten Schritten einer Seite eine Aufgabe im Action Center an. Du brauchst dort Schreibrechte.',
    en: 'Creates an Action Center task from the next steps of a page. Requires write permission there.',
  },
  input: StepTask,
  output: TaskCreated,
  rest: { method: 'POST', path: '/content/step-tasks' },
  example: { pageId: sample.page },
  async run({ db, actor, site, as }, input) {
    const writer = as('actions', 'write')
    if (!writer) throw new Fault('forbidden')
    return {
      data: await stepTask(db, { reader: actor, writer }, site.id, input),
      link,
      source: 'calculated',
    }
  },
})
