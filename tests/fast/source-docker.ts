// The engine of update-docker.ts for packages somebody builds for their own computer. It keeps the
// built images and the migrations of the database in a file, because an update spans several runs.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { Release, Upstream } from '../../deploy/manifest.ts'
import * as engine from './update-docker.ts'

export const spawn = engine.spawn

const file = String(process.env.UPDATE_ENGINE)
const State = z.object({ images: z.record(z.string(), z.string()), history: z.array(z.string()) })
const packaged = (name: string): unknown =>
  JSON.parse(readFileSync(join(import.meta.dirname, name), 'utf8'))
const ok = (stdout = '') => ({ status: 0, stdout })

export function spawnSync(command: string, args: string[], options: { input?: string }) {
  const state = State.parse(JSON.parse(readFileSync(file, 'utf8')))
  const save = () => {
    writeFileSync(file, JSON.stringify(state))
  }
  const last = args.at(-1) ?? ''
  // A command that continues in another package runs as the real program there.
  if (command === process.execPath) {
    const real = process.getBuiltinModule('node:child_process')
    const { status, stdout, stderr } = real.spawnSync(command, args, {
      env: process.env,
      encoding: 'utf8',
      windowsHide: true,
    })
    process.stdout.write(stdout)
    process.stderr.write(stderr)
    return { status }
  }
  // The archive of a build context. The simulated engine does not read it.
  if (command === 'tar') return ok('archive')
  if (args[0] === 'build') {
    const value = (name: string) => args[args.indexOf(name) + 1] ?? ''
    state.images[value('-t')] = value('--label').split('=')[1] ?? ''
    save()
    return ok()
  }
  if (args[0] === 'image' && last.startsWith('crawlfoundry.local/')) {
    const [name = ''] = last.slice('crawlfoundry.local/'.length).split(':')
    const upstream = Upstream.parse(packaged('templates/images.json'))[name]?.id
    const source = state.images[last]
    if (args[3]?.includes('org.crawlfoundry.source')) return source ? ok(source) : { status: 1 }
    return upstream || source ? ok(upstream ?? 'sha256:' + source) : { status: 1 }
  }
  if (last.startsWith('SELECT id,digest FROM cf_schema.change')) return ok(state.history.join('\n'))
  const reply = engine.spawnSync(command, args, options)
  if (args[0] !== 'run' || reply.status !== 0 || !('stdout' in reply)) return reply
  // A copy for verification gets every migration of the package, the database only on request.
  const release = Release.parse(packaged('images/release.json'))
  const live = args.includes('cf0000000000000000_state')
  if (live && options.input?.startsWith('{"action":"migrate"')) {
    state.history = release.migrations.map(({ digest }, index) => index + 1 + '|' + digest)
    save()
  }
  const answer = z.record(z.string(), z.unknown()).parse(JSON.parse(z.string().parse(reply.stdout)))
  return ok(JSON.stringify({ ...answer, schema: live ? state.history.length : release.schema }))
}
