import { Hono, type Context } from 'hono'
import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { Id } from '@crawlfoundry/contracts/agent/common'
import { agentConnections, exportService, exportSources, Fault } from '@crawlfoundry/core'
import { logContext, logged } from '@crawlfoundry/core/log'
import type { Services } from './services.ts'
import { codeFor, programInput, respondDownload } from './transport.ts'
import { openCaller } from './execute.ts'
import { chooseSite, enterSite, type ConnectionCaller } from '@crawlfoundry/core/capabilities/execute'
import { areaOfSource, filePaths } from '@crawlfoundry/core/capabilities/exports'

// The files behind exports_create. They open for the connection that asked, with its key, and
// for the person behind it in their own session (app.export_find). No capability, because the
// answer is the file itself and not JSON.
export function downloadRoutes(
  services: Services,
  bound: Pick<ConnectionCaller, 'db' | 'purchases'>,
  origin: string,
) {
  const { db } = bound
  // Built per request, once every service of the app has its prices.
  const files = () => exportService(db, exportSources(db))
  const app = new Hono()

  async function answer(c: Context, open: Open, site: WorkspaceId | null) {
    const actor = await services.actor(c.req.raw)
    const id = programInput(Id, c.req.param('id'))
    if (actor.kind === 'session') return respondDownload(c, (await open(actor, id)).file)
    const wanted = site ?? c.req.query('site')
    let caller = await openCaller(bound, actor, origin, wanted)
    if (!caller) throw new Fault('forbidden')
    // The file belongs to the grant of its customer.
    if (caller.connection.selection) caller = await enterSite(caller, chooseSite(caller, wanted).id)
    const opener: Actor = { ...caller.actor, area: 'any', right: 'read' }
    const started = performance.now()
    let area: ReturnType<typeof areaOfSource> = 'sites'
    const note = (outcome: string) =>
      agentConnections
        .noteCall(db, opener, {
          site,
          area,
          right: 'read',
          capability: 'exports.download',
          outcome,
          milliseconds: Math.round(performance.now() - started),
          requestId: String(logContext().requestId),
        })
        .catch(logged('connection.note_failed'))
    try {
      const { file, kind } = await open(opener, id)
      area = areaOfSource(kind)
      await note('ok')
      return respondDownload(c, file)
    } catch (error) {
      await note(codeFor(error))
      throw error
    }
  }
  type Actor = Awaited<ReturnType<Services['actor']>>
  type Open = (
    actor: Actor,
    id: string,
  ) => Promise<{ kind: string; file: Parameters<typeof respondDownload>[1] }>
  const opened = ({
    file: { name, kind },
    type,
    body,
  }: Awaited<ReturnType<ReturnType<typeof files>['open']>>) => ({
    kind,
    file: { name, type, body },
  })
  const pattern = (path: string) => path.replaceAll(/\{(\w+)\}/g, ':$1')
  app.get(pattern(filePaths.site), (c) => {
    const site = programInput(WorkspaceId, c.req.param('siteId'))
    return answer(c, async (actor, id) => opened(await files().open(actor, site, id)), site)
  })
  app.get(pattern(filePaths.organization), (c) => {
    const org = programInput(OrganizationId, c.req.param('organizationId'))
    return answer(c, async (actor, id) => opened(await files().organization.open(actor, org, id)), null)
  })
  return app
}
