import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import {
  GithubProject,
  RepositoryConnection,
  RepositoryPreview,
  type GithubAccount,
  type RepositoryPreviews,
} from '@crawlfoundry/contracts/repository'
import { Fault } from '@crawlfoundry/core'

// Written by the broker alone, on its own volume. The application, agents and
// builds never mount it. It replaces the hand-written github-app file.
export const storeDirectory = '/var/lib/cf-github'
export const GithubApp = z.strictObject({
  appId: z.int().positive(),
  botId: z.int().positive(),
  slug: z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,98}[a-z0-9])?$/),
  clientId: z.string().regex(/^[a-zA-Z0-9._-]{1,128}$/),
  clientSecret: z.string().regex(/^[!-~]{16,512}$/),
  privateKey: z.string().max(16_384),
})
export type GithubApp = z.output<typeof GithubApp>
const Bound = RepositoryConnection.omit({ revision: true })
type Bound = z.output<typeof Bound>
const State = z.strictObject({
  origin: z.string(),
  epoch: z.uuid(),
  app: GithubApp.nullable(),
  bindings: z.array(Bound).max(5000),
  // Projects each person confirmed on GitHub for one organization, one row per
  // person and account like in the database. Absent before the first.
  shares: z
    .array(
      Bound.pick({ organizationId: true, installationId: true }).extend({
        person: z.uuid(),
        projects: z.array(GithubProject),
      }),
    )
    .optional(),
  // Opens protected previews of one repository. Absent until somebody saves one.
  bypasses: z
    .array(Bound.pick({ workspaceId: true, repositoryId: true }).extend({ secret: z.string().max(128) }))
    .max(5000)
    .optional(),
})
type State = z.output<typeof State>
// What the last look at each preview found, for the settings page. Kept apart:
// it holds no secret, and losing it only means looking again.
const Seen = Bound.pick({ workspaceId: true, repositoryId: true }).extend({
  state: RepositoryPreview.shape.state.unwrap(),
  checkedAt: z.int().positive(),
})
const Previews = z.strictObject({ epoch: z.uuid(), rows: z.array(Seen).max(5000) })
type Site = Pick<Bound, 'workspaceId' | 'repositoryId'>
export type PreviewState = z.output<typeof Seen>['state']
const files = { state: 'github.json', previews: 'previews.json' }
const maxBytes = 33_554_432

async function load<T>(directory: string, name: string, schema: z.ZodType<T>): Promise<T | null> {
  const file = await open(
    join(directory, name),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  ).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!file) return null
  try {
    const stat = await file.stat()
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.size > maxBytes ||
      (process.platform !== 'win32' && (stat.mode & 0o077) !== 0)
    )
      throw new Fault('unavailable')
    return schema.parse(JSON.parse(await file.readFile('utf8')))
  } finally {
    await file.close()
  }
}

async function save(directory: string, name: string, value: unknown) {
  const text = JSON.stringify(value)
  // Larger than the next start could read.
  if (Buffer.byteLength(text) > maxBytes) throw new Fault('unavailable')
  const temporary = join(directory, name + '.' + randomUUID())
  try {
    const file = await open(temporary, 'wx', 0o600)
    try {
      await file.writeFile(text)
      await file.sync()
    } finally {
      await file.close()
    }
    await rename(temporary, join(directory, name))
  } finally {
    await rm(temporary, { force: true })
  }
}

