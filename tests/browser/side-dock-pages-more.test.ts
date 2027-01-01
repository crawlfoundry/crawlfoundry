import { test } from 'node:test'
import { besideTheBar } from './side-dock-walk.ts'

await test('beside the bar every other page has the layout of its own width', () => besideTheBar(1))
