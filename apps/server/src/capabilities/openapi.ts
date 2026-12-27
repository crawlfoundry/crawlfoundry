import { Frame, type Texts } from '@crawlfoundry/contracts/agent/common'
import { Problem } from '@crawlfoundry/contracts/errors'
import { bases, isShared, readsQuery, type Capability, type Registry } from './registry.ts'
import { jsonSchema, type JsonSchema } from './schemas.ts'

type Language = keyof Texts
const texts = {
  about: {
    de: 'Zugang mit einem Schlüssel aus Einstellungen, Verbindungen. Jede Antwort trägt denselben Rahmen. Fehlende Werte sind null mit einem Grund in missing.',
    en: 'Access with a key from Settings, Connections. Every answer has the same frame. Missing values are null with a reason in missing.',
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
function operation(capability: Capability, language: Language, area: Texts) {
  const { id, input, rest, reach, right, example } = capability
  const needed = isShared(capability.area)
    ? `\`${right}\` ${texts.anyArea[language]}`
    : `\`${capability.area}:${right}\``
  const schema = jsonSchema(input.api, 'input')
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
  if (reach !== 'site' && id !== 'sites.list')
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
    description: `${capability.text[language]}\n\n${texts.right[language]}: ${needed}`,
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
// One document per language, written once at start. It describes the product, so
// it needs no sign-in and names nobody.
export function openApi({ areas }: Registry, language: Language, origin: string): string {
  const paths: Record<string, Record<string, unknown>> = {}
  for (const { title, capabilities } of areas)
    for (const capability of capabilities) {
      const path = bases[capability.reach] + capability.rest.path
      const entry = (paths[path] ??= {})
      entry[capability.rest.method.toLowerCase()] = operation(capability, language, title)
    }
  // Every answer adds its data to the frame.
  const shared = jsonSchema(Frame, 'output')
  delete shared.additionalProperties
  return JSON.stringify({
    openapi: '3.1.0',
    info: { title: 'Crawl Foundry', version: '1', description: texts.about[language] },
    servers: [{ url: origin }],
    security: [{ key: [] }],
    tags: areas.map(({ title }) => ({ name: title[language] })),
    paths,
    components: {
      securitySchemes: { key: { type: 'http', scheme: 'bearer' } },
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
