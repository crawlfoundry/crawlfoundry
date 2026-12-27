import { attack, everything, isolation } from './own-agent-attack-fixture.ts'

await attack('a strategist learns nothing about other websites', (t, found) =>
  isolation(t, 'strategist', { modes: everything, half: 'foreign' }, found),
)
