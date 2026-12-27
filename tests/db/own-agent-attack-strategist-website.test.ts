import { attack, catalog } from './own-agent-attack-fixture.ts'

await attack('a strategist reads its website like its connection', (t, found) =>
  catalog(t, 'strategist-website', found),
)
