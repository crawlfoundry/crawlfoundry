import { agent } from './agent.ts'
import { bridge } from './bridge.ts'
import { start } from './start.ts'

const [command, ...args] = process.argv.slice(2)
process.umask(0o077)
// Each service is process 1 of its container and has to react to a stop.
for (const signal of ['SIGTERM', 'SIGINT'] as const)
  if (command !== 'start') process.once(signal, () => process.exit(0))
if (command === 'bridge') await bridge()
else if (command === 'agent') await agent()
else process.exit(command === 'start' ? await start(args) : 2)
