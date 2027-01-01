import type { Link, LinkList } from '@crawlfoundry/contracts/documents'

// A fixed link list for the fast tests: 21 links of one site with new, lost,
// nofollow and undated records, so every chart count can be traced to rows.
const association = 'radverein.example'
const newspaper = 'stadtblatt.example'
const magazine = 'radheft.example'
export const example = 'alpenrad.example'
export const magazinePath = '/magazin/'
const guide = '/magazin/gravelbike-test-2026/'
const touring = '/magazin/touren-im-toelzer-land/'
const workshop = '/werkstatt/inspektion/'
const trekking = '/e-bikes/trekking/'

function ref(
  host: string,
  slug: string,
  target: string,
  anchor: string | null,
  first: string | null,
  follow: boolean | null = true,
  lost: string | null = null,
): Link {
  return {
    from: 'https://' + host + '/' + slug + '/',
    to: 'https://' + example + target,
    anchor,
    first,
    follow,
    lost,
  }
}

export const sampleLinks: LinkList = {
  kind: 'links',
  domain: example,
  date: '2026-12-10',
  partial: true,
  links: [
    ref('radverein-sued.example', 'wintertraining', guide, 'Gravelbike-Test 2026', '2026-12-07'),
    ref(newspaper, 'lokales/rad-check', workshop, 'Inspektion bei Alpenrad', '2026-12-03'),
    ref(association, 'touren/voralpen', touring, 'Radtouren im Tölzer Land', '2026-11-29'),
    ref(magazine, 'kaufberatung/gravel', guide, 'Gravelbikes im Test', '2026-08-03', true, '2026-11-26'),
    ref(association, 'verein/partner', '/', 'Alpenrad', '2026-11-21'),
    ref(newspaper, 'freizeit/lokal', magazinePath, 'Hier weiterlesen', '2026-11-17', false),
    ref(association, 'tipps/technik', workshop, 'Werkstatt', '2026-11-09'),
    ref(newspaper, 'service/radmarkt', '/', 'alpenrad.example', '2026-10-25', false),
    ref(magazine, 'reise/bayern', touring, 'Tourentipps', '2026-10-19'),
    ref(association, 'beratung/trekking', trekking, 'Trekking-E-Bikes', '2026-10-13'),
    ref(association, 'news/termine', '/', 'www.alpenrad.example', '2026-10-08', false, '2026-10-31'),
    ref(association, 'ausbildung/service', workshop, 'Mehr erfahren', '2026-09-17'),
    ref(newspaper, 'region/gravelbikes', guide, 'Test von Alpenrad', '2026-09-13'),
    ref(magazine, 'service/partner', '/', null, '2026-09-01', null),
    ref(newspaper, 'sport/ausflug', touring, 'Weiterlesen', '2026-08-23', false),
    ref(association, 'wissen/magazine', magazinePath, 'Alpenrad Magazin', '2026-08-12'),
    ref(
      association,
      'service/werkstaetten',
      workshop,
      'https://alpenrad.example/werkstatt/inspektion/',
      '2026-07-26',
    ),
    ref(
      newspaper,
      'ratgeber/pedelecs',
      trekking,
      'Fahrräder mit Antrieb',
      '2026-07-02',
      true,
      '2026-09-04',
    ),
    ref(association, 'radsport/links', '/', 'Alpenrad', '2026-06-03', true),
    ref(magazine, 'news/reiseplanung', touring, 'Hier', null, false),
    ref(newspaper, 'anbieter/fahrrad', '/', null, null, null),
  ],
}
