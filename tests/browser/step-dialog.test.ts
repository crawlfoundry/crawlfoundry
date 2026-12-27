// A window in steps keeps every entry, never changes its height and never scrolls.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { build } from 'esbuild'
import { withComponent } from './component-page.ts'

const component = `
 import {useState} from 'react'
 import {createRoot} from 'react-dom/client'
 import {Button,Field,SharedWordsProvider,StepDialog,TextArea} from '@crawlfoundry/ui'
 const words={more:'Mehr',discard:{title:'Eingaben verwerfen?',text:'Weg.',stay:'Weiter bearbeiten',leave:'Verwerfen'},steps:{back:'Zurück',next:'Weiter',cancel:'Abbrechen',at:(at,of)=>'Schritt '+at+' von '+of}}
 function Page(){
  const [open,show]=useState(false)
  const [busy,wait]=useState(false)
  const [name,write]=useState('')
  const [text,note]=useState('')
  return <SharedWordsProvider value={words}>
   <Button onClick={()=>show(true)}>Öffnen</Button>
   {open&&<StepDialog title="Fenster" closeLabel="Schließen" close={()=>show(false)} busy={busy}
    other={{label:'Nur merken',ready:!!name,run:()=>{document.title='gemerkt: '+name}}}
    finish={{label:'Messen · 0,01 €',icon:'play',run:()=>{wait(true);document.title=name+'/'+text}}}
    steps={[
     {id:'name',label:'Name',ready:!!name,content:<Field type="text" label="Name der Liste" value={name} change={write}/>},
     {id:'text',label:'Inhalt',content:<TextArea label="Keywords" rows={9} required value={text} change={note}/>},
     {id:'check',label:'Prüfen',content:<p>{name}</p>},
    ]}/>}
  </SharedWordsProvider>
 }
 createRoot(document.body.appendChild(document.createElement('div'))).render(<Page/>)`

await test('a window in steps', async () => {
  const css = await build({
    entryPoints: [resolve('packages/ui/src/theme.css')],
    bundle: true,
    write: false,
    outdir: 'out',
    loader: { '.png': 'dataurl', '.svg': 'dataurl', '.woff2': 'dataurl' },
  })
  await withComponent(component, async (page, mount) => {
    page.setDefaultTimeout(5000)
    await page.setContent('<!doctype html><title>Fenster</title><body></body>')
    for (const file of css.outputFiles) await page.addStyleTag({ content: file.text })
    await mount()
    const dialog = page.getByRole('dialog', { name: 'Fenster', exact: true })
    const press = (name: string) => dialog.getByRole('button', { name, exact: true }).click()
    const step = (at: number) => dialog.getByRole('list', { name: `Schritt ${at} von 3` }).waitFor()
    const name = dialog.getByLabel('Name der Liste')
    const text = dialog.getByLabel('Keywords')
    const size = () =>
      dialog.evaluate((box) => {
        assertFits(box)
        return box.getBoundingClientRect().height
        function assertFits(part: Element) {
          if (part.scrollHeight > part.clientHeight + 1 || part.scrollWidth > part.clientWidth + 1)
            throw new Error('the window scrolls')
        }
      })
    for (const [width, height] of [
      [1440, 900],
      [1280, 720],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width, height })
      await page.getByRole('button', { name: 'Öffnen' }).click()
      await step(1)
      const tall = await size()
      assert.equal(await dialog.getByRole('button', { name: 'Weiter', exact: true }).isDisabled(), true)
      await name.fill('Rosen')
      // Enter leads on like the button.
      await page.keyboard.press('Enter')
      await step(2)
      assert.equal(await size(), tall)
      assert.equal(await name.isVisible(), false)
      // A required field holds its own step, never one before it.
      await text.fill('')
      await press('Weiter')
      await step(2)
      await text.fill('rosen rot')
      await press('Weiter')
      await step(3)
      assert.equal(await size(), tall)
      // Going back loses nothing, neither does a click beside the window.
      await press('Zurück')
      await press('Zurück')
      await step(1)
      assert.equal(await name.inputValue(), 'Rosen')
      await page.mouse.click(2, 2)
      await page.keyboard.press('Escape')
      const question = page.getByRole('dialog', { name: 'Eingaben verwerfen?' })
      await question.getByRole('button', { name: 'Weiter bearbeiten' }).click()
      await press('Weiter')
      assert.equal(await text.inputValue(), 'rosen rot')
      if (width === 390) break
      await press('Zurück')
      await press('Abbrechen')
      await dialog.waitFor({ state: 'detached' })
      // The page keeps the values, the next round starts empty.
      await page.getByRole('button', { name: 'Öffnen' }).click()
      await name.fill('')
      await press('Abbrechen')
    }
    // The second way out works from every step.
    await press('Nur merken')
    assert.equal(await page.title(), 'gemerkt: Rosen')
    await press('Weiter')
    await press('Messen · 0,01 €')
    assert.equal(await page.title(), 'Rosen/rosen rot')
    // While it saves, no way leads out.
    await page.keyboard.press('Escape')
    await page.mouse.click(2, 2)
    await dialog.getByRole('button', { name: 'Schließen' }).click()
    await step(3)
    assert.equal(await page.getByRole('dialog').count(), 1)
  })
})

