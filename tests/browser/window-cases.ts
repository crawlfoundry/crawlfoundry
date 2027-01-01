import { formWindows } from './window-cases-forms.ts'
import { keywordWindows } from './window-cases-keywords.ts'
import { listWindows } from './window-cases-lists.ts'
import { marketWindows } from './window-cases-markets.ts'
import { purchaseWindows } from './window-cases-purchases.ts'
import { filterWindows } from './window-cases-filters.ts'
import { recordWindows } from './window-cases-records.ts'
import { switcherWindows } from './window-cases-switcher.ts'

// The windows of the app on an empty page, with played answers that hold more than a screen.
// Whatever a window asks beyond them never arrives.
export const windowCases = `
  import React from 'react'
  import {createRoot} from 'react-dom/client'
  import {QueryClient,QueryClientProvider} from '@tanstack/react-query'
  import {Dialog,SharedWordsProvider} from '@crawlfoundry/ui'
  import {PageContext,SessionContext} from './context.ts'
  import {translator} from './messages.ts'
  import {Switcher} from './site-switcher.tsx'
  const id=(n)=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0')
  const many=(count,make)=>Array.from({length:count},(_,i)=>make(i))
  const nothing=()=>undefined
  // An empty page is no secure place, so the browser offers no such key here.
  let made=0
  crypto.randomUUID??=()=>id(5000000+made++)
  const now=Date.UTC(2026,11,31,9)
  const day=86400000
  const site={workspaceId:id(1),organizationId:id(2),organization:'Praxis am Park',accessRevision:'a'.repeat(64),
    revision:1,domain:'praxis-am-park.example',canStart:true,role:'owner',modules:['knowledge','keywords','monitoring','googleSearch'],
    operations:[],indicators:{}}
  const organization={organizationId:id(2),name:'Praxis am Park',accessRevision:'a'.repeat(64),revision:1,
    role:'owner',scope:'all',level:'manage',billing:true,solo:false}
  // Names what a window waits for, so a new one says which answer it needs.
  window.unanswered=[]
  const missing=(name)=>{window.unanswered.push(name);return new Promise(nothing)}
  const answers={}
  const client=new Proxy({},{get:(_,name)=>(...input)=>
    name in answers ? Promise.resolve(answers[name](...input)) : missing(name)})
  // Answers of the areas with a client of their own, by a part of their address.
  const played={}
  window.fetch=async(url,init)=>{
    const part=Object.keys(played).find((part)=>String(url).includes(part))
    if(!part){window.unanswered.push(String(url));throw new TypeError('nobody plays '+url)}
    return Response.json(played[part](JSON.parse(init?.body??'null')))
  }
  const windows={}
  ${listWindows}
  ${keywordWindows}
  ${purchaseWindows}
  ${formWindows}
  ${marketWindows}
  ${recordWindows}
  ${filterWindows}
  ${switcherWindows}
  const root=createRoot(document.getElementById('root'))
  let key=0
  window.windowNames=Object.keys(windows)
  window.showWindow=(name,locale)=>{
    const t=translator(locale)
    const page={locale,t,client,theme:'light',dark:false,setTheme:nothing,setLocale:nothing,linked:false,
      generation:1,connected:true,demo:false,sellsConnect:false,formerConnect:false,path:'/',search:{},
      go:nothing,openSite:nothing,href:()=>'#',filterText:'',setFilterText:nothing,archived:[],site,
      feed:{getSnapshot:()=>({generation:1}),subscribe:()=>nothing,refresh:nothing,fail:nothing},
      data:{identity:{session:'test',user:{id:id(3),name:'Kim Berger',email:'kim@example.org'}},
        sites:[site],directory:{operator:true,organizations:[organization]}}}
    const words={more:t('more'),discard:{title:'Eingaben verwerfen?',text:'Weg.',stay:'Weiter bearbeiten',leave:'Verwerfen'},
      steps:{back:t('back'),next:t('next'),cancel:t('cancel'),at:(at,of)=>at+' / '+of}}
    const Window=windows[name]
    document.documentElement.lang=locale
    document.documentElement.dataset.theme='light'
    window.unanswered=[]
    window.walking=false
    root.render(<QueryClientProvider client={new QueryClient()} key={++key}>
      <SharedWordsProvider value={words}><SessionContext.Provider value={page}><PageContext.Provider value={page}>
        <main><h1>Test</h1><Window page={page} t={t}/></main>
      </PageContext.Provider></SessionContext.Provider></SharedWordsProvider>
    </QueryClientProvider>)
  }`
