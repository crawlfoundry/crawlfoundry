// Where a program works, as switches. Every move must end where the switch stands, whatever
// the server stored before.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import {
  ChangeConnection,
  Connection,
  ConnectionScope,
  ConnectionTarget,
  presetRights,
} from '@crawlfoundry/contracts/agent/connections'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { translator } from '../../apps/web/src/messages.ts'
import {
  everywhere,
  flip,
  look,
  mayTurn,
  moveTo,
  nodeText,
  nowhere,
  reached,
  reachLine,
  reachOf,
  sameReach,
  selectionOf,
  switchHint,
  termsText,
  treeOf,
  type Node,
  type Reach,
} from '../../apps/web/src/program-reach.ts'

const t = translator('de')
const say = { t, locale: 'de' as const }
const site = (domain: string) => ({ id: WorkspaceId.parse(randomUUID()), domain, displayName: null })
const customer = (name: string | null, ...domains: string[]) => ({
  customerId: randomUUID(),
  name,
  sites: domains.map(site),
})
const lang = customer('Hausbau Lang', 'lang.example', 'fenster.example', 'alt.example')
const nord = customer('Nord GmbH', 'nord.example')
const own = customer(null, 'studio.example')
const target = ConnectionTarget.parse({
  organizationId: randomUUID(),
  name: 'Studio',
  // alt.example lies in the archive, so no program works there.
  customers: [{ ...lang, sites: lang.sites.slice(0, 2) }, nord, own],
})
const tree = treeOf([own, nord, lang], target)
const [a = '', b = '', old = ''] = lang.sites.map(({ id }): string => id)
const n = nord.sites[0]!.id
const s = own.sites[0]!.id
const at = (id: string) => ({ site: id }) as Node
const client = (c: { customerId: string }): Node => ({ client: c.customerId })
const stored = (rest: object = {}) =>
  Connection.parse({
    id: randomUUID(),
    number: 1,
    client: null,
    kind: 'api',
    label: 'Probe',
    preset: 'view',
    organizationId: target.organizationId,
    customerId: null,
    sites: [],
    rights: presetRights('view'),
    createdAt: 1,
    createdBy: null,
    expiresAt: null,
    lastUsed: null,
    ...rest,
  })
// What the server stores after a new selection.
const kept = (reach: Reach) =>
  stored({
    ...selectionOf(reach, tree),
    sites: reached(reach, tree).map(({ id, domain }) => ({ id, domain })),
  })
const turns = (start: Reach, ...steps: [Node, boolean][]) =>
  steps.reduce((reach, [node, on]) => flip(reach, node, on, tree), start)
const domains = (reach: Reach) => reached(reach, tree).map(({ domain }) => domain)

await test('clients stand first, a website without a client stands as itself', () => {
  assert.deepEqual(
    tree.map(({ name, alone, sites }) => [name, alone, sites.length]),
    [
      ['Hausbau Lang', false, 3],
      ['Nord GmbH', false, 1],
      ['studio.example', true, 1],
    ],
  )
  assert.deepEqual(domains(everywhere), [
    'lang.example',
    'fenster.example',
    'nord.example',
    'studio.example',
  ])
})

await test('a switch shows where its position comes from', () => {
  const some = turns(nowhere, [at(a), true])
  assert.deepEqual(look(some, client(lang), tree), { on: 'mixed', from: 'sites', count: 1, of: 2 })
  assert.equal(nodeText(some, client(lang), tree, say), 'Auf 1 von 2 Websites')
  assert.equal(nodeText(some, 'all', tree, say), 'Auf 1 von 4 Websites')
  assert.match(switchHint(look(some, client(lang), tree), client(lang), t) ?? '', /1 von 2 Websites/)
  assert.equal(look(everywhere, at(a), tree).from, 'all')
  assert.equal(nodeText(everywhere, at(a), tree, say), 'Gilt überall, also auch hier')
  const but = turns(everywhere, [client(nord), false])
  assert.equal(look(but, 'all', tree).on, true)
  assert.equal(nodeText(but, 'all', tree, say), 'Überall außer Nord GmbH')
  assert.equal(nodeText(but, at(n), tree, say), 'Für den ganzen Kunden ausgeschaltet')
  assert.equal(
    nodeText(turns(everywhere, [at(a), false]), at(a), tree, say),
    'Hier ausgeschaltet, sonst überall',
  )
  const whole = turns(nowhere, [client(lang), true])
  assert.equal(nodeText(whole, 'all', tree, say), 'Auf 2 von 4 Websites')
  assert.equal(
    nodeText(turns(whole, [at(a), false]), at(a), tree, say),
    'Hier ausgeschaltet, sonst beim ganzen Kunden',
  )
})

