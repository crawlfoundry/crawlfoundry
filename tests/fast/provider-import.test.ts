// The provider import command never prints a value, also when it fails.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const secret = 'sk-proj-cli-never-printed-7Qx9'
async function run(args: string[], input: string, env: NodeJS.ProcessEnv = {}) {
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL('../../tools/provider-import.ts', import.meta.url)), ...args],
    {
      env: { ...process.env, CF_SECRET_DIR: 'missing-secret-directory', ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  )
  let output = ''
  child.stdout.on('data', (part: Buffer) => (output += part.toString()))
  child.stderr.on('data', (part: Buffer) => (output += part.toString()))
  child.stdin.end(input)
  const [code] = (await once(child, 'exit')) as [number | null]
  return { code, output }
}

await test('a refused import names the missing option and nothing else', async () => {
  const cases = [
    { args: ['--daily-eur', '10'], text: 'OPENAI_API_KEY=' + secret },
    { args: ['--daily-eur', '10', '--monthly-eur', '50', '--unknown', secret], text: '' },
    {
      args: ['--daily-eur', '10', '--monthly-eur', '50', '--production'],
      text: 'OPENAI_API_KEY=' + secret,
    },
    {
      args: ['--daily-eur', '10', '--monthly-eur', '50', '--env', '--production'],
      text: '',
      env: { OPENROUTER_API_KEY: secret, DATAFORSEO_LOGIN: 'a', DATAFORSEO_PASSWORD: secret },
    },
  ]
  for (const item of cases) {
    const { code, output } = await run(item.args, item.text, item.env)
    assert.equal(code, 1)
    assert.ok(output.trim().length > 0)
    assert.equal(output.includes(secret), false, output)
    assert.equal(output.includes(secret.slice(-4)), false, output)
    assert.doesNotMatch(output, /\bat\s+\S+\.ts:\d+/u)
  }
})
