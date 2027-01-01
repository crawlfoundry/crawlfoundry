import assert from 'node:assert/strict'
import { test } from 'node:test'
import { withComponent } from './component-page.ts'

await test('checker renders comparable citation rates and distinguishes missing evidence', async () => {
  const component = `
 import {createRoot} from 'react-dom/client'
 import {CheckerReport} from './visibility-checker-report.tsx'
 const entries=[['https://sub.a.example/a','https://a.example/b'],['https://nota.example','https://b.example'],[],undefined].map((urls,i)=>({urls,id:String(i),question:i<2?'x':'y',model:'M'+i,text:'Question',time:1000}))
 createRoot(document.body).render(<>
 <CheckerReport entries={entries} domain="a.example" locale="de"/>
 <CheckerReport entries={entries} domain="b.example" locale="en"/>
 <CheckerReport entries={entries.slice(-1)} domain="c.example" locale="en"/>
 </>)`
  await withComponent(component, async (page, mount) => {
    await page.setViewportSize({ width: 375, height: 800 })
    await page.setContent('<!doctype html><body class="visibility-checker"></body>')
    await page.addStyleTag({ path: 'apps/web/src/visibility-checker-style.css' })
    await mount()
    const reports = page.locator('article')
    await reports.first().waitFor({ timeout: 5000 })
    const [de, en, empty] = await reports.allInnerTexts()
    assert.match(de ?? '', /Antworten mit Link · 1 von 3/)
    assert.match(de ?? '', /Fragen mit Zitat · 1 von 2/)
    assert.match(de ?? '', /33,3/)
    assert.match(en ?? '', /Answers with a link · 1 of 3/)
    assert.match(empty ?? '', /No eligible answers/)
    assert.doesNotMatch(empty ?? '', /%|NaN/)
    assert.equal(await reports.first().locator('summary').count(), 2)
    await reports.nth(1).locator('summary').first().click()
    assert.equal(await reports.nth(1).getByRole('link').getAttribute('href'), 'https://b.example')
    assert.match(await reports.nth(1).innerText(), /https:\/\/b.example/)
    assert.equal(await page.evaluate(() => document.body.scrollWidth <= innerWidth), true)
  })
})

