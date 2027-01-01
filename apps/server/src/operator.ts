import { z } from 'zod'
import { hashPassword } from 'better-auth/crypto'
import { configuration } from '@crawlfoundry/database/runtime'
import { migrate } from '@crawlfoundry/database/migrate'
import {
  bindConnect,
  issueCode,
  maintain,
  Maintenance,
  releaseConnect,
} from '@crawlfoundry/database/operator'
import { policy } from '@crawlfoundry/core'
import { operatorCents, runCents } from '@crawlfoundry/core/agent-loop'
import { Setup } from '@crawlfoundry/contracts/session'
import { OperatorRefusal, operatorRefusal } from '@crawlfoundry/contracts/operator-refusal'
import { readOperatorInput } from './operator-input.ts'

async function run() {
  const { url, epoch, serviceMode } = await configuration('migrate')
  process.stdin.setEncoding('utf8')
  const input = await readOperatorInput(process.stdin)
  switch (input.action) {
    case 'bind-connect':
      if (serviceMode !== 'selfhost' || input.confirmed !== true)
        throw new Error('Review the permanent Connect side')
      await bindConnect(url, epoch, z.enum(['connect-local', 'connect-cloud']).parse(input.mode))
      return { ok: true }
    case 'release-connect':
      if (serviceMode !== 'connect-local' || input.confirmed !== true)
        throw new Error('Review the former Connect profile')
      await releaseConnect(url, epoch)
      return { ok: true }
    case 'reconcile-agent':
      return maintain(url, epoch, Maintenance.parse(input), { operatorCents, runCents })
    case 'finish-upgrade':
      await migrate(url, epoch, policy, { online: 'finish', serviceMode })
      return { ok: true }
    case 'migrate':
    case 'restore':
      await migrate(url, epoch, policy, {
        restore: input.action === 'restore',
        ...(input.defer === true && { online: 'defer' as const }),
        serviceMode,
      })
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
  .catch((error: unknown) => {
    process.exitCode = 1
    process.stderr.write(operatorRefusal[error instanceof OperatorRefusal ? error.reason : 'unknown'])
  })
