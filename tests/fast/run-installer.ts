import * as os from 'node:os'
import { Console } from 'node:console'
import * as fs from 'node:fs'
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join } from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { compileFunction } from 'node:vm'
import { buildSync, transformSync } from 'esbuild'
import type * as Installer from '../../deploy/cf.ts'

const builtin = createRequire(import.meta.url)
type Module = { exports: object }
type Code = (...scope: unknown[]) => void
const compiled = new Map<string, Code>()

function compile(source: string) {
  const { code } = transformSync(source, {
    format: 'cjs',
    platform: 'node',
    target: 'node24',
    // A handover to another controller goes through the loader below as well.
    supported: { 'dynamic-import': false },
    define: {
      'import.meta.dirname': '__dirname',
      'import.meta.url': '__url',
      'import.meta.main': 'false',
    },
  })
  const scope = [
    'module',
    'require',
    '__dirname',
    '__url',
    'process',
    'console',
    'Date',
    'setTimeout',
    'setInterval',
  ]
  return compileFunction(code, scope) as Code
}

const programs = {
  cf: 'deploy/cf.ts',
  config: 'deploy/config.ts',
  control: 'deploy/control.ts',
}

// Packages the real controller with a simulated engine. The engine of a test file is the same
// in every case, so the first build serves all its installations.
export function installerPackage(...names: (keyof typeof programs)[]) {
  let files: { name: string; contents: Uint8Array }[] | undefined
  return (directory: string, alias: Record<string, string>) => {
    files ??= buildSync({
      entryPoints: names.map((name) => programs[name]),
      platform: 'node',
      bundle: true,
      target: 'node24',
      format: 'esm',
      outdir: '.',
      outExtension: { '.js': '.mjs' },
      alias,
      minifyWhitespace: true,
      write: false,
    }).outputFiles.map(({ path, contents }) => ({ name: basename(path), contents }))
    for (const { name, contents } of files) writeFileSync(join(directory, name), contents)
  }
}

function collected() {
  const parts: Buffer[] = []
  const stream = new Writable({
    write(part: Buffer, _encoding, done) {
      parts.push(part)
      done()
    },
  })
  return { stream, text: () => Buffer.concat(parts).toString() }
}

// Runs a packaged controller from its file without starting another process. Each run evaluates
// the file again with its own arguments, environment, streams, clock and exit code, so two
// commands share nothing but the disk. Simulated crashes need a real process.
export async function runInstaller(
  file: string,
  args: string[],
  { env, input = '', mounts }: { env: NodeJS.ProcessEnv; input?: string | undefined; mounts?: string },
) {
  const stdin = new PassThrough()
  stdin.end(input)
  const stdout = collected()
  const stderr = collected()
  const local = Object.create(process, {
    argv: { value: [process.execPath, file, ...args] },
    env: { value: Object.fromEntries(Object.entries(env).filter(([, value]) => value !== undefined)) },
    exitCode: { value: 0, writable: true },
    exit: {
      value: () => {
        throw new Error('A command that ends its process needs a real one')
      },
    },
    stdin: { value: stdin },
    stdout: { value: stdout.stream },
    stderr: { value: stderr.stream },
  }) as NodeJS.Process
  const console = new Console(stdout.stream, stderr.stream)
  class LocalDate extends Date {}
  const timers: NodeJS.Timeout[] = []
  const kept =
    <T extends unknown[]>(start: (...args: T) => NodeJS.Timeout) =>
    (...args: T) => {
      const timer = start(...args)
      timers.push(timer)
      return timer
    }
  const loaded = new Map<string, Module>()
  function load(path: string) {
    const known = loaded.get(path)
    if (known) return known.exports
    const source = readFileSync(path, 'utf8')
    const code = compiled.get(source) ?? compile(source)
    compiled.set(source, code)
    const module: Module = { exports: {} }
    loaded.set(path, module)
    const require = (id: string): unknown => {
      if (id === 'node:os' && env.UPDATE_LAB === 'yes')
        return {
          ...os,
          availableParallelism: () => 8,
          freemem: () => 8 * 1024 ** 3,
          loadavg: () => [0, 0, 0],
          cpus: () => [{ times: { user: 0, nice: 0, sys: 0, idle: Date.now(), irq: 0 } }],
        }
      if (id.startsWith('file:')) return load(fileURLToPath(id))
      if (mounts !== undefined && id === 'node:fs') {
        return {
          ...fs,
          existsSync: (file: string) => file === '/proc/self/mountinfo' || fs.existsSync(file),
          readFileSync: (...args: Parameters<typeof readFileSync>) =>
            args[0] === '/proc/self/mountinfo' ? mounts : readFileSync(...args),
        }
      }
      return builtin(id)
    }
    code(
      module,
      require,
      dirname(path),
      pathToFileURL(path).href,
      local,
      console,
      LocalDate,
      kept(setTimeout),
      kept(setInterval),
    )
    return module.exports
  }
  const { main, failed } = load(file) as typeof Installer
  await main().catch(failed)
  // A real program would not end while one of its timers still runs.
  const open = timers.filter((timer) => timer.hasRef())
  open.forEach(clearTimeout)
  if (open.length) throw new Error('The command leaves a timer running')
  return { status: Number(local.exitCode), stdout: stdout.text(), stderr: stderr.text() }
}
