import { attack, everything, isolation } from './own-agent-attack-fixture.ts'

await attack('a strategist learns no more about its website than its connection', (t, found) =>
  isolation(t, 'strategist', { modes: everything, half: 'own' }, found),
)
