import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { rm, writeFile } from 'node:fs/promises'
import { release as kernel } from 'node:os'
import { createInterface } from 'node:readline/promises'
import { setTimeout as wait } from 'node:timers/promises'
import { ask, environment, keyFile, Refusal, signedIn, signFile, view, type Linked } from './agent.ts'
import { adapters } from './programs.ts'
import { problems, texts, type Texts } from './start-texts.ts'

const say = (text: string) => process.stdout.write(text + '\n')
const fail = (problem: string) => {
  say(problem)
  return 1
}
const platform = () =>
  /microsoft|wsl/i.test(kernel()) ? 'windows' : /linuxkit/i.test(kernel()) ? 'macos' : 'linux'

async function reached() {
  for (let i = 0; i < 40; i++) {
    const state = await view().catch(() => null)
    if (state) return state
    await wait(500)
  }
  return null
}

// Reads a line without echo. The input is ours only for this one key.
async function hidden(label: string) {
  process.stdout.write(label)
  const { stdin } = process
  if (!stdin.isTTY) {
    const input = createInterface({ input: stdin })
    const answer = await input.question('')
    input.close()
    return answer.trim()
  }
  stdin.setRawMode(true)
  let value = ''
  try {
    for await (const chunk of stdin) {
      for (const char of String(chunk)) {
        if (char === '\r' || char === '\n') return value.trim()
        if (char === '\u0003') process.exit(130)
        value = char === '\u007f' ? value.slice(0, -1) : value + char
      }
    }
    return value.trim()
  } finally {
    stdin.setRawMode(false)
    stdin.pause()
    say('')
  }
}

const refusals: Record<number, keyof typeof problems> = {
  400: 'address',
  409: 'other',
  426: 'package',
  502: 'server',
  503: 'server',
}
export async function start(args: string[]) {
  say('\nCrawl Foundry · Dein Computer / Your computer\n')
  const [origin, code] = args
  let state = await reached()
  if (!state) return fail(problems.offline)
  if (origin && code) {
    try {
      await ask('/setup', { origin, code, platform: platform() })
    } catch (error) {
      const status = error instanceof Refusal ? error.status : 502
      return fail(problems[refusals[status] ?? 'code'])
    }
    state = await view()
  } else if (args.length) return fail(problems.usage)
  if (!state.paired) return fail(problems.usage)
  const text = texts[state.language]
  say(text.linked(state.team))
  if (state.install.state !== 'ready') say(text.loading(state.label, state.maker))
  if (state.install.state === 'failed') await ask('/setup/retry', {})
  for (await wait(300); ; await wait(500)) {
    state = await view()
    if (!state.paired) return fail(problems.usage)
    if (state.install.state === 'ready') break
    if (state.install.state === 'failed')
      return fail(problems[state.install.reason as 'download'] ?? problems.download)
  }
  say(text.ready(state.label, state.version))
  if (code) {
    // Connecting again keeps a sign-in that works. Without a code the person
    // asked to sign in again.
    const known = await signedIn(state.program, state.path)
    if (known.state === 'in' && (state.subscription || known.method === 'key')) {
      say(text.already(state.label) + '\n\n' + text.done)
      return 0
    }
  }
  return login(state, text)
}

type Choice = 'key' | 'subscription' | 'other'
async function choose(state: Linked, text: Texts): Promise<Choice> {
  say(text.choose(state.maker) + '\n')
  const { signIn } = adapters[state.program]
  if (!signIn) return 'key'
  if (!state.subscription) {
    say(text.disabled + '\n')
    return 'key'
  }
  text.options.forEach((option, i) => say(`     ${i + 1}  ${option}`))
  const prompt = createInterface({ input: process.stdin, output: process.stdout })
  try {
    for (;;) {
      const answer = (await prompt.question('\n' + text.pick)).trim()
      if (answer === '1') return 'key'
      if (answer === '2') return 'subscription'
      if (answer === '3') return 'other'
    }
  } finally {
    prompt.close()
  }
}

// The program talks to the person itself. We neither read nor copy it.
async function hand(state: Linked, args: string[], key?: string) {
  const child = spawn(state.path, args, {
    env: await environment(state.program),
    cwd: '/work',
    stdio: [key === undefined ? 'inherit' : 'pipe', 'inherit', 'inherit'],
  })
  child.stdin?.end(key)
  // Ctrl+C belongs to the program while it runs.
  const ignore = () => undefined
  process.on('SIGINT', ignore)
  try {
    const closed: unknown[] = await once(child, 'close')
    return closed[0] === 0
  } finally {
    process.off('SIGINT', ignore)
  }
}

async function login(state: Linked, text: Texts) {
  const { program, path } = state
  const { key: kind, signIn } = adapters[program]
  const choice = await choose(state, text)
  say(text.note(state.maker) + '\n')
  const key = choice === 'key' ? await hidden(text.key) : ''
  if (choice === 'key' && !key) return fail('\n' + text.failed)
  await rm(keyFile(program), { force: true })
  if (choice !== 'key') {
    if (!signIn || !(await hand(state, signIn[choice]))) return fail('\n' + text.failed)
  } else if ('login' in kind) {
    if (!(await hand(state, kind.login, key))) return fail('\n' + text.failed)
  } else {
    // Creates the private folder of the program first.
    await environment(program)
    await writeFile(keyFile(program), key, { mode: 0o600 })
  }
  const known = await signedIn(program, path)
  if (known.state !== 'in' || (choice === 'subscription' && known.method === 'key'))
    return fail('\n' + text.failed)
  await writeFile(signFile(program), '')
  say('\n' + text.done)
  return 0
}
