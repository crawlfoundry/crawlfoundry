// Invented supplier results with the shape and the oddities of the real ones:
// marks inside the text, image links, text fragments, wrapped links and nulls.
// `result[0]` of a task, without fields nobody reads.
const at = '2026-11-09 18:30:45 +00:00'
const page = (domain: string, title: string, path = '/ratgeber/laufrad') => ({
  title,
  domain,
  url: `https://${domain}${path}`,
  snippet: null,
})
const intro =
  'Ein gutes Laufrad ist leicht, hat eine verstellbare Sitzhöhe und Reifen mit Luft. Achte auf die Schrittlänge des Kindes, nicht auf sein Alter.'
const advice =
  'Für den Alltag reichen einfache Modelle. Wer viel auf Schotter fährt, nimmt breitere Reifen und eine Bremse am Hinterrad.'
const closing =
  'Miss vor dem Kauf die Innenbeinlänge und ziehe zwei Zentimeter ab. So kommt das Kind mit beiden Füßen sicher auf den Boden.'

export const chatgpt = {
  keyword: 'Welches Laufrad eignet sich für kleine Kinder?',
  model: 'gpt-6',
  check_url: null,
  datetime: at,
  markdown: `${intro}\\.\n\n![Rotes Laufrad](https://images.example/static/rad-1_(klein).png)\n\n- **Radhaus Mini\\:** leicht und leise.[shop.radhaus.example](https://shop.radhaus.example/mini?utm_source=chatgpt.com)\n- **Laufladen Eins\\:** ${advice}\n\n${closing}`,
  search_results: [page('nur-gesucht.example', 'Gefunden, aber nicht genutzt')],
  sources: [
    page('shop.radhaus.example', 'Radhaus Mini', '/mini?utm_source=chatgpt.com'),
    page('www.kindertest.example', 'Laufräder im Vergleich'),
    page('elternblatt.example', 'Das erste Rad'),
    page('www.kindertest.example', 'Laufräder im Vergleich', '/ratgeber/laufrad?utm_source=chatgpt.com'),
  ],
  fan_out_queries: ['laufrad test 2 jahre', 'laufrad innenbeinlänge'],
  brand_entities: [
    { type: 'chat_gpt_brand_entity', title: 'Radhaus', category: 'company', urls: null },
    { type: 'chat_gpt_brand_entity', title: 'Laufladen', category: 'company', urls: null },
  ],
  items: [{ type: 'chat_gpt_text', markdown: 'Ein Teil der Antwort' }],
}

const fragment = '/laufrad.html#:~:text=Das%20beste%20Laufrad.%20f%C3%BCr%20Kinder'
export const gemini = {
  keyword: chatgpt.keyword,
  model: '3.5 Flash-Lite',
  datetime: at,
  markdown: `${intro}[radtest.example](https://radtest.example${fragment}) Bewährt sind:\n\n### 1. Radhaus Mini\n${advice}[www.kindertest.example](https://www.kindertest.example${fragment},ein%20*%20Kind.)\n\n${closing}`,
  sources: [
    page('radtest.example', 'Radtest • Laufräder', fragment),
    page('www.kindertest.example', 'Laufräder im Vergleich', fragment),
    page('elternblatt.example', 'Das erste Rad', fragment),
    page('radtest.example', 'Radtest • Laufräder', '/laufrad.html#:~:text=Andere%20Stelle'),
  ],
  items: [{ type: 'gemini_text', markdown: 'Ein Teil der Antwort' }],
}

