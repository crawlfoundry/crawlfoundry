import { Frame, type Texts } from '@crawlfoundry/contracts/agent/common'
import { StartTask } from '@crawlfoundry/contracts/agents'
import { Problem } from '@crawlfoundry/contracts/errors'
import { germanDescription } from './openapi-de.ts'
import { StartResult } from '../agent-task-start.ts'
import {
  bases,
  readsDirectory,
  isShared,
  readsQuery,
  type Capability,
  type Registry,
} from './registry.ts'
import { jsonSchema, type JsonSchema } from './schemas.ts'

type Language = keyof Texts
const texts = {
  about: {
    de: 'Zugang mit einem Schlüssel aus Einstellungen, Agenten und API. Antworten für Programme tragen denselben Rahmen. Fehlende Werte sind null mit einem Grund in missing.',
    en: 'Access with a key from Settings, Agents and API. Answers for programs share a frame. Missing values are null with a reason in missing.',
  },
  start: {
    de: 'Nur für angemeldete Personen mit Sitzung in der App. Sende zuerst {"quote":true}. Bestätige für Guthaben den angebotenen Höchstpreis maximumCents (1 bis 500 Eurocent) und in wallet nur proof und expiresAt. Nutze einen Zahler und einen neuen key je Bestätigung. Bei einer Wiederholung behältst du den key. Programme erhalten start_forbidden.',
    en: 'Signed-in people with an app session only. Send {"quote":true} first. For balance payments confirm the quoted maximumCents (1 to 500 EUR cents) and only proof and expiresAt in wallet. Use one payer and a new key per confirmation. Keep that key for retries. Programs receive start_forbidden.',
  },
  site: { de: 'Website aus GET /api/v1/sites', en: 'Website from GET /api/v1/sites' },
  organization: { de: 'Organisation der Verbindung', en: 'Organization of the connection' },
  failed: { de: 'Abgelehnt oder fehlgeschlagen', en: 'Refused or failed' },
  right: { de: 'Nötiges Recht', en: 'Right needed' },
  answer: { de: 'Antwort', en: 'Answer' },
  // Shared places have no area of their own.
  anyArea: { de: 'im betroffenen Bereich', en: 'in the area concerned' },
} satisfies Record<string, Texts>

// Rows name every field, but a caller gets only the chosen or usual ones and id.
function dataSchema({ output, paged }: Capability): JsonSchema {
  const schema = jsonSchema(output, 'output')
  const rows = schema.properties?.items?.items
  if (paged && rows) rows.required = rows.required?.filter((name) => name === 'id') ?? []
  return schema
}
// A tool may bundle several paths. Resolve the specific action named in the text.
const references: Record<string, string> = {
  actions_get: 'actions.events',
  actions_list: 'actions.suggestions',
  audit_findings: 'audit.finding_pages',
  audit_pages: 'audit.pages',
  backlinks_verify: 'backlinks.verify',
  chrome_speed: 'audit.site_comparison',
  knowledge_get: 'knowledge.document',
  link_suggestions: 'content.links',
  local_businesses: 'local.places',
  local_get: 'local.grids',
  schedules_list: 'automation.recipients',
  serp_get: 'research.lookups',
  serp_benchmark: 'research.benchmarks',
  sites_list: 'sites.customers',
  actions_save: 'actions.create',
  lab_read: 'ai_visibility.lab_read',
  ai_preview: 'ai_visibility.tool_preview',
  ai_prompts_list: 'ai_visibility.prompts',
  rankings_track: 'rankings.track',
  rankings_preview: 'rankings.preview',
  rankings_keywords: 'rankings.table',
  keyword_data_preview: 'keywords.data.preview',
  keywords_list: 'keywords.list',
  keywords_save: 'keywords.add',
  domains_save: 'domains.check.save',
  domains_compare: 'domains.checks',
  domains_preview: 'domains.preview',
  domains_get: 'domains.summary',
  competitors_get: 'competitors.list',
  backlinks_get: 'backlinks.overview',
  backlinks_list: 'backlinks.links',
  backlinks_preview: 'backlinks.preview_domain_check',
  local_save: 'local.business_add',
  local_preview: 'local.schedule_preview',
  purchases_confirm: 'purchases.confirm',
  runs_get: 'runs.get',
  reports_save: 'reports.create',
  schedules_save: 'automation.schedules.create',
  schedules_preview: 'automation.schedules.preview',
  research_start: 'research.start',
  research_get: 'research.get',
  trends_get: 'research.trends',
  items_restore: 'items.restore',
}
// A tool with several views needs the address of the view named in the sentence.
const specific: Record<string, string> = {
  'reports_get with view list': 'reports.list',
  'reports_get with view recipients': 'reports.recipients',
  'propose_recipients of reports_save': 'reports.propose_recipients',
  'view recipients of schedules_list': 'automation.recipients',
  'local_get (view grids)': 'local.grids',
  'local_businesses (view places)': 'local.places',
  'serp_benchmark or the view benchmarks': 'research.benchmarks',
  'domains_compare, views checks and check': 'domains.checks',
}

