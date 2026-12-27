import { attack, catalog, isolation } from './own-agent-attack-fixture.ts'

await attack('a reviewer reads like its connection and nothing of others', async (t, found) => {
  await found.within('catalog', () => catalog(t, 'reviewer', found))
  await found.within('isolation', () => isolation(t, 'reviewer', { modes: [1] }, found))
})