// The first step asks a server before the next one opens, or completes the window right away.
const asking = `
 import {useState} from 'react'
 import {createRoot} from 'react-dom/client'
 import {Button,Field,SharedWordsProvider,StepDialog} from '@crawlfoundry/ui'
 const words={more:'Mehr',discard:{title:'Eingaben verwerfen?',text:'Weg.',stay:'Weiter bearbeiten',leave:'Verwerfen'},steps:{back:'Zurück',next:'Weiter',cancel:'Abbrechen',at:(at,of)=>'Schritt '+at+' von '+of}}
 function Page(){
  const [busy,wait]=useState(false)
  const [key,write]=useState('')
  const [wrong,fail]=useState(false)
  const [open,show]=useState(true)
  const check=(go)=>{
   if(key==='sofort'){show(false);return}
   wait(true)
   window.answer=()=>{wait(false);if(key==='falsch')fail(true);else{fail(false);go()}}
  }
  return <SharedWordsProvider value={words}>
   {open?<StepDialog title="Anmelden" closeLabel="Schließen" close={()=>show(false)} busy={busy}
    finish={{label:'Verbinden',run:()=>{document.title='verbunden'}}}
    steps={[
     {id:'key',label:'Anmelden',ready:!!key,next:{label:'Prüfen',run:check},content:<><Field type="text" label="Schlüssel" value={key} change={write}/>{wrong&&<p>Stimmt nicht</p>}</>},
     {id:'site',label:'Website',content:<p>Gefunden</p>},
    ]}/>:<Button onClick={()=>show(true)}>Fertig</Button>}
  </SharedWordsProvider>
 }
 createRoot(document.body.appendChild(document.createElement('div'))).render(<Page/>)`

await test('a step that asks first', async () => {
  await withComponent(asking, async (page, mount) => {
    page.setDefaultTimeout(5000)
    await page.setContent('<!doctype html><title>Fenster</title><body></body>')
    await mount()
    const dialog = page.getByRole('dialog', { name: 'Anmelden' })
    const button = (name: string) => dialog.getByRole('button', { name, exact: true })
    const step = (at: number) => dialog.getByRole('list', { name: `Schritt ${at} von 2` }).waitFor()
    const answer = () => page.evaluate('window.answer()')
    const key = dialog.getByLabel('Schlüssel')
    await key.fill('falsch')
    await button('Prüfen').click()
    // It waits in its own step and cannot be asked twice.
    await step(1)
    assert.ok(await button('Prüfen').isDisabled())
    await answer()
    await dialog.getByText('Stimmt nicht').waitFor()
    await step(1)
    await key.fill('richtig')
    await page.keyboard.press('Enter')
    await answer()
    await step(2)
    await button('Zurück').click()
    assert.equal(await key.inputValue(), 'richtig')
    await button('Prüfen').click()
    await answer()
    await button('Verbinden').click()
    assert.equal(await page.title(), 'verbunden')
    await button('Zurück').click()
    await key.fill('sofort')
    await button('Prüfen').click()
    await page.getByRole('button', { name: 'Fertig' }).waitFor()
    assert.equal(await page.getByRole('dialog').count(), 0)
  })
})
