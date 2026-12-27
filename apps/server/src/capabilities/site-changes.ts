import { instant } from '@crawlfoundry/contracts/agent/common'
import {
  ChangedCustomer,
  ChangedSite,
  CustomerChangeInput,
  CustomerList,
  CustomerListInput,
  NamedSiteChangeInput,
  NewSite,
  NewSiteInput,
  SiteCard,
  SiteCardInput,
  SiteChangeInput,
} from '@crawlfoundry/contracts/agent/sites'
import {
  addresses,
  addSite,
  agentContext,
  changeSite,
  Fault,
  renameOwnCustomer,
  siteCard,
} from '@crawlfoundry/core'
import { wrong } from './execute.ts'
import { capability, tool } from './registry.ts'
import { websiteOf } from './websites.ts'

// One website, its client and what a connection may change about them.

export const card = capability({
  id: 'sites.card',
  right: 'read',
  title: { de: 'Website lesen', en: 'Read a website' },
  text: {
    de: 'Name, Kunde, Markt, eingeschaltete Bereiche und verbundene Konten einer Website.',
    en: 'Name, client, market, areas that are switched on and connected accounts of a website.',
  },
  input: SiteCardInput,
  output: SiteCard,
  untrusted: ['name', 'customer.name'],
  rest: { method: 'GET', path: '' },
  example: {},
  async run({ db, actor, connection, site }) {
    const { organization, customer, sites } = await agentContext.connectionWebsites(db, actor)
    const website = sites.find(({ id }) => id === site.id)
    if (!website) throw new Fault('not_found')
    const { addressTiming, ...more } = await siteCard(db, actor, site.id)
    const { id, domain, name, market, language } = website
    return {
      data: {
        ...{ id, domain, name, market, language },
        customer,
        organization,
        ...more,
        addressTiming: addressTiming && {
          lastChangeAt: instant(addressTiming.lastChangeAt),
          nextChangeAt: instant(addressTiming.nextChangeAt),
          correctionUntil:
            addressTiming.correctionUntil === null ? null : instant(addressTiming.correctionUntil),
        },
        rights: connection.rights,
      },
      source: 'entered',
      link: addresses.sitePaths.dashboard,
    }
  },
})
export const customers = capability({
  id: 'sites.customers',
  right: 'read',
  reach: 'organization',
  title: { de: 'Kunden auflisten', en: 'List clients' },
  text: {
    de: 'Der Kunde dieser Verbindung mit seinen Websites. Andere Kunden bleiben unsichtbar.',
    en: 'The client of this connection with its websites. Other clients stay invisible.',
  },
  input: CustomerListInput,
  output: CustomerList,
  untrusted: ['items.name', 'items.websites.name'],
  rest: { method: 'GET', path: '/customers' },
  example: {},
  async run({ db, actor }) {
    const { customer, sites } = await agentContext.connectionWebsites(db, actor)
    const websites = sites.map(({ id, domain, name }) => ({ id, domain, name }))
    return { data: { items: [{ ...customer, websites }] }, source: 'entered', link: '' }
  },
})

const create = capability({
  id: 'sites.create',
  right: 'write',
  reach: 'organization',
  title: { de: 'Website anlegen', en: 'Add a website' },
  text: {
    de: 'Legt eine Website für den Kunden dieser Verbindung an. Kostet nichts und startet nichts. Der Inhaber der Verbindung schaltet sie danach in der App für dich frei.',
    en: 'Adds a website for the client of this connection. Costs nothing and starts nothing. The owner of this connection then opens it to you in the app.',
  },
  input: NewSiteInput,
  output: NewSite,
  rest: { method: 'POST', path: '/sites' },
  idempotent: true,
  additive: true,
  example: { domain: 'neue-website.example' },
  async run({ db, actor, connection }, { domain }) {
    const data = await addSite(db, actor, connection.organizationId, domain)
    return { data, source: 'entered', link: data.connected ? '' : '/settings/agents' }
  },
})
const change = {
  title: { de: 'Website ändern', en: 'Change a website' },
  text: {
    de: 'Ändert den Namen einer Website oder die ausgeblendeten Karten ihrer Übersicht.',
    en: 'Changes the name of a website or the hidden cards of its overview.',
  },
  output: ChangedSite,
  untrusted: ['name'],
}
export const update = capability({
  id: 'sites.update',
  right: 'write',
  ...change,
  input: SiteChangeInput,
  rest: { method: 'PATCH', path: '' },
  idempotent: true,
  example: { name: 'Gartenladen' },
  async run({ db, actor, site }, input) {
    if (!Object.keys(input).length) throw wrong('name', 'required')
    const data = await changeSite(db, actor, site.id, input)
    return { data, source: 'entered', link: addresses.sitePaths.dashboard }
  },
})
// The same by domain, so that one tool serves websites and clients.
const updateNamed = capability({
  id: 'sites.update_named',
  right: 'write',
  reach: 'organization',
  ...change,
  input: NamedSiteChangeInput,
  rest: { method: 'PATCH', path: '/sites/{website}' },
  idempotent: true,
  example: { website: 'garten.example', name: 'Gartenladen' },
  async run({ db, actor, connection }, { website, ...input }) {
    const site = websiteOf({ connection }, website)
    if (!Object.keys(input).length) throw wrong('name', 'required')
    return { data: await changeSite(db, actor, site.id, input), source: 'entered', link: '' }
  },
})
const updateCustomer = capability({
  id: 'sites.update_customer',
  right: 'write',
  reach: 'organization',
  title: { de: 'Kunden umbenennen', en: 'Rename a client' },
  text: {
    de: 'Benennt den Kunden dieser Verbindung um.',
    en: 'Renames the client of this connection.',
  },
  input: CustomerChangeInput,
  output: ChangedCustomer,
  untrusted: ['name'],
  rest: { method: 'PATCH', path: '/customers/{customerId}' },
  idempotent: true,
  example: { customerId: 'own', client: 'Garten Nord' },
  async run({ db, actor, connection }, { customerId, client }) {
    const data = await renameOwnCustomer(db, actor, connection.organizationId, {
      id: customerId === 'own' ? null : customerId,
      name: client,
    })
    return { data, source: 'entered', link: '' }
  },
})
export const sitesSave = tool(
  {
    name: 'sites_save',
    title: { de: 'Websites und Kunden pflegen', en: 'Maintain websites and clients' },
    text: {
      de: 'Legt eine Website an oder benennt Website und Kunde um. Kostenlos. Neue Kunden, Zuordnen, Archivieren und Löschen macht ein Mensch in der App.',
      en: 'Adds a website, or renames a website or the client. Free of charge. A new website has connected false until the owner of this connection opens it to you. New clients, moving a website to another client, archiving and deleting are up to a person in the app.',
    },
  },
  { action: { create, update: updateNamed, update_client: updateCustomer } },
)
