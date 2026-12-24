import { join } from 'node:path'
import { externalAgentPackage } from './external-agent-package.ts'

externalAgentPackage(join(import.meta.dirname, '../apps/external-agent/dist'), 'write')
