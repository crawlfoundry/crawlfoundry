import { NoInput } from '@crawlfoundry/contracts/agent/ai-visibility'
import { AssistantChoice, AssistantDefaults } from '@crawlfoundry/contracts/visibility-summary'
import { assistantDefaults, dataDays, visibilityOf } from '../index.ts'
import { answerRest, answerSave, answerTools } from './ai-answers.ts'
import { brandActions, brandRest } from './ai-brands.ts'
import { checkRest, checkTools } from './ai-checks.ts'
import * as figures from './ai-figures.ts'
import * as measured from './ai-measured.ts'
import { promptActions, promptRest, promptTools } from './ai-prompts.ts'
import { aiTerms } from './market-purchases.ts'
import { aiPurchases } from './ai-purchases.ts'
import { runRest } from './ai-runs.ts'
import { area, capability, tool } from './registry.ts'

const defaults = capability({
  id: 'ai_visibility.defaults',
  right: 'read',
  title: { de: 'Vorauswahl', en: 'Default assistants' },
  text: {
    de: 'Zeigt die vorausgewählten Assistenten dieser Website.',
    en: 'Shows the default assistants for this website.',
  },
  input: NoInput,
  output: AssistantDefaults,
  rest: { method: 'GET', path: '/ai/defaults' },
  example: {},
  async run({ db, actor, site }) {
    return { data: await assistantDefaults(db, actor, site.id, visibilityOf(db)) }
  },
})
const saveDefaults = capability({
  id: 'ai_visibility.defaults_save',
  right: 'write',
  title: { de: 'Vorauswahl speichern', en: 'Save default assistants' },
  text: {
    de: 'Speichert die Vorauswahl dieser Website. Eine leere Liste setzt sie zurück. Zeitpläne bleiben gleich.',
    en: 'Saves defaults for this website. An empty list resets them. Schedules stay unchanged.',
  },
  input: AssistantChoice,
  output: AssistantDefaults,
  rest: { method: 'PUT', path: '/ai/defaults' },
  example: { providers: ['local'] },
  async run({ db, actor, site }, { providers }) {
    return { data: await assistantDefaults(db, actor, site.id, visibilityOf(db), providers) }
  },
})
export const aiVisibility = area(
  'ai_visibility',
  { de: 'KI-Sichtbarkeit', en: 'AI visibility' },
  {
    tools: [
      tool(
        {
          name: 'ai_visibility_get',
          title: { de: 'KI-Sichtbarkeit', en: 'AI visibility' },
          text: {
            de: 'Wie KI-Assistenten über die Marke sprechen, in Zahlen. defaults: Vorauswahl. measurements: alle Assistenten zusammen mit Anteilen, Gewinnen und Verlusten. Dazu measured_questions: jede Frage bei jedem Assistenten, auch während einer Messung und mit dem Grund, wenn eine Antwort fehlt. measured_topics: Themen mit führender Marke. measured_sources: verlinkte und gelesene Seiten oder Domains. measured_source: die Fragen hinter einer davon. summary: Überblick mit Vergleich. share_of_voice: Anteil gegenüber Wettbewerbern im Verlauf. results: jede Frage gegen jeden Assistenten mit genannten Wettbewerbern und verlinkten Domains, mit gap nur die Lücken. changes: gewonnene und verlorene Antworten. topics: Themen mit Gewicht, Suchen und Anteil. brand, competitors, providers: was gezählt wird und wer gefragt werden kann, leer, wenn kein Zugang zu einem Assistenten eingerichtet ist. brand_report: jedes Modell zu einer Marke. Kostenlos. Neue Antworten holt ai_preview.',
            en: 'How AI assistants talk about the brand, in figures from stored answers. defaults: default assistants. measurements: all assistants together with shares, wins and losses. Its parts are measured_questions: every question at every assistant, also while a run is on its way, with the reason when an answer is missing. measured_topics: topics with their leading brand. measured_sources: pages or domains that answers link to or read. measured_source: the questions behind one of them. Start with summary: mentions, links, trend and top sources. share_of_voice: the brand against its competitors over time. results: every watched question against every assistant with the competitors named and the domains linked to, with gap=true only questions where nobody names the brand. changes: answers won and lost between two days. topics: share, weight and monthly searches per topic. brand and competitors: the names that count. providers: assistants that can be asked and their price, empty while no access to one is set up. brand_report: how each model treats one brand. Free. Read the wording with ai_answers, the linked pages with its views cited_pages and cited_domains. To ask now use ai_preview.',
          },
        },
        {
          view: {
            // The first one answers a call without a view.
            summary: figures.summary,
            check_terms: aiTerms,
            measurements: measured.measurements,
            measured_questions: measured.measuredQuestions,
            measured_topics: measured.measuredTopics,
            measured_sources: measured.measuredSources,
            export_sources: measured.exportSources,
            measured_source: measured.measuredSource,
            share_of_voice: figures.shareOfVoice,
            results: figures.results,
            changes: figures.changes,
            topics: figures.topics,
            brand: figures.brand,
            competitors: figures.competitors,
            providers: figures.providers,
            brand_report: figures.brandReport,
            defaults,
          },
        },
      ),
      ...aiPurchases,
      ...promptTools,
      tool(
        {
          name: 'ai_visibility_save',
          title: { de: 'Fragen und Marken speichern', en: 'Save questions and brands' },
          text: {
            de: 'Verwaltet, was KI-Assistenten gefragt wird und welche Namen in ihren Antworten zählen. Fragt selbst nichts, kostenlos. defaults: Vorauswahl speichern. prompt_add: eine Frage. prompt_change: Text, Thema oder Beobachtung einer Frage. prompt_bulk: viele anlegen oder ändern. from_keywords: gespeicherte Fragen aus der Keyword-Datenbank beobachten. topic_rename: Thema umbenennen oder zusammenführen. topic_mark: Themen als wichtig markieren oder nicht mehr. answer_add: eine selbst gelesene Antwort festhalten. brand: Schreibweisen der eigenen Marke. competitor_adopt: bestätigte Wettbewerber mitzählen. competitor_change: Name und Schreibweisen eines Wettbewerbers. Ein laufender bezahlter Zeitplan stellt beobachtete Fragen beim nächsten Lauf mit, die Antwort nennt die Kosten.',
            en: 'Manages what AI assistants are asked and which names count in their answers. It asks nobody by itself. Free. defaults: save default assistants. prompt_add: one question. prompt_change: wording, topic or watching of one. prompt_bulk: add or change many. from_keywords: watch saved keyword questions. topic_rename: rename a topic or join two. topic_mark: mark topics as important or no longer. answer_add: store an answer that a person or agent read in an assistant itself, never one that nobody saw. It counts in the figures from then on. brand: spellings and exclusions of the own brand. competitor_adopt: count confirmed competitors too. competitor_change: name and spellings of one competitor. Lists of names are replaced, so read them first with ai_visibility_get, view brand or competitors. A running paid schedule asks watched questions at its next run, so changing watching then needs the right to buy. The answer names the cost of that run.',
          },
        },
        {
          action: {
            ...promptActions,
            answer_add: answerSave,
            ...brandActions,
            defaults: saveDefaults,
          },
        },
      ),
      ...answerTools,
      ...checkTools,
    ],
    rest: [...promptRest, ...brandRest, ...answerRest, ...runRest, ...checkRest],
    through: ({ db, actor, site }) => dataDays.lastAnswered(db, actor, site.id),
    today: ({ db, actor, site }) => dataDays.answerDay(db, actor, site.id),
  },
)
