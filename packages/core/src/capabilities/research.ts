import { instant, type Missing } from '@crawlfoundry/contracts/agent/common'
import {
  Competitors,
  Ideas,
  IdeasInput,
  MetricRows,
  MetricsInput,
  Models,
  NoInput,
  sample,
  Starts,
  StartsInput,
  Towns,
  TownsInput,
} from '@crawlfoundry/contracts/agent/research'
import { metricDetails } from '@crawlfoundry/contracts/keywords'
import { QuestionSourceQuery, QuestionSources } from '@crawlfoundry/contracts/connect-link'
import { addresses, Fault, researchOf, researchStarts, storedFigures } from '../index.ts'
import { townsNamed } from '../market-places.ts'
import { area, capability, connecting, tool, type Call } from './registry.ts'
import { researchPreview } from './research-purchases.ts'
import { edits, topicTrash } from './research-edits.ts'
import * as runs from './research-runs.ts'
import * as benchmarks from './serp-benchmarks.ts'
import * as lookups from './serp-lookups.ts'
import * as serps from './serps.ts'
import { trends } from './search-trends.ts'

// Finding new keywords, figures of any phrase and stored result pages. Everything here is
// free, except what research_preview and keyword_data_preview name a price for.
const link = addresses.sitePaths.research

const search = { market: 'DE', language: 'de' } as const
// Without the source a research finds no new phrases either, so nothing here leads to one.
const unconnected = (call: Call): Missing[] => [
  {
    fields: ['phrases'],
    reason: 'not_connected',
    next:
      'This installation has no source for free suggestions, only its operator can set one up.' +
      (call.as('search_console', 'read') ? ' View starts has the own search queries.' : '') +
      (call.as('keywords', 'buy') ? ' keyword_data_preview prices figures for phrases you name.' : ''),
  },
]
const suggestions = capability({
  id: 'research.ideas',
  right: 'read',
  outward: true,
  title: { de: 'Vorschläge zu einem Begriff', en: 'Suggestions for a phrase' },
  text: {
    de: 'Womit die Suchmaschine einen Begriff ergänzt, bis zu 20 Suchanfragen. Speichert nichts.',
    en: 'How the search engine completes a phrase, up to 20 queries. It stores nothing.',
  },
  input: IdeasInput,
  output: Ideas,
  rest: { method: 'GET', path: '/research/ideas' },
  untrusted: ['phrases'],
  example: { search: 'gartenhaus', ...search },
  async run(call, { search: phrase, ...query }) {
    const { db, actor, site } = call
    const service = researchOf(db)
    if (!(await service.suggests())) return { data: { phrases: [] }, missing: unconnected(call), link }
    const { suggestions } = await service.live(actor, site.id, { phrase, ...query })
    return { data: { phrases: suggestions }, asOf: Date.now(), source: 'mixed', link }
  },
})
const questions = capability({
  id: 'research.questions',
  right: 'read',
  outward: true,
  title: { de: 'Fragen zu einem Begriff', en: 'Questions about a phrase' },
  text: {
    de: 'Fragen, die Menschen zu einem Begriff suchen, bis zu 20. Auf Deutsch und Englisch. Speichert nichts.',
    en: 'Questions people search around a phrase, up to 20. In German and English. It stores nothing.',
  },
  input: IdeasInput,
  output: Ideas,
  rest: { method: 'GET', path: '/research/questions' },
  untrusted: ['phrases'],
  example: { search: 'gartenhaus', ...search },
  async run(call, { search: phrase, ...query }) {
    const { db, actor, site } = call
    const service = researchOf(db)
    if (!(await service.suggests())) return { data: { phrases: [] }, missing: unconnected(call), link }
    const { suggestions } = await service.questions(actor, site.id, { phrase, ...query })
    return { data: { phrases: suggestions }, asOf: Date.now(), source: 'mixed', link }
  },
})
const starts = capability({
  id: 'research.starts',
  right: 'read',
  title: { de: 'Startpunkte aus der eigenen Suche', en: 'Starting points from own searches' },
  text: {
    de: 'Suchanfragen, die schon Klicks bringen oder knapp hinter der ersten Seite stehen. Mit market und language nur Suchanfragen auf Platz 4 bis 20, deren Rankings dort noch nicht beobachtet werden. Gute Begriffe für research_start.',
    en: 'Queries that already bring clicks or stand just behind the first page. With market and language only queries on places 4 to 20 whose rankings are not tracked there yet. Good seeds for research_start.',
  },
  input: StartsInput,
  output: Starts,
  rest: { method: 'GET', path: '/research/starts' },
  untrusted: ['items.phrase', 'items.page'],
  example: {},
  async run({ db, actor, as, site }, { market, language }) {
    if (!market !== !language)
      throw new Fault('invalid_request', {
        fields: [{ path: market ? 'language' : 'market', issue: 'required' }],
      })
    // These rows belong to Search Console, so its right decides too.
    if (!as('search_console', 'read'))
      return {
        data: { from: null, to: null, items: [] },
        missing: [{ fields: ['items'], reason: 'no_right' }],
        link,
      }
    const found = await researchStarts(db, actor, site.id, market && language && { market, language })
    return {
      data: { from: found.period?.from ?? null, to: found.period?.to ?? null, items: found.rows },
      asOf: found.asOf,
      source: found.source,
      coverage: found.coverage,
      missing: found.missing.map(({ reason }): Missing => ({ fields: ['items'], reason })),
      link,
    }
  },
})
const competitors = capability({
  id: 'research.competitors',
  right: 'read',
  title: { de: 'Bekannte Wettbewerber', en: 'Known competitors' },
  text: {
    de: 'Domains, die in Wissen, Rankings, Ergebnissen oder Analysen dieser Website vorkommen.',
    en: 'Domains that appear in the knowledge, rankings, results or analyses of this website.',
  },
  input: NoInput,
  output: Competitors,
  rest: { method: 'GET', path: '/research/competitors' },
  untrusted: ['items.label'],
  example: {},
  async run({ db, actor, site }) {
    const found = await researchOf(db).competitors(actor, site.id)
    return {
      data: {
        items: found.competitors.map(({ origins, ...entry }) => ({
          ...entry,
          origins: origins.map((origin) => (origin === 'brain' ? 'knowledge' : origin)),
        })),
      },
      source: 'mixed',
      link,
    }
  },
})
const questionSources = capability({
  id: 'research.question_sources',
  right: 'read',
  outward: true,
  title: { de: 'Fragen über Connect', en: 'Questions through Connect' },
  text: {
    de: 'Prüft kostenlos, ob du Google-Fragen mit Suchen findest. Mit ai siehst du auch die Länder und Sprachen für KI-Fragen.',
    en: 'Checks Google questions with searches for free. Set ai to include countries and languages for AI questions.',
  },
  input: QuestionSourceQuery,
  output: QuestionSources,
  rest: { method: 'GET', path: '/research/question-sources' },
  example: {},
  async run({ db, actor, site, as }, { ai }) {
    const visibility = ai ? as('ai_visibility', 'read') : undefined
    if (ai && !visibility) throw new Fault('forbidden')
    return { data: await researchOf(db).questionSources(actor, site.id, visibility), link }
  },
})
const models = capability({
  id: 'research.models',
  right: 'read',
  title: { de: 'KI-Modelle für Suchen', en: 'AI models for searches' },
  text: {
    de: 'Welche KI-Modelle gefragt werden können, ob sie ihre Suchen zeigen und was eine Frage höchstens kostet.',
    en: 'Which AI models can be asked, whether they show their searches and what one question costs at most.',
  },
  input: NoInput,
  output: Models,
  untrusted: ['items.name', 'items.model'],
  rest: { method: 'GET', path: '/research/models' },
  example: {},
  async run({ db, actor, site, as }) {
    const payer = as('research', 'buy')
    const found = await researchOf(db).models(actor, site.id)
    return {
      data: {
        items: found.models.map(({ label, model, queryOrigin, maximumCents }) => ({
          name: label,
          model,
          searches: queryOrigin,
          maximumCents: payer ? maximumCents : null,
        })),
      },
      ...(!found.models.length && {
        missing: [{ fields: ['items'], reason: 'not_connected' as const, next: connecting.operator }],
      }),
      link,
    }
  },
})
const towns = capability({
  id: 'research.towns',
  right: 'read',
  title: { de: 'Städte für lokales Suchvolumen', en: 'Towns for local search volume' },
  text: {
    de: 'Findet Städte und Regionen eines Landes mit ihrer Kennung place. Damit filtern research_get und keywords_list nach lokalem Suchvolumen und Vorschauen nennen seinen Preis.',
    en: 'Finds towns and regions of a country with their code place. The filters of research_get and keywords_list and the previews for local search volume take it.',
  },
  input: TownsInput,
  output: Towns,
  rest: { method: 'GET', path: '/research/towns' },
  untrusted: ['items.town', 'items.region'],
  example: { search: 'berlin', market: search.market },
  async run({ db, actor, site, as }, { search, market }) {
    const { list, towns } = await townsNamed(db, actor, site.id, { q: search, market })
    const states = { none: 'missing', requested: 'loading', ready: 'ready', failed: 'failed' } as const
    return {
      data: {
        list: list.usable ? 'ready' : states[list.state],
        items: towns.map(({ code, town, labelDe, region, kind }) => ({
          ...{ place: code, town: labelDe ?? town, region, kind },
        })),
      },
      ...(!list.usable && {
        missing: [
          {
            ...{ fields: ['items'], reason: 'not_connected' as const },
            next:
              list.state === 'requested'
                ? 'The list of towns is being loaded. Ask again in a minute.'
                : list.state === 'none' && as('local', 'run')
                  ? 'local_businesses with view places loads the towns of this country, free of charge.'
                  : connecting.operator,
          },
        ],
      }),
      link,
    }
  },
})
const metrics = capability({
  id: 'research.metrics',
  right: 'read',
  title: { de: 'Kennzahlen zu Begriffen', en: 'Figures of phrases' },
  text: {
    de: 'Suchvolumen, Schwierigkeit, Klickpreis und Suchabsicht für bis zu 700 Begriffe, soweit die Website sie schon hat. Kauft nichts. unknown nennt Begriffe ohne Werte. Den Preis dafür nennt keyword_data_preview mit phrases.',
    en: 'Search volume, difficulty, click price and intent for up to 700 phrases, as far as the website already has them. Buys nothing. unknown lists phrases without figures: keyword_data_preview takes them as phrases and names the price.',
  },
  input: MetricsInput,
  supplied: 'keywordDiscovery',
  output: MetricRows,
  rest: { method: 'POST', path: '/keyword-metrics/lookup' },
  idempotent: true,
  example: { ...search, phrases: [sample.phrase, 'unbekannter begriff'], trend: true },
  async run({ db, actor, site }, { trend = false, ...query }) {
    const found = await storedFigures(db, actor, site.id, query)
    const named = (wanted: boolean) =>
      found.rows.flatMap((row) =>
        row.measuredAt === null && row.withheld === wanted ? [row.phrase] : [],
      )
    return {
      data: {
        items: found.rows.flatMap((row) => {
          if (row.measuredAt === null) return []
          const { phrase, volume, change, difficulty, cpc, competition, intent, measuredAt } = row
          return [
            {
              ...{ phrase, volume, change, difficulty, cpc, competition, intent },
              ...metricDetails(row),
              measuredAt: instant(measuredAt),
              ...(trend && { trend: row.trend }),
            },
          ]
        }),
        unknown: named(false),
        withheld: named(true),
        note: 'The newest figures saved for these phrases. Lists of domains and gaps keep the figures of their own day, so they can name others, also for a phrase that is unknown here.',
      },
      asOf: found.asOf,
      source: 'mixed',
      coverage: found.coverage,
      missing: found.missing.map(({ fields, reason }): Missing => ({
        fields: fields.map((name) => 'items.' + name),
        reason,
      })),
      link,
    }
  },
})