function describe(capabilities: Capability[], language: Language) {
  const paths = new Map(
    capabilities.map(({ id, reach, rest }) => [id, rest.method + ' ' + bases[reach] + rest.path]),
  )
  return (entry: Capability) => {
    const team = entry.reach === 'organization'
    const choices: Record<string, string> = {
      ...references,
      ...(entry.id === 'research.towns' && { research_get: 'research.list' }),
      ...(entry.id === 'keywords.tag_add' && { keywords_save: 'keywords.bulk' }),
      ...(entry.id === 'domains.check.save' && { domains_preview: 'domains.check.preview' }),
      ...(team && { runs_get: 'runs.organization.get' }),
      audit_start:
        entry.id === 'audit.site_comparison'
          ? 'audit.site_comparison.start'
          : 'audit.chrome_speed_update',
      reports_get: entry.id === 'reports.revoke' ? 'reports.links' : 'reports.deliveries',
      ...(entry.id === 'backlinks.lost_link_tasks' && { backlinks_list: 'backlinks.changes' }),
      ...(entry.id.endsWith('preview_domain_check') && {
        backlinks_list: team
          ? 'backlinks.organization_domain_check_rows'
          : 'backlinks.domain_check_rows',
        backlinks_get: team ? 'backlinks.organization_domain_checks' : 'backlinks.domain_checks',
      }),
    }
    const localize = (value: string) => {
      const text = language === 'de' ? germanDescription(value) : value
      let result = text.replace('…_preview', 'preview')
      if (!result.includes('_')) return result
      for (const [phrase, id] of Object.entries(specific)) {
        const address = paths.get(id)
        if (address && result.includes(phrase)) result = result.replaceAll(phrase, address)
      }
      return result
        .replace('from audit_start.', 'from ' + (paths.get('audit.start') ?? 'the audit') + '.')
        .replace(
          'as research_get lists it',
          'from ' + (paths.get('research.list') ?? 'the research list'),
        )
        .replace(
          /\b([a-z]+(?:_[a-z]+)+)\b(?:,? (?:mit |with )?(?:action (?:check|chrome_speed|business_add|competitor_pages|schedule)|view (?:events|links|deliveries|checked|domain_checks|changes|suggestions|rule|competitor_pages|lookups))\b)?/g,
          (whole, word: string) => paths.get(choices[word] ?? '') ?? whole,
        )
    }
    return localize
  }
}
function operation(
  capability: Capability,
  language: Language,
  area: Texts,
  localize: (value: string) => string,
) {
  const { id, input, rest, reach, right, example } = capability
  const needed = isShared(capability.area)
    ? `\`${right}\` ${texts.anyArea[language]}`
    : `\`${capability.area}:${right}\``
  const schema = jsonSchema(input.api, 'input')
  for (const field of Object.values(schema.properties ?? {}))
    if (field.description) field.description = localize(field.description)
  const query = readsQuery(capability)
  const own = Object.entries(schema.properties ?? {})
  const parameters = own
    .filter(([name]) => query || rest.params.includes(name))
    .map(([name, { description, ...value }]) => {
      const inPath = rest.params.includes(name)
      const type = value.type
      return {
        name,
        in: inPath ? 'path' : 'query',
        required: inPath || (schema.required?.includes(name) ?? false),
        ...(description && { description }),
        ...(!inPath && type === 'object' && { style: 'deepObject', explode: true }),
        ...(!inPath && type === 'array' && { style: 'form', explode: false }),
        schema: name === 'fields' && capability.brief ? { ...value, default: capability.brief } : value,
        ...(Object.hasOwn(example, name) && { example: example[name] }),
      }
    })
  const scope =
    reach === 'connection'
      ? []
      : [
          {
            name: reach === 'site' ? 'siteId' : 'organizationId',
            in: 'path',
            required: true,
            description: texts[reach][language],
            schema: { type: 'string', format: 'uuid' },
          },
        ]
  if (reach !== 'site' && !readsDirectory(id))
    scope.push({
      name: 'site',
      in: 'query',
      required: false,
      description: texts.site[language],
      schema: { type: 'string', format: 'uuid' },
    })
  const fields = own.filter(([name]) => !rest.params.includes(name))
  return {
    operationId: id,
    tags: [area[language]],
    summary: capability.title[language],
    description: `${localize(capability.text[language])}\n\n${texts.right[language]}: ${needed}`,
    'x-right': right,
    parameters: [...scope, ...parameters],
    ...(!query &&
      fields.length && {
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                ...schema,
                properties: Object.fromEntries(fields),
                required: schema.required?.filter((name) => !rest.params.includes(name)) ?? [],
              },
              example: Object.fromEntries(
                Object.entries(example).filter(([name]) => !rest.params.includes(name)),
              ),
            },
          },
        },
      }),
    responses: {
      [rest.status]: {
        description: texts.answer[language],
        content: {
          'application/json': {
            schema: {
              allOf: [
                component('schemas', 'Frame'),
                { type: 'object', required: ['data'], properties: { data: dataSchema(capability) } },
              ],
            },
          },
        },
      },
      default: component('responses', 'Problem'),
    },
  }
}

