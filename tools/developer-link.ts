import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { z } from 'zod'
import { connectionKey } from '@crawlfoundry/core'
import { sealLinkedUmami } from '@crawlfoundry/core/providers'

// Provision a pre-existing, workspace-bound connection. No token in argv,
// logs, build output or browser state. Never overwrite another binding.
async function link() {
  const base =
    process.platform === 'win32' && process.env.LOCALAPPDATA
      ? process.env.LOCALAPPDATA
      : join(homedir(), '.local', 'share')
  const home = join(base, 'CrawlFoundry', 'developer')
  const { signing, epoch } = z
    .object({ signing: z.string().min(32), epoch: z.uuid() })
    .parse(JSON.parse(await readFile(join(home, 'postgres', 'cluster.json'), 'utf8')))
  let input = ''
  process.stdin.setEncoding('utf8')
  for await (const part of process.stdin) {
    input += String(part)
    if (input.length > 16384) throw new Error()
  }
  const encrypted = sealLinkedUmami(connectionKey(signing, epoch), JSON.parse(input))
  await writeFile(join(home, 'umami.enc'), encrypted, { mode: 0o600, flag: 'wx' })
}
link().catch(() => {
  console.error('Could not provision Umami. Check the installation, existing binding and input.')
  process.exitCode = 1
})