await test('checker pages through saved explorer results without ordering or falling back to another run', async () => {
  const component = `
 import {createRoot} from 'react-dom/client'
 import {QueryClient,QueryClientProvider} from '@tanstack/react-query'
 import {PageContext} from './context.ts'
 import {SavedCitations} from './visibility-checker.tsx'
 const site={workspaceId:'w',domain:'a.example',canStart:true,modules:['visibility']}
 const run={workspaceId:'w',id:'r',createdAt:1000,text:'First answer',results:[{provider:'m',label:'M',state:'completed',citations:['https://a.example/']}]}
 const client={
 visibility:async()=>({workspaceId:'w',questions:[],observations:[],total:0,observationsTotal:0}),
 visibilityRuns:async input=>{
 console.log(JSON.stringify(input))
 return {workspaceId:'w',exploration:run,explorations:input.page===1?[run]:[],explorationTotal:41}
 }}
 createRoot(document.body).render(<QueryClientProvider client={new QueryClient()}><PageContext.Provider value={{site,client,locale:'en',t:(key,args)=>key==='kwPageNumber'?'Page '+args.page:key}}><SavedCitations sites={[site]}/></PageContext.Provider></QueryClientProvider>)`
  await withComponent(component, async (page, mount) => {
    page.setDefaultTimeout(20_000)
    const calls: string[] = []
    page.on('console', (message) => {
      if (message.type() === 'log') calls.push(message.text())
    })
    await page.setContent('<!doctype html><body></body>')
    await mount()
    await page.getByText('Earlier questions', { exact: true }).click()
    await page.locator('article').getByText('First answer', { exact: true }).waitFor()
    for (const n of [2, 3]) {
      await page.getByLabel('next', { exact: true }).click()
      await page.getByText('Page ' + n, { exact: true }).waitFor()
      assert.doesNotMatch(await page.locator('body').innerText(), /First answer/)
      await page.getByText('No eligible answers', { exact: true }).waitFor()
    }
    for (const n of [2, 1]) {
      await page.getByLabel('kwEarlier', { exact: true }).click()
      await page.getByText('Page ' + n, { exact: true }).waitFor()
    }
    await page.locator('article').getByText('First answer', { exact: true }).waitFor()
    const add = page.getByRole('button', { name: 'Add domain', exact: true })
    const other = page.getByLabel('Compare with a domain', { exact: true })
    await other.fill('A.example')
    await add.click()
    // The own domain in another spelling, then an address that names no website.
    const known = page.getByText('This domain is already in the comparison.', { exact: true })
    await known.waitFor()
    assert.equal(await page.locator('article').count(), 1)
    await other.fill('nota')
    await known.waitFor({ state: 'detached' })
    await add.click()
    await page.getByRole('status').getByText('diIncomplete', { exact: true }).waitFor()
    assert.equal(await page.locator('article').count(), 1)
    await other.fill('b.example')
    await add.click()
    const pair = page.locator('.vc-pair')
    await pair.waitFor()
    assert.deepEqual(await pair.locator('.vc-score b').allTextContents(), [
      '1 of 1',
      '0 of 1',
      '1 of 1',
      '0 of 1',
    ])
    assert.deepEqual(
      calls,
      [1, 2, 3, 2, 1].map((page) => JSON.stringify({ action: 'explorer-status', page })),
    )
  })
})
await test('tracking a question for one brand still allows another brand', async () => {
  await withComponent(
    `
    import {createRoot} from 'react-dom/client'
    import {QueryClient,QueryClientProvider} from '@tanstack/react-query'
    import {PageContext} from './context.ts'
    import {PromptTracking} from './prompt-tracking.tsx'
    const site={workspaceId:'w',modules:['visibility']}
    const body={text:'Which shop?',brand:'Garden',market:'US',language:'en',tracked:true}
    const client={visibility:async()=>({workspaceId:'w',questions:[{workspaceId:'w',body}],observations:[]})}
    createRoot(document.body).render(<QueryClientProvider client={new QueryClient()}>
      <PageContext.Provider value={{site,client}}>
        {['Garden','Other'].map(brand=>
          <PromptTracking key={brand} tied sites={[site]} domain="a.example"
            asked={{question:'Which shop?',brand,market:'US',language:'en'}}>
            {track=><span>{brand} {typeof track==='function'?'add':track}</span>}
          </PromptTracking>)}
      </PageContext.Provider>
    </QueryClientProvider>)`,
    async (page, mount) => {
      await mount()
      await page.getByText('Garden done', { exact: true }).waitFor()
      await page.getByText('Other add', { exact: true }).waitFor()
    },
  )
})

await test('answers without sources remain readable and unknown destinations are separate', async () => {
  await withComponent(
    `
    import {createRoot} from 'react-dom/client'
    import {PageContext} from './context.ts'
    import {AiCheckerResult} from './ai-checker-result.tsx'
    import {PromptResult} from './prompt-result.tsx'
    const row={question:'Which shop?',engine:'google',answer:'Foundry shop',sources:[],months:[],volume:null,
      mentioned:null,competitors:null,brandStatus:'unknown',brandReason:'no_site'}
    const sources=['https://a.example','https://a.example/'].map(url=>({url,domain:'a.example'}))
    const own={question:'Cut?',sources:[{url:'https://a.example/x',domain:'a.example'}],answerTruncated:true,sourcesTruncated:true}
    const none={engine:'gemini',answer:null,failed:true,names:[],sources:[],searches:[]}
    createRoot(document.body).render(<PageContext.Provider value={{locale:'en',t:key=>key}}>
      <section id="noSources"><AiCheckerResult domain="a.example" report={{rows:[row]}}/></section>
      <section id="some"><AiCheckerResult domain="a.example" report={{rows:[row,{...row,sources}]}}/></section>
      <section id="cut"><AiCheckerResult domain="a.example" report={{rows:[{...row,...own}]}}/></section>
      <section id="noReplies"><PromptResult domain="a.example" brand="Foundry" answers={[none]}/></section>
    </PageContext.Provider>)`,
    async (page, mount) => {
      await mount()
      const empty = page.locator('#noSources')
      await empty.getByText('tcNoSources').waitFor()
      await empty.getByRole('region', { name: 'tlAnswer' }).getByText('Foundry shop').waitFor()
      const mixed = page.locator('#some')
      await mixed.getByText('tcWithoutSources').waitFor()
      await mixed.getByText('tcUnknownPage').first().waitFor()
      await mixed.getByText('/', { exact: true }).first().waitFor()
      await mixed.getByText('tcRankCount').waitFor()
      // What was shortened says so and names no total of the sources.
      const cut = page.locator('#cut')
      await cut.getByText('Foundry shop …').waitFor()
      await cut.locator('.tc-facts').getByText('tlPlace', { exact: true }).waitFor()
      assert.equal(await cut.getByText('tlPlaceOf').count(), 0)
      assert.equal(await cut.locator('.tc-sources').getAttribute('title'), 'tcSourcesCut')
      assert.equal(
        await cut.getByRole('region', { name: 'tlAnswer' }).getAttribute('title'),
        'tcAnswerCut',
      )
      const lead = await page.locator('#noReplies .tl-lead').innerText()
      assert.match(lead, /tpUnanswered/)
      assert.doesNotMatch(lead, /tpNobody|tpOwnNone/)
    },
  )
})

