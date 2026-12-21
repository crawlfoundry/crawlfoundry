import { z } from 'zod'
import { hashPassword } from 'better-auth/crypto'
import { configuration } from '@crawlfoundry/database/runtime'
import { migrate } from '@crawlfoundry/database/migrate'
import { bindConnect, issueCode, maintain, Maintenance } from '@crawlfoundry/database/operator'
import { policy } from '@crawlfoundry/core'
import { operatorCents, runCents } from '@crawlfoundry/core/agent-loop'
import { Setup } from '@crawlfoundry/contracts/session'

async function run() {
  const { url, epoch, serviceMode } = await configuration('migrate')
  process.stdin.setEncoding('utf8')
  let data = ''
  for await (const chunk of process.stdin) {
    if (typeof chunk !== 'string' || data.length + chunk.length > 4096)
      throw new Error('Expected a local command')
    data += chunk
  }
  const input = z.record(z.string(), z.unknown()).parse(JSON.parse(data))
  switch (input.action) {
    case 'bind-connect':
      if (serviceMode !== 'selfhost' || input.confirmed !== true)
        throw new Error('Review the permanent Connect side')
      await bindConnect(url, epoch, z.enum(['connect-local', 'connect-cloud']).parse(input.mode))
      return { ok: true }
    case 'reconcile-agent':
      return maintain(url, epoch, Maintenance.parse(input), { operatorCents, runCents })
    case 'migrate':
    case 'restore':
      await migrate(url, epoch, policy, { restore: input.action === 'restore', serviceMode })
      return { ok: true }
    case 'restart':
      return maintain(url, epoch, { action: 'restart', policy })
    case 'code':
      return { code: await issueCode(url, epoch) }
    case 'reset':
    case 'reader':
    case 'recover-organization':
    case 'resume': {
      const { password, ...args } = input
      if (input.action === 'recover-organization' && password === undefined) {
        if ('hash' in args) throw new Error('Expected local password input')
        return maintain(url, epoch, Maintenance.parse(args))
      }
      return maintain(
        url,
        epoch,
        Maintenance.parse({ ...args, hash: await hashPassword(Setup.shape.password.parse(password)) }),
      )
    }
    default:
      return maintain(url, epoch, Maintenance.parse(input))
  }
}

run()
  .then((result) => process.stdout.write(JSON.stringify(result) + '\n'))
  .catch(() => {
    // The command line answers its operator in a sentence. No cause is printed,
    // because a database message may quote input or credentials.
    process.stderr.write(
      'Local operation refused. Check the command, account, database version and recovery state.\n',
    )
    process.exitCode = 1
  })