export const research = area(
  'research',
  { de: 'Keyword-Recherche', en: 'Keyword research' },
  {
    tools: [
      tool(
        {
          name: 'research_ideas',
          title: { de: 'Ideen für Keywords', en: 'Ideas for keywords' },
          text: {
            de: 'Schnelle Ideen, bevor eine Recherche beginnt. ideas: Vorschläge der Suchmaschine zu einem Begriff. questions: Fragen dazu. question_sources: verfügbare Fragenfilter über Connect. starts: eigene Suchanfragen mit Potenzial, mit market und language nur noch nicht beobachtete. competitors: bekannte Wettbewerber. models: KI-Modelle, deren Suchen sich abfragen lassen. towns: Städte mit ihrer Kennung place für lokales Suchvolumen. Kostenlos, speichert nichts. Mehr findet research_start. Orte für Suchergebnisse findet local_businesses mit places.',
            en: 'Quick ideas before a research starts. ideas: suggestions of the search engine for a phrase. questions: questions about it. question_sources: available question filters through Connect. starts: own queries with potential, with market and language only those not tracked yet. competitors: known rivals. models: AI models whose searches can be asked. towns: towns with their code place for local search volume. Free, stores nothing. research_start finds far more. For search result locations use local_businesses with places.',
          },
        },
        {
          view: {
            ideas: suggestions,
            questions,
            question_sources: questionSources,
            starts,
            competitors,
            models,
            towns,
          },
        },
      ),
      tool(
        {
          name: 'research_start',
          title: runs.start.title,
          text: {
            de: 'Startet eine Recherche zu bis zu 20 Begriffen (start) oder erweitert eine vorhandene (extend). Kostenlos. Nach etwa einer Minute zeigt research_get die Keywords, Themen und Fragen.',
            en: 'Starts a research for up to 20 phrases (start) or extends an existing one (extend). Free. After about a minute research_get shows the keywords, topics and questions.',
          },
        },
        { action: { start: runs.start, extend: runs.extend } },
      ),
      tool(
        {
          name: 'research_get',
          title: { de: 'Recherchen lesen', en: 'Read researches' },
          text: {
            de: 'Liest Recherchen über ihre Nummer. list: alle Recherchen. summary: Stand und Quellen. keywords: Funde nach Filter, mit -opportunity die besten zuerst. topics: Gruppen, je eine Seite wert. questions: Fragewörter. fanouts: Suchen der KI-Modelle. keyword: ein Fund im Detail. compare: gegen eine ältere. orders: Käufe. Passendes übernimmt research_save, fehlende Kennzahlen bepreist research_preview.',
            en: 'Reads researches by their number. list: all of them. summary: state and sources. keywords: what was found by filter, sort -opportunity for the best first. topics: groups, each worth a page. questions: question words. fanouts: searches of AI models. keyword: one find in detail. compare: against an older one. orders: purchases. Keep good ones with research_save, for missing figures ask research_preview.',
          },
        },
        {
          view: {
            list: runs.runs,
            summary: runs.summary,
            keywords: runs.keywords,
            topics: runs.topics,
            questions: runs.questions,
            fanouts: runs.fanouts,
            keyword: runs.keyword,
            compare: runs.compare,
            orders: runs.orders,
          },
        },
      ),
      tool(
        {
          name: 'research_save',
          title: { de: 'Recherche übernehmen und ordnen', en: 'Keep and organize a research' },
          text: {
            de: 'save übernimmt gefundene Keywords mit ihren Kennzahlen in die Keyword-Datenbank, auf Wunsch in eine Liste, und braucht auch das Recht, Keywords zu ändern. mark: Unpassendes ausblenden (hidden) oder in ein eigenes Thema legen (topic). run: Name, Notiz und dauerhaft behalten. topic_add und topic_rename: eigene Themen neben den berechneten. Kostenlos. Rankings danach mit rankings_track beobachten, löschen und zurückholen mit items_delete und items_restore.',
            en: 'save takes found keywords with their figures into the keyword database, if wanted into a list, and also needs the right to change keywords. mark: hide what does not fit (hidden) or put it into a topic of its own (topic). run: name, note and keeping it for good. topic_add and topic_rename: own topics beside the computed ones. Free. To watch rankings use rankings_track afterwards. To delete and restore use items_delete and items_restore.',
          },
        },
        {
          action: {
            save: runs.save,
            mark: edits.keywords,
            run: runs.edit,
            topic_add: edits.topicAdd,
            topic_rename: edits.topicRename,
          },
        },
      ),
      tool({ name: 'research_metrics', title: metrics.title, text: metrics.text }, metrics),
      tool(
        {
          name: 'serp_get',
          title: { de: 'Ergebnisseiten lesen', en: 'Read result pages' },
          text: {
            de: 'Gespeicherte Suchergebnisse. Für gespeicherte Keywords, keywordId nimmt die Kennung oder den Begriff selbst: page (wer dort steht, mit häufigen Fragen), changes (Bewegung zwischen zwei Messungen), competitors (stärkste Domains über viele Keywords), pages (Keywords nach Bestandteil, etwa ai_overview). Für jeden Begriff: lookups (nachgeschlagene Seiten), lookup (eine davon). history: wie stabil die ersten zehn sind. course: Platz jeder Website je Monat. benchmarks, benchmark: eigene Seite gegen die ersten zehn, gestartet mit serp_benchmark. Kostenlos. Neue Seiten: research_preview mit action serp_pages, für gespeicherte Keywords keyword_data_preview.',
            en: 'Stored search results. For saved keywords, keywordId takes the ID or the phrase itself: page (who ranks, with common questions), changes (what moved between two measurements), competitors (strongest domains over many keywords), pages (keywords by part of the page, such as ai_overview). For any phrase: lookups (pages that were looked up), lookup (one of them). history: how stable the first ten are. course: place of each website by month. benchmarks, benchmark: the own page against the first ten, started with serp_benchmark. Free. New pages: research_preview with action serp_pages, for saved keywords keyword_data_preview.',
          },
        },
        {
          view: {
            page: serps.page,
            changes: serps.changes,
            history: serps.history,
            course: serps.course,
            course_export: serps.exportCourse,
            competitors: serps.competitors,
            pages: serps.pages,
            lookups: lookups.list,
            lookup: lookups.page,
            benchmarks: benchmarks.list,
            benchmark: benchmarks.page,
          },
        },
      ),
      researchPreview,
      tool(
        {
          name: 'serp_benchmark',
          title: benchmarks.start.title,
          text: {
            de:
              benchmarks.start.text.de +
              ' Läuft im Hintergrund, meist unter einer Minute. Ergebnis: serp_get mit view benchmark. Nutze es vor content_briefs oder einer Überarbeitung.',
            en: 'Compares a page of the website with the first ten results of a stored result page: words, headings, links, authority, median and what is missing. If none ranks yet, only the results. The own crawler reads the pages, nothing is bought. It runs in the background, usually under a minute. Read it with serp_get, view benchmark. Use it before writing or revising a page. After a change of the own page call it again with fresh: true.',
          },
        },
        benchmarks.start,
      ),
      ...trends.tools,
    ],
    rest: [
      ...[...runs.trashAndFiles, ...topicTrash, ...lookups.trashAndFiles],
      ...[...benchmarks.trashAndFiles, ...trends.rest],
    ],
  },
)
