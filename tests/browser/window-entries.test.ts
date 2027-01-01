// What somebody typed into a window is never lost by a click beside it, and Escape and the
// cross ask first. Without entries a window closes at once.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { withComponent } from './component-page.ts'

const component = `
 import {useState} from 'react'
 import {createRoot} from 'react-dom/client'
 import {Button,Dialog,Field,Segments,SharedWordsProvider} from '@crawlfoundry/ui'
 const words={more:'Mehr',discard:{title:'Eingaben verwerfen?',text:'Weg.',stay:'Weiter bearbeiten',leave:'Verwerfen'}}
 function Page(){
  const [open,show]=useState('')
  const [text,write]=useState('')
  const [find,search]=useState('')
  const [side,choose]=useState('a')
  const close=()=>{show('');write('');search('')}
  return <SharedWordsProvider value={words}>
   {['window','saved','firm'].map((kind)=><Button key={kind} onClick={()=>show(kind)}>{kind}</Button>)}
   {open&&<Dialog title="Fenster" closeLabel="Schließen" close={close} dismissible={open!=='firm'} settled={open==='saved'}>
    <Field type="text" label="Name" value={text} change={write}/>
    <Field type="search" label="Suche" value={find} change={search}/>
    <Segments label="Seite" value={side} change={choose} options={[{value:'a',label:'A'},{value:'b',label:'B'}]}/>
    <Button onClick={close}>Abbrechen</Button>
   </Dialog>}
  </SharedWordsProvider>
 }
 createRoot(document.body.appendChild(document.createElement('div'))).render(<Page/>)`

await test('a window keeps its entries', async () => {
  await withComponent(component, async (page, mount) => {
    page.setDefaultTimeout(5000)
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.setContent('<!doctype html><title>Fenster</title><body></body>')
    await mount()
    const dialog = page.getByRole('dialog', { name: 'Fenster', exact: true })
    const question = page.getByRole('group', { name: 'Eingaben verwerfen?', exact: true })
    const name = dialog.getByLabel('Name', { exact: true })
    const open = async (kind: string) => {
      await page.getByRole('button', { name: kind, exact: true }).click()
      await dialog.waitFor()
    }
    const beside = () => page.mouse.click(5, 700)
    const cross = () => dialog.getByRole('button', { name: 'Schließen', exact: true }).first().click()
    const gone = () => dialog.waitFor({ state: 'detached' })
    const kept = async (value: string) => {
      assert.equal(await name.inputValue(), value)
      assert.equal(await question.count(), 0)
    }

    // Nothing entered: every way out closes at once.
    for (const leave of [beside, cross, () => page.keyboard.press('Escape')]) {
      await open('window')
      await leave()
      await gone()
    }

    await open('window')
    await name.fill('Rosen')
    await beside()
    await kept('Rosen')
    // Escape asks. Escape and the button of the question lead back to the entries.
    for (const stay of [
      () => page.keyboard.press('Escape'),
      () => page.keyboard.press('Enter'),
      () => question.getByRole('button', { name: 'Weiter bearbeiten' }).click(),
    ]) {
      await page.keyboard.press('Escape')
      await question.waitFor()
      await stay()
      await question.waitFor({ state: 'detached' })
      await kept('Rosen')
    }
    // An impatient second Escape does not close it either.
    for (let turn = 0; turn < 4; turn++) await page.keyboard.press('Escape')
    await kept('Rosen')
    await cross()
    await question.getByRole('button', { name: 'Verwerfen' }).click()
    await gone()

    // Typed and taken back is no entry. The own button of the window means it.
    await open('window')
    await name.fill('Rosen')
    await name.fill('')
    await page.keyboard.press('Escape')
    await gone()
    await open('window')
    await name.fill('Rosen')
    await dialog.getByRole('button', { name: 'Abbrechen' }).click()
    await gone()

    // A search only narrows a list. A choice stops the click beside it, no more.
    await open('window')
    await dialog.getByLabel('Suche', { exact: true }).fill('Rosen')
    await beside()
    await gone()
    await open('window')
    await dialog.getByRole('button', { name: 'B', exact: true }).click()
    await beside()
    await kept('')
    await page.keyboard.press('Escape')
    await gone()

    // A field that was saved on its own is no loss, until somebody writes in it again.
    const save = () => name.evaluate((field) => field.setAttribute('data-kept', ''))
    await open('window')
    await name.fill('Rosen')
    await save()
    await page.keyboard.press('Escape')
    await gone()
    await open('window')
    await name.fill('Rosen')
    await save()
    await name.fill('Rosen und Tulpen')
    await page.keyboard.press('Escape')
    await question.getByRole('button', { name: 'Verwerfen' }).click()
    await gone()

    // A window that saves by itself loses nothing. One that never closed beside it still does not.
    await open('saved')
    await name.fill('Rosen')
    await beside()
    await gone()
    await open('firm')
    await beside()
    await kept('')
    await cross()
    await gone()
  })
})
