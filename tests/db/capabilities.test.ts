import { test } from 'node:test'
import { everyCapability } from './capability-run.ts'

await test('every capability as REST endpoint', everyCapability('api'))
