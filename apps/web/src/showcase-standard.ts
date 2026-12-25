import type { Showcase } from '@crawlfoundry/contracts/showcase'
import cloudLight from './showcase/cloud-light.svg'
import cloudDark from './showcase/cloud-dark.svg'
import ownLight from './showcase/own-light.svg'
import ownDark from './showcase/own-dark.svg'

const cloud = { light: cloudLight, dark: cloudDark }
const own = { light: ownLight, dark: ownDark }
const site = 'https://crawlfoundry.com'

// Shipped with every release. Shown whenever nothing else is there.
export const standardShowcase: Record<Showcase['audience'], Record<Showcase['locale'], Showcase>> = {
  cloud: {
    de: {
      id: 'standard-cloud-de',
      locale: 'de',
      audience: 'cloud',
      title: 'Wissen, was als Nächstes zählt',
      text: 'Crawl Foundry prüft deine Website, verfolgt deine Rankings und legt dir die wichtigsten Aufgaben zuerst vor.',
      picture: cloud,
      link: { label: 'Mehr über Crawl Foundry', href: site + '/de' },
    },
    en: {
      id: 'standard-cloud-en',
      locale: 'en',
      audience: 'cloud',
      title: 'Know what matters next',
      text: 'Crawl Foundry checks your website, follows your rankings and puts the most important tasks first.',
      picture: cloud,
      link: { label: 'More about Crawl Foundry', href: site },
    },
  },
  selfhost: {
    de: {
      id: 'standard-selfhost-de',
      locale: 'de',
      audience: 'selfhost',
      title: 'Alles auf deinem Server',
      text: 'Prüfungen, Besucher und Berichte bleiben bei dir. Marktdaten ergänzt du später, wenn du sie brauchst.',
      picture: own,
      link: null,
    },
    en: {
      id: 'standard-selfhost-en',
      locale: 'en',
      audience: 'selfhost',
      title: 'Everything on your own server',
      text: 'Audits, visitors and reports stay with you. Add market data later, whenever you need it.',
      picture: own,
      link: null,
    },
  },
}
