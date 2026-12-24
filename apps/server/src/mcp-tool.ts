import type { McpServer } from '@modelcontextprotocol/server'
import type { z } from 'zod'
import type { Database, Principal } from '@crawlfoundry/database'
import { toolFailure } from './mcp-errors.ts'
import { checked, input } from './transport.ts'

// Tool groups differ in their trust notice and hints. Registration, validation
// and the text and structured representations of a result stay the same.
export function toolGroup(
  warning: string,
  { readOnlyHint, ...hints }: { readOnlyHint: boolean; idempotentHint?: true },
) {
  return function define<S extends z.ZodObject, O extends z.ZodObject>(
    name: string,
    title: string,
    description: string,
    inputSchema: S,
    outputSchema: O,
    run: (db: Database, actor: Principal, target: z.output<S>) => Promise<z.output<O>>,
  ) {
    const annotations = { readOnlyHint, destructiveHint: false, ...hints, openWorldHint: false }
    const config = {
      title,
      description: description + ' ' + warning,
      inputSchema,
      outputSchema,
      annotations,
    }
    // Clients may omit arguments for tools whose schema declares no fields.
    const validate = (raw: unknown) =>
      input(inputSchema, raw === undefined && Object.keys(inputSchema.shape).length === 0 ? {} : raw)
    function register(server: McpServer, db: Database, actor: Principal) {
      return server.registerTool<z.ZodObject, z.ZodObject>(name, config, async (args: unknown) => {
        try {
          const result = checked(outputSchema, await run(db, actor, validate(args)))
          return {
            structuredContent: result,
            content: [{ type: 'text' as const, text: JSON.stringify(result) }],
          }
        } catch (error) {
          return toolFailure(error, name)
        }
      })
    }
    return { name, config, validate, register }
  }
}
export type McpTool = ReturnType<ReturnType<typeof toolGroup>>