await test('related Google questions stay out of searches and failed queries offer retry', async () => {
  await withComponent(
    `
    import {createRoot} from 'react-dom/client'
    import {QueryClient,QueryClientProvider} from '@tanstack/react-query'
    import {PageContext} from './context.ts'
    import {Searched} from './visibility-overview.tsx'
    const sample=(id)=>{
      const client={
        measuredQuestions:async()=>{
          if(id==='questions') throw new Error('failed')
          if(id==='loading') return new Promise(()=>{})
          return {workspaceId:id,rows:[{cells:['google_ai_mode','google_ai_overview','gemini'].map(id=>({answer:{id}}))}]}
        },
        answerDetail:async provider=>{
          if(id==='answers') throw new Error('failed')
          return {workspaceId:id,provider,record:{body:{followUps:[provider]}}}
        }
      }
      return <section id={id} key={id}><PageContext.Provider value={{site:{workspaceId:id},client,locale:'en',t:key=>key}}>
        <Searched/>
      </PageContext.Provider></section>
    }
    createRoot(document.body).render(<QueryClientProvider client={new QueryClient()}>
      {['questions','loading','answers','ready'].map(sample)}
    </QueryClientProvider>)`,
    async (page, mount) => {
      await mount()
      await page.locator('#ready').getByText('gemini').waitFor()
      assert.equal(await page.locator('#ready li').count(), 1)
      for (const id of ['questions', 'answers']) {
        const area = page.locator('#' + id)
        await area.getByRole('alert').waitFor()
        await area.getByRole('button').waitFor()
      }
      assert.equal(await page.getByText('kvNoSearches').count(), 0)
    },
  )
})

await test('read-only sources are unrated and the trend explains changes', async () => {
  await withComponent(
    `
    import {createRoot} from 'react-dom/client'
    import {PageContext} from './context.ts'
    import {BrandCourse} from './visibility-course.tsx'
    import {Linked} from './visibility-sources.tsx'
    const row={answers:1,percent:50,change:null}
    const data={answers:2,groups:{own:row,other:row},points:[],comparison:{state:'none'}}
    const brands=[{domain:'a.example',name:'Shop',own:true,mentionedPercent:50}]
    const points=['old','new'].map((model,i)=>({at:Date.UTC(2026,1,1+i),brands,
      questionsChanged:!!i,assistantsChanged:!!i,assistants:[{model,provider:'openai',origin:'api'}]}))
    createRoot(document.body).render(<PageContext.Provider value={{site:{domain:'a.example'},locale:'en',t:key=>key}}>
      <Linked data={data} rivals={false} read/>
      <BrandCourse names={brands} title="Trend" brands={brands} points={points}/>
    </PageContext.Provider>)`,
    async (page, mount) => {
      await mount()
      await page.locator('.kv-verdict').getByText('kvReadNote').waitFor()
      assert.equal(await page.locator('.kv-named .kv-good').count(), 0)
      await page.locator('svg .monitor-event').waitFor()
      const cursor = page.getByRole('slider')
      await cursor.press('End')
      const note = await cursor.getAttribute('aria-valuetext')
      for (const key of ['kvQuestionsChanged', 'kvAssistantsChanged', 'kvModelChanged'])
        assert.ok(note?.includes(key))
    },
  )
})
