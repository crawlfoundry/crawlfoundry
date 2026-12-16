import { once } from 'node:events'
import { createServer } from 'node:http'
import { json } from 'node:stream/consumers'
import { LocalVisibility } from '@crawlfoundry/core/providers'

export async function visibilityModel() {
  const calls: { path: string | undefined; body: unknown }[] = []
  const model = 'local-qa:1'
  const state = {
    answer: 'Foundry helps teams compare pages. [1] https://unverified.example/',
    citation: 'https://guide.example/pages',
    research: 'https://reference.example/index',
    model,
    finish: 'stop',
    status: 200,
    redirect: '',
    hold: () => Promise.resolve(),
  }
  const server = createServer((req, res) => {
    async function send() {
      calls.push({ path: req.url, body: await json(req) })
      await state.hold()
      res.writeHead(state.status, {
        'content-type': 'application/json',
        ...(state.redirect ? { location: state.redirect } : {}),
      })
      res.end(
        JSON.stringify({
          model: state.model,
          choices: [
            {
              finish_reason: state.finish,
              message: {
                role: 'assistant',
                content: state.answer,
                annotations: state.citation
                  ? [
                      {
                        type: 'url_citation',
                        url_citation: { url: state.citation, start_index: 0, end_index: 3 },
                      },
                    ]
                  : [],
              },
            },
          ],
          usage: { completion_tokens: 12 },
          sources: state.research ? [state.research] : [],
        }),
      )
    }
    send().catch(() => res.destroy())
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Expected a loopback port')
  const visibility = LocalVisibility.parse({ local: true, port: address.port, model, maximumCents: 0 })
  return {
    calls,
    state,
    providers: { visibility },
    [Symbol.asyncDispose]: () => server[Symbol.asyncDispose](),
  }
}
