import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { comparisonWebInput, comparisonOutput } from '@crawlfoundry/contracts/content-comparison'
import type { ComparisonCall } from '@crawlfoundry/core/content-comparison'
import { Hono, type Context } from 'hono'
import { validator } from 'hono/validator'
import type { Services } from '../services.ts'
import { input, respond, sessionOnly } from '../transport.ts'

export function comparisonRoutes(actor: Services['actor'], call: ComparisonCall) {
  const session = sessionOnly(actor)
  const site = (c: Context) => input(WorkspaceId, c.req.param('workspaceId'))
  return new Hono()
    .post(
      '/list',
      validator('json', (raw) => input(comparisonWebInput.list, raw)),
      async (c) =>
        respond(
          c,
          comparisonOutput.list,
          await call(await session(c.req.raw), site(c), 'list', c.req.valid('json')),
          200,
        ),
    )
    .post(
      '/read',
      validator('json', (raw) => input(comparisonWebInput.read, raw)),
      async (c) =>
        respond(
          c,
          comparisonOutput.read,
          await call(await session(c.req.raw), site(c), 'read', c.req.valid('json')),
          200,
        ),
    )
    .post(
      '/preview',
      validator('json', (raw) => input(comparisonWebInput.preview, raw)),
      async (c) =>
        respond(
          c,
          comparisonOutput.preview,
          await call(await session(c.req.raw), site(c), 'preview', c.req.valid('json')),
          200,
        ),
    )
    .post(
      '/start',
      validator('json', (raw) => input(comparisonWebInput.start, raw)),
      async (c) =>
        respond(
          c,
          comparisonOutput.start,
          await call(await session(c.req.raw), site(c), 'start', c.req.valid('json')),
          200,
        ),
    )
    .post(
      '/stop',
      validator('json', (raw) => input(comparisonWebInput.stop, raw)),
      async (c) =>
        respond(
          c,
          comparisonOutput.stop,
          await call(await session(c.req.raw), site(c), 'stop', c.req.valid('json')),
          200,
        ),
    )
    .post(
      '/retry',
      validator('json', (raw) => input(comparisonWebInput.retry, raw)),
      async (c) =>
        respond(
          c,
          comparisonOutput.retry,
          await call(await session(c.req.raw), site(c), 'retry', c.req.valid('json')),
          200,
        ),
    )
    .post(
      '/own',
      validator('json', (raw) => input(comparisonWebInput.own, raw)),
      async (c) =>
        respond(
          c,
          comparisonOutput.own,
          await call(await session(c.req.raw), site(c), 'own', c.req.valid('json')),
          200,
        ),
    )
    .post(
      '/fill',
      validator('json', (raw) => input(comparisonWebInput.fill, raw)),
      async (c) =>
        respond(
          c,
          comparisonOutput.fill,
          await call(await session(c.req.raw), site(c), 'fill', c.req.valid('json')),
          200,
        ),
    )
    .post(
      '/draft',
      validator('json', (raw) => input(comparisonWebInput.draft, raw)),
      async (c) =>
        respond(
          c,
          comparisonOutput.draft,
          await call(await session(c.req.raw), site(c), 'draft', c.req.valid('json')),
          200,
        ),
    )
    .post(
      '/task',
      validator('json', (raw) => input(comparisonWebInput.task, raw)),
      async (c) =>
        respond(
          c,
          comparisonOutput.task,
          await call(await session(c.req.raw), site(c), 'task', c.req.valid('json')),
          200,
        ),
    )
    .post(
      '/remove',
      validator('json', (raw) => input(comparisonWebInput.remove, raw)),
      async (c) =>
        respond(
          c,
          comparisonOutput.remove,
          await call(await session(c.req.raw), site(c), 'remove', c.req.valid('json')),
          200,
        ),
    )
}
