import { z } from 'zod'
import type { AgentType } from '@crawlfoundry/contracts/agents'
import type { AgentArea } from '@crawlfoundry/contracts/agent/common'
import { catalogTools } from '../agent-catalog.ts'
import { Fault } from '../index.ts'
import { capabilities } from './index.ts'
import { readable, type Capability } from './registry.ts'
import { once, pointed, terse, toolSchema } from './schemas.ts'
import { programInput } from './transport.ts'

// seo_knowledge already reads these in full. Its search only returns ten hits.
const covered = new Set(['knowledge.topics', 'knowledge.chapter', 'knowledge.rule', 'knowledge.skill'])

// The fields of one query, as the model reads them.
const inputs = new WeakMap<Capability, ReturnType<typeof toolSchema>>()
function inputOf(entry: Capability) {
  const input = inputs.get(entry) ?? pointed(once(terse(toolSchema(entry.input.mcp), true)), '')
  inputs.set(entry, input)
  return input
}
export const ownForm = (entry: Capability) => ({
  id: entry.id,
  text: entry.text.en,
  input: inputOf(entry),
})

function listed(type: AgentType | 'chat', areas: readonly AgentArea[]) {
  return capabilities.areas.flatMap(({ area, capabilities: entries }) => {
    const queries = entries.filter((entry) => readable(type, areas, entry) && !covered.has(entry.id))
    const words = queries.map((entry) => {
      const { required = [] } = inputOf(entry)
      const name = entry.id.slice(area.length + 1)
      return name + (required.length ? '(' + required.join(',') + ') ' : ' ') + entry.title.en
    })
    return words.length ? [area + ': ' + words.join('; ')] : []
  })
}

// Every round pays for the offer again. So a query has only a few words in it, and its fields
// come on request or with the refusal of a wrong input.
export function ownTools(type: AgentType | 'chat', areas: readonly AgentArea[]) {
  const lines = listed(type, areas)
  if (!lines.length) return []
  return [
    {
      name: catalogTools.query,
      description:
        'Reads saved data of this website, one query per call. Prefer your other tools where they answer the question. A wrong input comes back with the fields of the query.',
      parameters: {
        type: 'object',
        properties: {
          id: {
            type: 'string',
            description:
              'Area and name with a dot between them, such as area.name. Required fields are in brackets.\n' +
              lines.join('\n'),
          },
          // Some providers refuse an object without a field.
          input: {
            type: 'object',
            description: `Fields of the query, see ${catalogTools.describe}.`,
            properties: { limit: { type: 'integer' }, cursor: { type: 'string' } },
            additionalProperties: true,
          },
        },
        required: ['id'],
        additionalProperties: false,
      },
    },
    {
      name: catalogTools.describe,
      description: `Purpose and fields of up to three queries of ${catalogTools.query}. Lists all queries without ids.`,
      parameters: {
        type: 'object',
        properties: { ids: { type: 'array', items: { type: 'string' }, maxItems: 3 } },
        additionalProperties: false,
      },
    },
  ]
}

const Asked = z.strictObject({ ids: z.array(z.string().max(100)).max(3) })
export function ownForms(type: AgentType | 'chat', areas: readonly AgentArea[], raw: unknown) {
  const { ids } = programInput(Asked, raw)
  if (!ids.length) return { queries: listed(type, areas) }
  return {
    queries: ids.map((id) => {
      const entry = capabilities.capabilities.find((item) => item.id === id)
      if (!entry || !readable(type, areas, entry)) throw new Fault('forbidden')
      return ownForm(entry)
    }),
  }
}
