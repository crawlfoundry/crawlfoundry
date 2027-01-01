import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { build } from 'esbuild'
import { verifyLayout, windowFits } from './checks.ts'
import { withComponent } from './component-page.ts'

declare global {
  interface Window {
    // Renders the order below again, as fresh data does.
    refresh: () => void
  }
}

const component = `
 import {useState} from 'react'
 import {flushSync} from 'react-dom'
 import {createRoot} from 'react-dom/client'
 import {Button,Dialog,SharedWordsProvider} from '@crawlfoundry/ui'
 const words={
   more:'Mehr',
   discard:{title:'Eingaben verwerfen?',text:'Weg.',stay:'Weiter bearbeiten',leave:'Verwerfen'},
   steps:{back:'Zurück',next:'Weiter',cancel:'Abbrechen',at:(at,of)=>at+' von '+of}
 }
 // Closing its page renders this part only.
 function Rights(){
   const [detail,edit]=useState(false)
   return <>
     <Button onClick={()=>edit(true)}>Rechte</Button>
     {detail && <Dialog title="Einzelne Rechte" closeLabel="Schließen" close={()=>edit(false)}>
       <form className="stack" onSubmit={event=>{event.preventDefault();edit(false)}}>
         <label>Betrag <input name="amount"/></label>
         <div className="actions end">
           <Button type="submit" variant="primary">Übernehmen</Button>
         </div>
       </form>
     </Dialog>}
   </>
 }
 function Page(){
   const [open,show]=useState(false)
   const [,refresh]=useState(0)
   window.refresh=()=>flushSync(()=>refresh(count=>count+1))
   return <SharedWordsProvider value={words}>
     <Button onClick={()=>show(true)}>Öffnen</Button>
     {open && <Dialog title="Auftrag" closeLabel="Schließen" close={()=>show(false)} dismissible>
       <form className="stack" onSubmit={event=>{event.preventDefault();document.title='sent'}}>
         <label>Name <input name="name"/></label>
         <label>Notiz <textarea rows={4}/></label>
         <div className="actions end">
           <Rights/>
           <Button type="submit" variant="primary">Speichern</Button>
         </div>
       </form>
     </Dialog>}
   </SharedWordsProvider>
 }
 createRoot(document.body.appendChild(document.createElement('main'))).render(<Page/>)`

await test('dialog pages share a frame and keep entries, focus and submissions separate', async () => {
  const css = await build({
    entryPoints: [resolve('packages/ui/src/theme.css')],
    bundle: true,
    write: false,
    outdir: 'out',
    loader: { '.png': 'dataurl', '.svg': 'dataurl', '.woff2': 'dataurl' },
  })
  await withComponent(component, async (page, mount) => {
    page.setDefaultTimeout(5000)
    await page.setContent('<!doctype html><html lang="de"><title>Auftrag</title><body></body></html>')
    for (const file of css.outputFiles) await page.addStyleTag({ content: file.text })
    await mount()
    const frame = page.locator('dialog[open]')
    const first = page.getByRole('dialog', { name: 'Auftrag' })
    const second = page.getByRole('dialog', { name: 'Einzelne Rechte' })
    const name = first.getByLabel('Name')
    const trigger = first.getByRole('button', { name: 'Rechte' })
    const amount = second.getByLabel('Betrag')
    const question = frame.getByRole('group', { name: 'Eingaben verwerfen?' })
    const key = (key: string) => page.keyboard.press(key)
    const focused = () => page.evaluate(() => document.activeElement?.textContent)
    for (const [width, height] of [
      [1280, 720],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width, height })
      for (const theme of ['light', 'dark']) {
        await page.evaluate((theme) => {
          document.documentElement.dataset.theme = theme
        }, theme)
        await page.getByRole('button', { name: 'Öffnen' }).press('Enter')
        await name.fill('Garten')
        const element = await first.elementHandle()
        const size = await frame.boundingBox()
        const fits = async (label: string) => {
          const state = [width, theme, label].join(' ')
          await verifyLayout(page, state)
          await windowFits(page, state)
          assert.equal(await frame.count(), 1)
          assert.ok(await element.evaluate((node) => node === document.querySelector('dialog[open]')))
          assert.deepEqual(await frame.boundingBox(), size)
        }
        const enter = async () => {
          await trigger.press('Enter')
          await second.getByRole('heading', { name: 'Einzelne Rechte' }).waitFor()
          assert.equal(await focused(), 'Einzelne Rechte')
          assert.equal(await first.count(), 0)
          await fits('rights')
        }
        const returned = async () => {
          await first.waitFor()
          assert.equal(await focused(), 'Rechte')
          assert.equal(await name.inputValue(), 'Garten')
          await fits('order')
        }
        await fits('start')
        await enter()
        await key('Escape')
        await returned()
        // A button that gets disabled takes the focus with it, and the order may have been
        // refreshed meanwhile. Escape still leaves one page only.
        await enter()
        await page.evaluate(() => {
          window.refresh()
          ;(document.activeElement as HTMLElement).blur()
        })
        await key('Escape')
        await returned()
        await enter()
        await second.getByRole('button', { name: 'Zurück' }).press('Space')
        await returned()
        await enter()
        await amount.fill('25')
        await key('Escape')
        await question.getByRole('alert').waitFor()
        assert.equal(await focused(), 'Weiter bearbeiten')
        assert.equal(await frame.getByRole('button').count(), 2)
        await fits('discard')
        await key('Escape')
        assert.ok(await amount.evaluate((field) => field === document.activeElement))
        assert.equal(await amount.inputValue(), '25')
        await key('Escape')
        await question.getByRole('button', { name: 'Verwerfen', exact: true }).press('Enter')
        await returned()
        await enter()
        assert.equal(await amount.inputValue(), '')
        await amount.fill('30')
        await key('Enter')
        await returned()
        assert.equal(await page.title(), 'Auftrag')
        await key('Escape')
        await question.getByRole('button', { name: 'Verwerfen', exact: true }).press('Enter')
        await frame.waitFor({ state: 'detached' })
        assert.equal(await focused(), 'Öffnen')
        await element.dispose()
      }
    }
  })
})
