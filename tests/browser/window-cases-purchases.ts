// Windows that show a price before a purchase, each with the most lines it can have.
export const purchaseWindows = `
  import {CheckWindow} from './bulk-checks-new.tsx'
  import {ChooseRivals,LoadProfiles} from './business-profile-load.tsx'
  import {DataOrder} from './keyword-data-order.tsx'
  import {usePurchases} from './keyword-discovery-buy.tsx'
  import {BatchOrder} from './keyword-orders-batch.tsx'
  import {LocalVolumeDialog} from './local-volume.tsx'
  import {TrendPurchase} from './search-trends-buy.tsx'
  import {SecondOrder} from './supplied-order.tsx'
  import {MeasureDialog} from './rankings-measure.tsx'
  import {useReferrerFetch} from './backlinks-fetch.tsx'
  import {visibilityRunCents} from '@crawlfoundry/contracts/visibility'
  import {MeasureWindow} from './visibility-assistants.tsx'
  import {NewQuestions} from './visibility-new.tsx'

  // Opens the window behind the first button.
  function Pressed({children,at=0}){
    React.useEffect(()=>{
      const wait=setInterval(()=>{
        const button=document.querySelectorAll('main button:not(:disabled)')[at]
        if(button){clearInterval(wait);button.click()}
      },20)
      return ()=>clearInterval(wait)
    },[])
    return children
  }
  const until=now+365*day
  const limit={scope:'workspace',period:'monthly',remainingCents:120,canRaise:true,
    raise:{budgetKind:'workspace',target:id(1),currentCents:5000,neededCents:5150,ceilingCents:20000,revision:1}}
  answers.settings=()=>({workspaceId:id(1),revision:1,market:'DE',language:'de',canManage:true})
  played['/evaluations/quotes']=(ask)=>({kind:ask.kind,payer:'supplier',availableCents:120,
    reused:{count:12,oldest:now-3*day},running:1,offer:{id:crypto.randomUUID(),maximumCents:138,priceVersion:1,expiresAt:until,
      lines:[{item:({'research.trends':'search_trend','domains.check':'bulk_search'})[ask.kind]??'business_reviews',fee:true,quantity:1,unitPrice:'0.05',amount:'0.05'},
        {item:({'research.trends':'search_trend','domains.check':'bulk_search'})[ask.kind]??'business_reviews',fee:false,quantity:900,unitPrice:'0.0015',amount:'1.35'}],
      usd:{total:'1.40',rate:'0.95'},limit,blocked:'limit'}})
  played['/candidates']=()=>({total:240,rows:many(240,(i)=>({target:'wettbewerber-mit-langem-namen-'+i+'.de',count:300-i,marked:i===2,at:now-i*day}))})

  windows.suchtrendsKaufen=()=><TrendPurchase asked={{phrases:many(80,(i)=>'zahnarzt notdienst '+i),market:'DE',language:'de'}} close={nothing} bought={nothing}/>
  // The way to more budget has a page of the same window where the price leaves no room.
  windows.budgetAnheben=()=><Walk to={['Anheben']}><TrendPurchase asked={{phrases:many(80,(i)=>'zahnarzt notdienst '+i),market:'DE',language:'de'}} close={nothing} bought={nothing}/></Walk>
  windows.domainsPruefen=()=><CheckWindow wanted={{targets:[],market:'DE',language:'de'}} hasChecks close={nothing} bought={nothing} saved={nothing}/>
  windows.domainsGewaehlt=()=><CheckWindow wanted={{targets:many(90,(i)=>'partner-'+i+'.de'),market:'DE',language:'de'}} hasChecks close={nothing} bought={nothing} saved={nothing}/>
  const businesses=many(24,(i)=>({id:id(900+i),name:'Zahnarztpraxis am Marktplatz '+i,address:'Marktplatz '+i+', 80331 München',measuredAt:i%2?now-day:null,own:i===0}))
  windows.eintraegeLaden=()=><LoadProfiles wanted={{ids:[id(900)],reviews:100}} businesses={businesses} chosen={businesses[0]} close={nothing} bought={nothing}/>
  windows.mitbewerberWaehlen=()=><ChooseRivals name="Praxis am Park" others={businesses} shown={[]} close={nothing} add={nothing} take={nothing}/>

  const orders=many(3,(i)=>({id:id(950+i),workspaceId:id(1),organizationId:id(2),kind:'metrics',depth:null,channel:'selfhost',simulated:false,
    priceVersion:1,maximumCents:0,externalUsd:'0.08',createdAt:now,expiresAt:until,fresh:false,breakdown:{request:'0.05',lookup:'0.0001'},
    items:many(100,(n)=>({id:id(10000+i*100+n),version:1,measuredAt:null,unit:id(10000+i*100+n)})),
    availability:{checkedAt:now,budget:{maximumCents:8,eurPerUsd:'0.95'},availableCents:12,giftCents:null,reason:'limit'}}))
  const batch={workspaceId:id(1),keywords:300,reused:40,pending:12,unsuited:3,left:900,maximumCents:0,externalUsd:'0.24',expiresAt:until,
    quotes:orders,limit,blocked:'limit',channel:'selfhost',reusedAt:[],running:[]}
  answers.keywordQuoteBatch=()=>batch
  answers.keywordDataQuote=()=>({workspaceId:id(1),supplier:'dataforseo',first:batch,second:{id:id(960),channel:'selfhost',keywords:120,units:1200,
      eurPer1000Units:'0.10',markupPercent:5,maximumCents:90,priceVersion:1,expiresAt:until},
    counts:{reused:9,unknown:4,pending:2,unsuited:1,left:30},maximumCents:90,limit:null,blocked:null,remainingCents:4000,expiresAt:until})
  const access={allowed:true,supplied:[],check:nothing,data:{simulated:false}}
  const ids=many(300,(i)=>id(10000+i))
  windows.kennzahlenSammeln=()=><Pressed><BatchOrder status={access} selection={{kind:'ids',ids}} disabled={false} done={nothing}/></Pressed>
  const measured={quotes:orders.map((order)=>({...order,kind:'tracking',depth:100,fresh:true,limit,protect:true,
      lines:[{id:'measurement',quantity:100,unit:'0.02',cents:190,externalUsd:'2'},{id:'protection',quantity:100,unit:'0.002',cents:19,externalUsd:'0.2'},
        {id:'recheck',quantity:10,unit:'0.02',cents:19,externalUsd:'0.2'}]})),
    keywords:300,depth:100,retry:false,scope:'',changed:true,maximumCents:null,operatorCost:{usd:'7.20',cents:684},pending:12,unsuited:3,left:900,
    renew:nothing,less:nothing}
  windows.rankingsMessen=()=><MeasureDialog offer={measured} preference={{quiet:false,limitCents:10}} device="desktop" busy={false} close={nothing} buy={nothing}/>
  // Every assistant there is, one of them locked and one that did not answer last time.
  const models=[['openai','gpt-6-luna'],['gemini','gemini-2.5-flash-lite'],['perplexity','sonar'],['anthropic','claude-haiku-5-5'],
    ['openrouter','openai/gpt-5.2'],['google_ai_overview','Google'],['google_ai_mode','Google'],['local','llama3.3:70b'],
    ['chatgpt_app','ChatGPT'],['gemini_app','Gemini']]
  const sold=models.map(([provider,model],i)=>({provider,model,label:model,webSearch:i!==4,
    estimatedMicros:i===7?0:700+i*90,maximumMicros:i===7?0:i===2?900000:20000}))
  answers.visibilityRuns=({target})=>{
    const lines=sold.filter(({provider})=>target.providers.includes(provider))
    return {workspaceId:id(1),quote:{approval:{externalMaximumCents:0},quantity:200,lines,
      totalMaximumCents:visibilityRunCents(lines,200).advised,availableCents:2460,limitRemainingCents:4969,affordable:true}}
  }
  answers.ownBrand=()=>({names:['Zahnarztpraxis am Marktplatz'],brands:[]})
  function Assistants({count,ask}){
    const [chosen,choose]=React.useState(models.slice(0,3).map(([provider])=>provider))
    const toggle=(one)=>choose(chosen.includes(one)?chosen.filter((other)=>other!==one):[...chosen,one])
    const assistants={chosen,choose,toggle,problem:null}
    const page={canBuy:true,payer:'wallet',availableCents:2460,
      offers:sold.slice(0,count),locked:['gemini_app'],questions:many(200,(i)=>({prompt:id(9000+i),version:1})),
      runs:[{status:'completed',lines:[{provider:'gemini',missing:3,reason:'provider_limit'}]}]}
    return ask?<NewQuestions asked={{text:ask}} page={{...page,questions:[]}} assistants={assistants} close={nothing} done={nothing}/>
      :<MeasureWindow page={page} assistants={assistants} close={nothing}/>
  }
  windows.kiMessenDrei=()=><Assistants count={3}/>
  windows.kiMessenSieben=()=><Assistants count={7}/>
  windows.kiMessenAlle=()=><Assistants count={10}/>
  windows.kiNeueFrage=()=><Assistants count={10} ask={many(20,(i)=>'Welche Praxis hilft am Wochenende '+i+'?').join('\\n')}/>
  played['/backlinks/preview']=()=>({state:'limit_reached',payer:'supplier',currency:'EUR',blocked:'limit',limit,budgetCents:120,availableCents:120,
    items:['links','referring_domains','anchors'].map((item)=>({item,quantity:1000,unitPrice:'0.00003',fee:'0.02',cents:50})),reused:{count:4,oldestAt:new Date(now-day).toISOString(),newestAt:new Date(now).toISOString()},
    running:[],maximumCents:150,supplierUsd:'1.58',expiresAt:until,orders:[]})
  windows.linksEinerDomain=()=>{
    const fetching=useReferrerFetch({domain:'praxis-am-park.example'},nothing)
    React.useEffect(()=>fetching.start('verweisende-domain-mit-langem-namen.example',150),[])
    return fetching.dialog
  }
  windows.kennzahlenLaden=()=><Pressed><DataOrder status={access} request={{selection:{kind:'ids',ids},source:'leading',fresh:false}} label="Kennzahlen laden"
    disabled={false} stays={now-9*day}/></Pressed>
  windows.nachkaufen=()=><Pressed><SecondOrder name={['links']} subject="praxis-am-park.example" label="Backlinks laden" stored={{running:false,failed:{id:id(970),reason:'balance'},follow:nothing}}
    stays={now-4*day} buy={nothing} load={()=>Promise.resolve({due:['Backlinks','Verweisende Domains','Ankertexte'],current:['Autorität'],currentAt:now-day,
      offer:{id:id(971),units:4000,eurPer1000Units:'0.10',maximumCents:40,priceVersion:1,expiresAt:until,channel:'selfhost',remainingCents:12,limit,blocked:'limit'}})}/></Pressed>

  const town={code:1004234,name:'Munich,Bavaria,Germany',town:'Munich',labelDe:'München',region:'Bavaria',kind:'City'}
  answers.places=()=>({canLoad:true,blocked:null,places:[town],
    lists:{volume:{state:'ready',usable:true,retryAt:null,reason:null},results:{state:'ready',usable:true,retryAt:null,reason:null}}})
  answers.localVolumeQuote=()=>({market:'DE',language:'de',place:town,ordered:700,stored:40,storedSince:now-day,waiting:3,waitingPhrases:[],
    refused:12,refusedPhrases:many(12,(i)=>'abgelehnter begriff, '+i),other:5,rest:80,closed:null,offer:{id:id(980),payer:'operator',maximumCents:9,availableCents:5,
      short:'limit',busy:false,simulated:false,priceVersion:1,pricing:{externalUsd:'0.09',eurPerUsd:'0.95'},expiresAt:until,limit}})
  windows.ortsvolumen=()=><LocalVolumeDialog start={{market:'DE',language:'de',place:town}} source={{kind:'phrases',phrases:['zahnarzt']}} close={nothing} done={nothing}/>

  const run={id:id(990),number:7,state:'ready',candidates:900,measured:300,hidden:0,market:'DE',language:'de'}
  const offered={previewId:'a'.repeat(64),run:7,kind:'metrics',reused:120,purchased:200,subjects:many(60,(i)=>'zahnarzt notdienst '+i),emptyCents:4,
    omitted:{count:90,phrases:many(60,(i)=>'ausgelassener begriff '+i),reason:'length',lengthCount:40},estimatedCents:90,
    lines:['relatedKeywords:task','relatedKeywords:row','keywordIdeas:task','keywordIdeas:row'].map((id)=>({id,quantity:400,unitPrice:'0.0001',currency:'USD'})),
    maximumCents:150,payer:'operator',walletCents:0,externalUsd:'1.58',eurPerUsd:'0.95',priceVersion:1,createdAt:now,expiresAt:until,
    budget:{remainingCents:120,limits:[]},blocked:'budget',limit,blocking:null}
  const receipts=many(30,(i)=>({id:id(1100+i),run:7,kind:['metrics','related','competitor','fanout'][i%4],state:'completed',maximumCents:150,chargedCents:90+i,
    heldCents:0,heldUntil:null,found:40+i,createdAt:now-i*day,acceptedAt:now-i*day,finishedAt:now-i*day,issue:null}))
  const research=new Proxy({preview:(_,request)=>Promise.resolve({...offered,kind:request.kind}),price:()=>Promise.resolve(offered),orders:()=>Promise.resolve({orders:receipts}),
    competitors:()=>Promise.resolve({competitors:many(20,(i)=>({domain:'wettbewerber-mit-langem-namen-'+i+'.de',label:'Praxis '+i,keywords:300-i,best:3}))}),
    models:()=>Promise.resolve({models:many(4,(i)=>({provider:'anbieter',model:'modell-'+i,label:'Modell '+i,queryOrigin:'reported'}))}),
    receipt:()=>Promise.resolve({...receipts[0],state:'unresolved',heldCents:50,area:'keywords',items:many(4,(i)=>({id:'metrics:'+i,quantity:30}))})},
    {get:(api,name)=>api[name]??(()=>missing(name))})
  const discovery={api:research,scope:['test']}
  function Research({request,receipt}){
    const purchases=usePurchases(discovery,run)
    React.useEffect(()=>{if(receipt)purchases.receipts();else purchases.start(request)},[])
    return purchases.elements
  }
  windows.rechercheKennzahlen=()=><Research request={{kind:'metrics',keys:many(200,(i)=>'k'+i)}}/>
  windows.rechercheWettbewerber=()=><Research request={{kind:'competitor',domain:'wettbewerber-mit-langem-namen-3.example'}}/>
  windows.rechercheFragen=()=><Research request={{kind:'fanout'}}/>
  windows.rechercheBelege=()=><Research receipt/>
`