await test('a middle position switches everything on, a switch above clears what is below', () => {
  const mixed = turns(everywhere, [at(a), false])
  assert.equal(look(mixed, client(lang), tree).on, 'mixed')
  assert.ok(sameReach(turns(mixed, [client(lang), true]), everywhere))
  assert.ok(sameReach(turns(everywhere, [client(lang), false], ['all', true]), everywhere))
  // The last website that goes takes its client along, so later websites stay out too.
  const off = turns(everywhere, [at(n), false])
  assert.deepEqual(off.offClients, [nord.customerId])
  // One website of a client that is off comes back alone.
  const back = turns(everywhere, [client(lang), false], [at(a), true])
  assert.deepEqual(domains(back), ['lang.example', 'nord.example', 'studio.example'])
})

await test('an archived website is never switched on for itself', () => {
  assert.equal(mayTurn(nowhere, at(old), tree), false)
  assert.equal(mayTurn(everywhere, at(old), tree), true)
  assert.equal(mayTurn(nowhere, at(a), tree), true)
  const all = turns(nowhere, [at(a), true])
  assert.deepEqual(selectionOf({ ...all, sites: [...all.sites, old as never] }, tree).sites, [a])
})

await test('a stored reach reads back as the same switches', () => {
  for (const reach of [
    everywhere,
    turns(everywhere, [client(nord), false], [at(a), false]),
    turns(nowhere, [client(lang), true], [at(s), true]),
    turns(nowhere, [client(lang), true], [at(b), false]),
    turns(nowhere, [at(a), true], [at(n), true]),
  ]) {
    ConnectionScope.parse({ label: 'x', rights: presetRights('view'), ...selectionOf(reach, tree) })
    assert.ok(sameReach(reachOf(kept(reach), tree), reach), JSON.stringify(reach))
  }
})

await test('one switch sends the smallest command', () => {
  const move = (before: Reach, ...steps: [Node, boolean][]) => {
    const step = moveTo(kept(before), turns(before, ...steps), tree)
    if (step.kind === 'change') ChangeConnection.parse(step.change)
    return step
  }
  // An exception is added and taken back without writing the other rules again.
  assert.deepEqual(move(everywhere, [client(nord), false]), {
    kind: 'change',
    change: { removeCustomers: [nord.customerId] },
    replaces: false,
  })
  assert.deepEqual(move(turns(everywhere, [client(nord), false]), [client(nord), true]), {
    kind: 'change',
    change: { restoreCustomers: [nord.customerId] },
    replaces: false,
  })
  assert.deepEqual(move(everywhere, [at(a), false]), {
    kind: 'change',
    change: { removeSites: [a] },
    replaces: false,
  })
  assert.deepEqual(move(turns(everywhere, [at(a), false]), [at(a), true]), {
    kind: 'change',
    change: { restoreSites: [a] },
    replaces: false,
  })
  // A new website joins the selection only by writing it again.
  const more = move(turns(nowhere, [at(a), true]), [at(n), true])
  assert.deepEqual(more, {
    kind: 'change',
    change: { selection: 'selected', sites: [a, n] },
    replaces: true,
  })
  assert.deepEqual(move(turns(nowhere, [at(a), true]), ['all', true]), {
    kind: 'change',
    change: { selection: 'allIncludingFuture' },
    replaces: true,
  })
  // The last one ends the connection. Nobody ends one by accident with a switch.
  assert.deepEqual(move(turns(nowhere, [at(a), true]), [at(a), false]), { kind: 'end' })
})

await test('a connection of one client stays with that client', () => {
  const bound = stored({
    customerId: lang.customerId,
    sites: lang.sites.slice(0, 2).map(({ id, domain }) => ({ id, domain })),
  })
  const now = reachOf(bound, tree)
  assert.deepEqual(domains(now), ['lang.example', 'fenster.example'])
  assert.deepEqual(moveTo(bound, flip(now, at(b), false, tree), tree), {
    kind: 'change',
    change: { removeSites: [b] },
    replaces: false,
  })
  assert.deepEqual(moveTo(bound, everywhere, tree), { kind: 'again' })
  assert.deepEqual(moveTo(bound, flip(now, at(n), true, tree), tree), { kind: 'again' })
})

await test('the sentence names place, rights and money', () => {
  const terms = { program: 'Codex', writes: true, asks: true, amount: '20 €' }
  assert.equal(
    termsText(terms, everywhere, tree, say),
    'Codex darf überall lesen und schreiben und in 30 Tagen höchstens 20 € ausgeben.',
  )
  assert.equal(
    termsText({ ...terms, writes: false, amount: undefined }, turns(nowhere, [at(a), true]), tree, say),
    'Codex darf bei lang.example lesen und nichts ändern.',
  )
  assert.equal(reachLine(turns(nowhere, [client(lang), true]), tree, say), 'Hausbau Lang, Ganzer Kunde')
})
