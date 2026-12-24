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
 import {VisibilityChecker} from './visibility-checker.tsx'
 const site={workspaceId:'w',domain:'a.example',canStart:true,modules:['visibility']}
 const run={workspaceId:'w',id:'r',createdAt:1000,text:'First answer',results:[{provider:'m',label:'M',state:'completed',citations:['https://a.example/']}]}
 const client={
 visibility:async()=>({workspaceId:'w',questions:[],observations:[],total:0,observationsTotal:0}),
 visibilityRuns:async input=>{
 console.log(JSON.stringify(input))
 return {workspaceId:'w',exploration:run,explorations:input.page===1?[run]:[],explorationTotal:41}
 }}
 createRoot(document.body).render(<QueryClientProvider client={new QueryClient()}><PageContext.Provider value={{site,client,locale:'en',t:(key,args)=>key==='kwPageNumber'?'Page '+args.page:key}}><VisibilityChecker/></PageContext.Provider></QueryClientProvider>)`
  await withComponent(component, async (page, mount) => {
    page.setDefaultTimeout(20_000)
    const calls: string[] = []
    page.on('console', (message) => {
      if (message.type() === 'log') calls.push(message.text())
    })
    await page.setContent('<!doctype html><body></body>')
    await mount()
    await page.getByText('Explorer', { exact: true }).click()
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
    await page.getByText('Comparison', { exact: true }).click()
    await page.getByLabel('Domain', { exact: true }).fill('A.example')
    await page.getByText('Add domain', { exact: true }).click()
    // The own domain in another spelling, then an address that names no website.
    const known = page.getByText('This domain is already in the comparison.', { exact: true })
    await known.waitFor()
    assert.equal(await page.locator('article').count(), 1)
    await page.getByLabel('Domain', { exact: true }).fill('nota')
    await known.waitFor({ state: 'detached' })
    await page.getByText('Add domain', { exact: true }).click()
    await page.getByRole('status').getByText('diIncomplete', { exact: true }).waitFor()
    assert.equal(await page.locator('article').count(), 1)
    await page.getByLabel('Domain', { exact: true }).fill('b.example')
    await page.getByText('Add domain', { exact: true }).click()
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