export async function githubStore(directory: string, context: { origin: string; epoch: string }) {
  const { origin, epoch } = context
  if (!(await lstat(directory)).isDirectory()) throw new Fault('unavailable')
  const stored = await load(directory, files.state, State)
  const noted = await load(directory, files.previews, Previews).catch(() => null)
  // The app belongs to one address. A restored installation keeps it, but every
  // website has to be connected again.
  let state: State = {
    origin,
    epoch,
    app: stored?.origin === origin ? stored.app : null,
    bindings: stored?.origin === origin && stored.epoch === epoch ? stored.bindings : [],
    ...(stored?.origin === origin &&
      stored.epoch === epoch &&
      stored.bypasses && { bypasses: stored.bypasses }),
    ...(stored?.origin === origin &&
      stored.epoch === epoch &&
      stored.shares && { shares: stored.shares }),
  }
  let seen = noted?.epoch === epoch ? noted.rows : []
  let queue: Promise<unknown> = Promise.resolve()
  function enqueue(write: () => Promise<void>) {
    const next = queue.then(write)
    queue = next.catch(() => undefined)
    return next
  }
  const secretOf = ({ workspaceId, repositoryId }: Site) =>
    state.bypasses?.find((row) => row.workspaceId === workspaceId && row.repositoryId === repositoryId)
      ?.secret
  const of =
    ({ workspaceId }: Pick<RepositoryConnection, 'workspaceId'>) =>
    (row: { workspaceId: string }) =>
      row.workspaceId === workspaceId
  const remember = (change: (rows: typeof seen) => typeof seen) =>
    enqueue(async () => {
      const rows = change(seen)
      if (rows === seen) return
      seen = rows
      // Only a note. Failing to keep it must not undo what a person just saved.
      await save(directory, files.previews, Previews.parse({ epoch, rows })).catch(() => undefined)
    })
  // Forgets what was seen of websites without a project.
  const prune = () =>
    remember((rows) => {
      const bound = rows.filter((row) =>
        state.bindings.some(
          (item) => item.workspaceId === row.workspaceId && item.repositoryId === row.repositoryId,
        ),
      )
      return bound.length === rows.length ? rows : bound
    })
  function preview(site: Site): RepositoryPreview {
    const row = seen.find(
      (item) => item.workspaceId === site.workspaceId && item.repositoryId === site.repositoryId,
    )
    const saved = secretOf(site) !== undefined
    return { state: row?.state ?? null, saved, checkedAt: row?.checkedAt ?? null }
  }
  function update(change: (current: State) => State) {
    return enqueue(async () => {
      const value = State.parse(change(state))
      await save(directory, files.state, value)
      state = value
    })
  }
  // One account serves one organization.
  function foreign(current: State, organizationId: string, installationId: number) {
    return [...current.bindings, ...(current.shares ?? [])].some(
      (row) => row.installationId === installationId && row.organizationId !== organizationId,
    )
  }
  // Whether somebody confirmed exactly this project for this organization or one of
  // its websites already uses it. The database keeps the same list.
  function known(current: State, c: RepositoryConnection) {
    const same = (project: GithubProject) =>
      project.repositoryId === c.repositoryId &&
      project.owner === c.owner &&
      project.repo === c.repo &&
      project.baseBranch === c.baseBranch
    const account = (row: Pick<Bound, 'organizationId' | 'installationId'>) =>
      row.organizationId === c.organizationId && row.installationId === c.installationId
    return (
      current.shares?.some((row) => account(row) && row.projects.some(same)) === true ||
      current.bindings.some((row) => account(row) && same(row))
    )
  }
  function find(input: unknown) {
    const parsed = RepositoryConnection.safeParse(input)
    return parsed.success
      ? state.bindings.find((bound) =>
          isDeepStrictEqual(parsed.data, { ...bound, revision: parsed.data.revision }),
        )
      : undefined
  }
  return {
    app: () => state.app,
    // An existing app is never replaced. That would cut off every connection.
    register: (app: GithubApp) =>
      update((current) => {
        if (current.app) throw new Fault('forbidden')
        return { ...current, app }
      }),
    lookup(input: unknown) {
      const row = find(input)
      if (!row) throw new Fault('forbidden')
      return { connection: row, previewOrigin: undefined, productionOrigin: undefined }
    },
    // Going live needs the newest connection. After a change to proposals only,
    // the previous connection below cannot merge anymore, whoever asks for it.
    mayMerge(connection: RepositoryConnection) {
      const { revision, ...asked } = connection
      void revision
      const newest = state.bindings.filter((row) => row.workspaceId === asked.workspaceId).at(-1)
      return asked.access === 'merge' && isDeepStrictEqual(newest, asked)
    },
    bypass: secretOf,
    preview,
    // Of every website of an organization that goes live after an approval.
    previews(organizationId: string): RepositoryPreviews {
      const newest = new Map(state.bindings.map((row) => [row.workspaceId, row]))
      return [...newest.values()]
        .filter((row) => row.organizationId === organizationId && row.access === 'merge')
        .map((row) => {
          const { workspaceId, repositoryId } = row
          return { workspaceId, repositoryId, ...preview(row) }
        })
    },
    // The secret of that look. Somebody may have saved another one meanwhile.
    note: (connection: RepositoryConnection, found: PreviewState, secret: string | undefined) =>
      remember((rows) => {
        if (secretOf(connection) !== secret) return rows
        const { workspaceId, repositoryId } = connection
        const row = { workspaceId, repositoryId, state: found, checkedAt: Date.now() }
        return [...rows.filter((item) => !of(connection)(item)), row]
      }),
    async protect(connection: RepositoryConnection, secret: string | null) {
      const { workspaceId, repositoryId } = connection
      await update((current) => ({
        ...current,
        bypasses: [
          ...(current.bypasses ?? []).filter((row) => row.workspaceId !== workspaceId),
          ...(secret ? [{ workspaceId, repositoryId, secret }] : []),
        ],
      }))
      // What was found with the previous secret says nothing about the new one.
      // Without any, the host still asks.
      await remember((rows) =>
        rows.flatMap((row) => {
          if (!of(connection)(row)) return [row]
          if (secret) return []
          return [{ ...row, state: row.state === 'open' ? row.state : ('protected' as const) }]
        }),
      )
    },
    // Replaces what this person confirmed in these accounts. The rest stays.
    share: (organizationId: string, person: string, accounts: GithubAccount[]) =>
      update((current) => {
        if (accounts.some((row) => foreign(current, organizationId, row.installationId)))
          throw new Fault('forbidden')
        const others = (current.shares ?? []).filter(
          (row) =>
            row.person !== person ||
            !accounts.some(({ installationId }) => installationId === row.installationId),
        )
        const added = accounts.map(({ installationId, projects }) => ({
          organizationId: organizationId as Bound['organizationId'],
          installationId,
          person,
          projects,
        }))
        return { ...current, shares: [...others, ...added] }
      }),
    shared: (c: RepositoryConnection) => known(state, c),
    bound: (connection: RepositoryConnection) => find(connection) !== undefined,
    knows: (organizationId: string, installationId: number) =>
      [...state.bindings, ...(state.shares ?? [])].some(
        (row) => row.installationId === installationId && row.organizationId === organizationId,
      ),
    belongs: (organizationId: string, installationId: number) =>
      !foreign(state, organizationId, installationId),
    async forget(installationId: number) {
      await update((current) => {
        const gone = current.bindings.filter((row) => row.installationId === installationId)
        const bindings = current.bindings.filter((row) => row.installationId !== installationId)
        const ended = (row: { workspaceId: string; repositoryId: number }) =>
          gone.some((b) => b.workspaceId === row.workspaceId && b.repositoryId === row.repositoryId)
        return {
          ...current,
          bindings,
          shares: (current.shares ?? []).filter((row) => row.installationId !== installationId),
          ...(current.bypasses && { bypasses: current.bypasses.filter((row) => !ended(row)) }),
        }
      })
      await prune()
    },
    // The database decides which connection counts. The previous one stays valid
    // here, so a failed save cannot cut off a working website.
    bind: (connection: RepositoryConnection) =>
      update((current) => {
        const { revision, ...bound } = connection
        void revision
        // The account may have ended while GitHub was asked about this project.
        if (foreign(current, bound.organizationId, bound.installationId) || !known(current, connection))
          throw new Fault('forbidden')
        const others = current.bindings.filter((row) => row.workspaceId !== bound.workspaceId)
        const mine = current.bindings.filter((row) => row.workspaceId === bound.workspaceId)
        const previous = mine.filter((row) => !isDeepStrictEqual(row, bound)).slice(-1)
        const usable = [...previous, bound].map((row) => row.repositoryId)
        const moved = mine.some((row) => row.organizationId !== bound.organizationId)
        // A secret ends with the last connection to its project and never follows
        // a website into another organization.
        const bypasses = current.bypasses?.filter(
          (row) =>
            row.workspaceId !== bound.workspaceId || (!moved && usable.includes(row.repositoryId)),
        )
        return {
          ...current,
          bindings: [...others, ...previous, bound],
          ...(bypasses && { bypasses }),
        }
      }),
    async unbind(workspaceId: string) {
      await update((current) => ({
        ...current,
        bindings: current.bindings.filter((row) => row.workspaceId !== workspaceId),
        ...(current.bypasses && {
          bypasses: current.bypasses.filter((row) => row.workspaceId !== workspaceId),
        }),
      }))
      await prune()
    },
  }
}
export type GithubStore = Awaited<ReturnType<typeof githubStore>>
