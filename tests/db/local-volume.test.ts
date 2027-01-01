// Stored values per place and the rule that counts shared values once.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { normalize } from '@crawlfoundry/contracts/keywords'
import { setup } from '../setup.ts'

await test('shared values form one group, unrelated phrases never do', async (suite) => {
  await using t = await setup()
  const one = async <T>(text: string, values: unknown[] = []) =>
    (await t.admin.query<{ v: T }>(`SELECT ${text} AS v`, values)).rows[0]!.v
  const phrase = (text: string, language = 'de') =>
    one<string>('data.volume_phrase($1,$2)', [text, language])
  const alike = (a: string, b: string, language = 'de') =>
    one<boolean>('data.volume_alike($1,$2,$3)', [a, b, language])

  await suite.test('the key in SQL equals normalize()', async () => {
    for (const text of [
      'Ärzte München',
      'Überlingen',
      'ZAHNÄRZTE',
      'a\u00a0b',
      'Straße',
      '  zwei   wörter ',
      'ｆｕｌｌ',
    ])
      assert.equal(await one<string>('data.volume_key($1)', [text]), normalize(text), text)
  })

  await suite.test('order, spelling and inflection meet, fixed words and stop words count', async () => {
    const base = await phrase('zahnarzt münchen')
    for (const text of ['münchen zahnarzt', 'zahn-arzt münchen', 'zahnärzte muenchen'])
      assert.equal(await phrase(text), base, text)
    for (const [a, b] of [
      ['arzt mit termin', 'arzt ohne termin'],
      ['wfx e46', 'wfx e64'],
      ['c', 'c++'],
      ['c++', 'c#'],
      ['iphoneケース', 'iphone'],
      ['iphoneケース', 'iphoneカバー'],
      ['küchen studio', 'küchenstudio'],
    ] as const)
      assert.notEqual(await phrase(a), await phrase(b), a + ' / ' + b)
    assert.equal(await phrase('iphone 15 hülle'), await phrase('hülle iphone 15'))
    assert.equal(await phrase("women's shoes", 'en'), await phrase('womens shoes', 'en'))
  })

  await suite.test('an omitted keyword needs a real spelling, not the same letters', async () => {
    for (const [a, b] of [
      ['zahnarzt münchen', 'münchen zahn-arzt'],
      ['küchen studio münchen', 'küchenstudio münchen'],
      ['reifen wechsel', 'reifenwechsel'],
    ] as const)
      assert.equal(await alike(a, b), true, a)
    assert.equal(await alike('women’s shoes', 'womens shoes', 'en'), true)
    for (const [a, b] of [
      ['lampe kaufen', 'palme kaufen'],
      ['c', 'c++'],
      ['c++', 'c#'],
      ['kız', 'kz'],
    ] as const)
      assert.equal(await alike(a, b), false, a)
  })

  await suite.test('a group needs the same course and below 1,000 the same phrase', async () => {
    const course = (...volumes: number[]) =>
      JSON.stringify(volumes.map((volume, i) => ({ month: `2026-0${i + 1}-01`, volume })))
    const group = (text: string, volume: number, trend: string, cpc: number | null = 420) =>
      one<string | null>(
        `data.volume_group(data.volume_series($1::bigint,$2::integer,71,$3::jsonb),data.volume_phrase($4,'de'),$1::bigint,$2::integer,71)`,
        [volume, cpc, trend, text],
      )
    const small = course(70, 90, 110)
    assert.notEqual(await group('zahnarzt', 90, small), await group('reifen', 90, small))
    assert.equal(await group('zahnarzt münchen', 90, small), await group('münchen zahnärzte', 90, small))
    const large = course(1000, 1300, 1600)
    assert.equal(await group('zahnarzt', 1300, large), await group('reifen', 1300, large))
    // Without a click price too little agrees.
    assert.notEqual(await group('zahnarzt', 1300, large, null), await group('reifen', 1300, large, null))
    assert.equal(await group('zahnarzt', 90, course(90, 90, 110)), null)
    assert.equal(await group('zahnarzt', 90, '[]'), null)
    assert.equal(await group('zahnarzt', 0, small), null)
  })

  await suite.test('places never share a unit', async () => {
    const unit = (place: string) =>
      one<string>(`data.volume_unit('DE','de',$1,'zahnarzt','same')`, [place])
    assert.equal(new Set([await unit(''), await unit('1004234'), await unit('1004054')]).size, 3)
  })
})

await test('local values stay inside their website and nobody writes them directly', async () => {
  await using t = await setup()
  const { a, b } = t.fixture
  await t.admin.query(
    `INSERT INTO data.market_place(code,country,name,kind,search,volume,results,edition)
     VALUES (1004234,'DE','Teststadt,Testland,Germany','City','teststadt',true,true,'2026-12-01')`,
  )
  const insert = (
    site: string,
    more: { outcome?: string; volume?: number | null; series?: string } = {},
  ) =>
    t.admin.query(
      `INSERT INTO data.local_volume(workspace_id,market,language,place,key,outcome,volume,series_key,phrase_key,measured_at,order_id)
       VALUES ($1,'DE','de',1004234,$2,$3,$4,$5,'|x',$6,$7)`,
      [
        site,
        'k' + randomUUID(),
        more.outcome ?? 'value',
        more.volume === undefined ? 90 : more.volume,
        more.series ?? null,
        Date.now(),
        randomUUID(),
      ],
    )
  await insert(a)
  await insert(a, { volume: 0 })
  await insert(a, { outcome: 'none', volume: null })
  await insert(b)
  // Zero is a value, a missing figure never is one.
  await assert.rejects(insert(a, { volume: null }), { code: '23514' })
  await assert.rejects(insert(a, { outcome: 'omitted', volume: 90 }), { code: '23514' })
  await assert.rejects(insert(a, { outcome: 'none', volume: null, series: 'a'.repeat(32) }), {
    code: '23514',
  })
  for (const url of [t.urls.app, t.urls.worker]) {
    const db = new Client({ connectionString: url })
    await db.connect()
    try {
      await assert.rejects(db.query('DELETE FROM data.local_volume'), { code: '42501' })
      await assert.rejects(db.query(`SELECT data.volume_alike('a','a','de')`), { code: '42501' })
    } finally {
      await db.end()
    }
  }
  const app = new Client({ connectionString: t.urls.app })
  await app.connect()
  try {
    // Without a website in the transaction nothing is visible.
    assert.equal((await app.query('SELECT FROM data.local_volume')).rowCount, 0)
    // Totals run with the rights of the app.
    await app.query(
      `SELECT data.volume_unit('DE','de','','a',data.volume_group(data.volume_series(90,1,1,'[]'),data.volume_phrase('a','de'),90,1,1)),
        data.volume_key('A')`,
    )
  } finally {
    await app.end()
  }
})
