import { attack, catalog } from './own-agent-attack-fixture.ts'

await attack('a strategist reads the market like its connection', (t, found) =>
  catalog(t, 'strategist-market', found),
)
