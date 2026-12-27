import { attack, catalog } from './own-agent-attack-fixture.ts'

await attack('the makers read like their connections', (t, found) => catalog(t, 'makers', found))