// A pointer inside this document, no address of the app.
function component(kind: 'schemas' | 'responses', name: string) {
  return { $ref: ['#', 'components', kind, name].join('/') }
}

// The app confirms a single run with its session, outside the connection API.
function taskStart(language: Language) {
  const content = (schema: JsonSchema) => ({ 'application/json': { schema } })
  return {
    operationId: 'actions.start_session',
    description: texts.start[language],
    security: [{ session: [] }],
    parameters: [
      ...['workspaceId', 'packageId'].map((name) => ({
        name,
        in: 'path',
        required: true,
        schema: { type: 'string', format: 'uuid' },
      })),
      { name: 'X-Crawl-Access', in: 'header', required: true, schema: { type: 'string' } },
      { name: 'Idempotency-Key', in: 'header', schema: { type: 'string', format: 'uuid' } },
    ],
    requestBody: { required: true, content: content(jsonSchema(StartTask, 'input')) },
    responses: {
      200: { description: texts.answer[language], content: content(jsonSchema(StartResult, 'output')) },
      default: component('responses', 'Problem'),
    },
  }
}
// One document per language, written once at start. It describes the product, so
// it needs no sign-in and names nobody.
export function openApi(registry: Registry, language: Language, origin: string): string {
  const paths: Record<string, Record<string, unknown>> = {}
  const localize = describe(registry.capabilities, language)
  for (const { title, capabilities } of registry.areas)
    for (const capability of capabilities) {
      const path = bases[capability.reach] + capability.rest.path
      const entry = (paths[path] ??= {})
      entry[capability.rest.method.toLowerCase()] = operation(
        capability,
        language,
        title,
        localize(capability),
      )
    }
  paths['/api/v1/workspaces/{workspaceId}/tasks/{packageId}/start'] = { post: taskStart(language) }
  // Every program answer adds its data to the frame.
  const shared = jsonSchema(Frame, 'output')
  delete shared.additionalProperties
  return JSON.stringify({
    openapi: '3.1.0',
    info: { title: 'Crawl Foundry', version: '1', description: texts.about[language] },
    servers: [{ url: origin }],
    security: [{ key: [] }],
    tags: registry.areas.map(({ title }) => ({ name: title[language] })),
    paths,
    components: {
      securitySchemes: {
        key: { type: 'http', scheme: 'bearer' },
        session: { type: 'apiKey', in: 'header', name: 'X-Crawl-Session' },
      },
      schemas: { Frame: shared, Problem: jsonSchema(Problem, 'output') },
      responses: {
        Problem: {
          description: texts.failed[language],
          content: { 'application/json': { schema: component('schemas', 'Problem') } },
        },
      },
    },
  })
}
