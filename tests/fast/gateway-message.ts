import { IncomingMessage } from 'node:http'
import { Socket } from 'node:net'

export function message(
  type: string | undefined,
  body: string | Buffer,
  fields: Record<string, string[]> = {},
  status = 200,
) {
  const response = new IncomingMessage(new Socket())
  response.statusCode = status
  const headers = { ...(type !== undefined && { 'content-type': [type] }), ...fields }
  Object.defineProperties(response, {
    headersDistinct: { value: headers },
    headers: {
      value: Object.fromEntries(Object.entries(headers).map(([name, values]) => [name, values[0]])),
    },
  })
  response.complete = true
  response.push(typeof body === 'string' ? Buffer.from(body) : body)
  response.push(null)
  return response
}