const reference = (domain: string, title: string) => ({
  type: 'ai_overview_reference',
  source: title,
  text: 'Ein Ausschnitt der Seite',
  ...page(domain, title),
})
const block = (markdown: string, references: object[] | null = null) => ({
  type: 'ai_overview_element',
  title: null,
  text: markdown,
  markdown,
  links: null,
  images: null,
  references,
})
export const aiMode = {
  keyword: chatgpt.keyword,
  type: 'ai_mode',
  datetime: at,
  items: [
    {
      type: 'ai_overview',
      markdown: `${intro}[[1]](https://radtest.example/ratgeber/laufrad)[[2]](https://www.kindertest.example/ratgeber/laufrad)\n\n### 1. Radhaus Mini\n${advice}[[1]](https://elternblatt.example/a_(b))\n\n${closing}`,
      items: [
        block(advice, [reference('elternblatt.example', 'Elternblatt')]),
        block('Soll ich dir bei der Auswahl helfen?'),
      ],
      references: [
        reference('radtest.example', 'Radtest'),
        reference('www.kindertest.example', 'Kindertest'),
      ],
    },
  ],
}

// Google hides some targets behind an address of its own.
const wrapped = (id: string, title: string, domain = 'google.com') => ({
  ...reference(domain, title),
  url: `https://google.com/goto?url=${id}`,
})
export const aiOverview = {
  keyword: 'laufrad fuer kinder',
  type: 'organic',
  datetime: at,
  spell: { keyword: 'laufrad für kinder', type: 'did_you_mean' },
  items: [
    {
      type: 'ai_overview',
      asynchronous_ai_overview: false,
      markdown: `\`${intro}\`[[1]](https://google.com/goto?url=erfunden-1)[[2]](https://google.com/goto?url=erfunden-2)\n\n${advice}\n\n- **${closing}**`,
      items: [block(advice)],
      references: [
        wrapped('erfunden-1', 'Radtest', 'www.radtest.example'),
        wrapped('erfunden-2', 'Kindertest', 'kindertest.example'),
        wrapped('erfunden-3', 'Ohne lesbares Ziel'),
        reference('elternblatt.example', 'Elternblatt'),
      ],
    },
    { type: 'organic', domain: 'nur-treffer.example', url: 'https://nur-treffer.example/' },
    { type: 'related_searches', items: ['laufrad ab 2'] },
  ],
}

export const perplexity = {
  model_name: 'sonar-pro',
  datetime: at,
  items: [
    { type: 'reasoning', sections: [{ type: 'text', text: 'Nur gedacht', annotations: null }] },
    {
      type: 'message',
      sections: [
        {
          type: 'text',
          text: `${intro}[1][2]\n\n| Modell | Vorteil |\n|---|---|\n| **Radhaus Mini** | leicht[2][3] |\n\n${advice}[1]\n\n${closing}`,
          annotations: [
            page('radtest.example', 'Radtest'),
            page('www.kindertest.example', 'Kindertest'),
            page('elternblatt.example', 'Elternblatt'),
          ],
        },
      ],
    },
  ],
  fan_out_queries: null,
  search_results: [page('nur-gesucht.example', 'Gefunden, aber nicht genutzt')],
}

const months = Array.from({ length: 12 }, (_, index) => ({
  // The supplier starts with the newest month.
  year: index < 10 ? 2026 : 2025,
  month: index < 10 ? 10 - index : 22 - index,
  search_volume: 260 - 10 * index,
}))
const stored = (question: string, more: object = {}) => ({
  platform: 'google',
  model_name: 'google_ai_overview',
  question,
  answer: `${advice}[](https://radtest.example/ratgeber/laufrad) [[1]](https://radtest.example/ratgeber/laufrad)`,
  sources: [
    { rank: 1, ...page('www.radtest.example', 'Radtest', '/ratgeber/laufrad?ref=ki') },
    { rank: 2, ...page('kindertest.example', 'Kindertest') },
  ],
  search_results: [],
  ai_search_volume: 260,
  monthly_searches: months,
  last_response_at: '2026-10-01 21:15:29 +00:00',
  brand_entities: null,
  fan_out_queries: null,
  ...more,
})
export const storedAnswers = {
  total_count: 157,
  offset: 0,
  search_after_token: 'erfunden',
  items: [
    stored('welches laufrad ab 2 jahren'),
    stored('laufrad oder dreirad', { sources: [], ai_search_volume: 90 }),
    stored('laufrad größe', { platform: 'chat_gpt', model_name: 'gpt-6', monthly_searches: null }),
  ],
}
