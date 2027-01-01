import { createHash } from 'node:crypto'
import { spawn, type ChildProcess } from 'node:child_process'
import { constants, existsSync } from 'node:fs'
import { access, mkdir, mkdtemp, open, realpath, rmdir, unlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path'
import { z } from 'zod'
import type { StarterTask } from '@crawlfoundry/contracts/computer'
import { adapters, toolName } from '../computer/programs.ts'
import { Denied } from '../computer/remote.ts'

const windows = process.platform === 'win32'
export type Program = { file: string; args: string[] }

async function native(file: string) {
  const versions = join(homedir(), '.local', 'share', 'claude', 'versions')
  const bin = join(homedir(), '.local', 'bin', windows ? 'claude.exe' : 'claude')
  if (
    file !== bin &&
    dirname(file) !== versions &&
    !/^\/(opt\/homebrew|usr\/local)\/Caskroom\/claude-code\/[\d.]+\/claude$/.test(file)
  )
    return false
  const handle = await open(file, 'r')
  try {
    const header = Buffer.alloc(4)
    await handle.read(header, 0, 4, 0)
    if (windows) return header.readUInt16BE() === 0x4d5a
    if (process.platform === 'linux') return header.readUInt32BE() === 0x7f454c46
    return [0xcffaedfe, 0xcafebabe, 0xcafebabf].includes(header.readUInt32BE())
  } finally {
    await handle.close()
  }
}

export async function installed(): Promise<Program> {
  const dirs = windows
    ? [
        join(homedir(), '.local', 'bin'),
        dirname(process.execPath),
        ...(process.env.APPDATA ? [join(process.env.APPDATA, 'npm')] : []),
      ]
    : [
        join(homedir(), '.local', 'bin'),
        dirname(process.execPath),
        '/usr/local/bin',
        '/usr/bin',
        '/opt/homebrew/bin',
      ]
  for (const dir of dirs) {
    if (!isAbsolute(dir) || resolve(dir) === resolve('.')) continue
    if (/[\\/]node_modules[\\/]\.bin[\\/]?$/i.test(dir)) continue
    // Never run a shell wrapper from PATH, even for the version check.
    const file = await realpath(join(dir, windows ? 'claude.exe' : 'claude')).catch(() => undefined)
    if (
      file &&
      (await native(file)) &&
      (await access(file, constants.X_OK).then(
        () => true,
        () => false,
      ))
    )
      return { file, args: [] }
    const cli = windows
      ? await realpath(join(dir, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js')).catch(
          () => undefined,
        )
      : file
    if (cli?.endsWith(join('node_modules', '@anthropic-ai', 'claude-code', 'cli.js')))
      return { file: process.execPath, args: [cli] }
  }
  throw new Denied(404)
}

function environment(tokens: number) {
  const env: NodeJS.ProcessEnv = {
    DISABLE_AUTOUPDATER: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(tokens),
  }
  for (const name of [
    'HOME',
    'USERPROFILE',
    'SystemRoot',
    'LOCALAPPDATA',
    'APPDATA',
    'TMP',
    'TEMP',
    'TMPDIR',
    'LANG',
  ]) {
    if (process.env[name]) env[name] = process.env[name]
  }
  env.PATH = (process.env.PATH ?? '')
    .split(delimiter)
    .filter(
      (dir) =>
        isAbsolute(dir) &&
        resolve(dir) !== resolve('.') &&
        !/[\\/]node_modules[\\/]\.bin[\\/]?$/i.test(dir),
    )
    .join(delimiter)
  return env
}

export async function isolated<T>(work: (dir: string) => Promise<T>) {
  const base = await realpath(tmpdir())
  const home = await realpath(homedir())
  for (let dir = base; ; dir = dirname(dir)) {
    const markers = ['.git', 'CLAUDE.md', '.mcp.json', 'package.json']
    // On Windows TEMP is commonly inside the home containing Claude's own profile.
    if (dir !== home) markers.push('.claude')
    if (markers.some((file) => existsSync(join(dir, file)))) throw new Denied(403)
    if (dir === dirname(dir)) break
  }
  const dir = await mkdtemp(join(base, 'cf-'))
  try {
    await mkdir(join(dir, 'work'), { mode: 0o700 })
    return await work(dir)
  } finally {
    for (const file of ['system', 'servers.json']) await unlink(join(dir, file)).catch(() => undefined)
    await rmdir(join(dir, 'work')).catch(() => undefined)
    await rmdir(dir).catch(() => undefined)
  }
}

function terminate(child: ChildProcess) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  if (windows) {
    const kill = spawn(
      join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'),
      ['/PID', String(child.pid), '/T', '/F'],
      { windowsHide: true, stdio: 'ignore' },
    )
    kill.once('error', () => child.kill())
    kill.once('exit', (code) => {
      if (code !== 0) child.kill()
    })
  } else {
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {
      child.kill('SIGKILL')
    }
  }
}

export async function execute(
  program: Program,
  dir: string,
  args: string[],
  input: string,
  signal: AbortSignal,
  onLine: (line: string) => void,
  tokens = 2048,
) {
  signal.throwIfAborted()
  const child = spawn(program.file, [...program.args, ...args], {
    cwd: join(dir, 'work'),
    env: environment(tokens),
    windowsHide: true,
    detached: !windows,
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  const finished = new Promise<number | null>((done) => {
    child.once('error', () => done(null))
    child.once('close', done)
  })
  const halt = () => terminate(child)
  signal.addEventListener('abort', halt, { once: true })
  child.stdin.on('error', () => undefined)
  child.stdin.end(input)
  let buffer = ''
  let size = 0
  try {
    child.stdout.setEncoding('utf8')
    for await (const chunk of child.stdout as AsyncIterable<string>) {
      size += chunk.length
      if (size > 4_000_000) throw new Denied(413)
      const lines = (buffer + chunk).split('\n')
      buffer = lines.pop()!
      for (const line of lines) if (line.trim()) onLine(line)
    }
    if (buffer.trim()) onLine(buffer)
    const code = await finished
    signal.throwIfAborted()
    return code
  } finally {
    signal.removeEventListener('abort', halt)
    halt()
    await finished
  }
}

const restricted = ['--restricted', '--setting-sources', '', '--settings', '{"disableAllHooks":true}']
export async function checkProgram(
  program: Program,
  dir: string,
  stop: AbortSignal,
  account?: string | ((hash: string) => void),
) {
  const signal = AbortSignal.any([stop, AbortSignal.timeout(12_000)])
  let version = ''
  const code = await execute(program, dir, ['--version'], '', signal, (line) => {
    version += line
  })
  const match = /^2\.(\d+)\.(\d+) \(Claude Code\)$/.exec(version)
  if (code !== 0 || !match || Number(match[1]) < 1 || (match[1] === '1' && Number(match[2]) < 354))
    return 'outdated'
  let status = ''
  const signed = await execute(program, dir, [...restricted, 'auth', 'status'], '', signal, (line) => {
    status += line
  })
  if (signed !== 0 || adapters.claude.method(status) !== 'subscription') return 'signed_out'
  const result = z
    .object({
      loggedIn: z.literal(true),
      email: z.string().min(1).optional(),
      accountId: z.string().min(1).optional(),
      orgId: z.string().nullish(),
    })
    .safeParse(JSON.parse(status))
  if (account) {
    const identity = result.data?.accountId ?? result.data?.email
    if (!identity) return 'signed_out'
    const hash = createHash('sha256')
      .update(JSON.stringify([identity, result.data?.orgId]))
      .digest('hex')
    if (typeof account === 'function') account(hash)
    else if (account !== hash) return 'signed_out'
  }
  const until = adapters.claude.until(status)
  return result.success && (!until || until > Date.now()) ? null : 'signed_out'
}

export async function argumentsFor(task: StarterTask, dir: string, servers: object) {
  const config = join(dir, 'servers.json')
  const prompt = join(dir, 'system')
  const options = { mode: 0o600, flag: 'wx' }
  await writeFile(config, JSON.stringify({ mcpServers: servers }), options)
  await writeFile(prompt, task.system, options)
  const { request } = task
  return [
    '-p',
    ...restricted,
    '--tools',
    '',
    '--strict-mcp-config',
    '--mcp-config',
    config,
    '--permission-mode',
    'dontAsk',
    '--disable-slash-commands',
    '--no-session-persistence',
    '--output-format',
    'stream-json',
    '--verbose',
    '--system-prompt-file',
    prompt,
    ...(request.kind === 'chat'
      ? [
          '--include-partial-messages',
          '--max-turns',
          '8',
          '--allowedTools',
          request.tools.map((t) => toolName(t.name)).join(','),
        ]
      : ['--max-turns', '2', '--json-schema', JSON.stringify(request.schema)]),
  ]
}
