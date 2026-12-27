import { attack, catalog } from './own-agent-attack-fixture.ts'

await attack('a watcher reads like its connection', (t, found) => catalog(t, 'watcher', found))
