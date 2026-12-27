import { fromJsonSchema, type JsonSchemaValidator, type McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { Fault } from '@crawlfoundry/core'
import { holds, type ConnectionCaller } from '@crawlfoundry/core/capabilities/execute'
import type { Offer } from '@crawlfoundry/core/capabilities/tools'
import { toolFailure } from './mcp-errors.ts'

// The capability checks its own input and names the fields in its answer, which a
// model can correct. A refusal by the protocol library would hide them.
const unchecked = {
  getValidator<T>(): JsonSchemaValidator<T> {
    return (value) => ({ valid: true, data: value as T, errorMessage: undefined })
  },
}

// Figures and result pages of any phrase come from two sources. One of them may be set up alone.
const elsewhere = (caller: ConnectionCaller, name: string) =>
  name === 'research_preview' && holds(caller, 'keywords', 'buy')
    ? 'keyword_data_preview has a source of its own: with phrases it prices figures, with data positions the current result pages too.'
    : undefined
export function registerOffer(
  server: McpServer,
  caller: ConnectionCaller,
  { name, config, run }: Offer,
  beside?: Record<string, unknown>,
) {
  const inputSchema = fromJsonSchema(config.inputSchema, unchecked)
  server.registerTool(name, { ...config, inputSchema }, async (args: unknown) => {
    try {
      const plain = z.record(z.string(), z.unknown()).safeParse(args ?? {})
      if (!plain.success) throw new Fault('invalid_request')
      const result = await run(caller, { ...plain.data })
      return {
        structuredContent: { ...result },
        content: [{ type: 'text' as const, text: JSON.stringify(result) }],
        ...(beside && { _meta: beside }),
      }
    } catch (error) {
      return toolFailure(error, name, elsewhere(caller, name))
    }
  })
}
