// Windows about domains, markets, imports and balance, each with the most lines it can have.
export const marketWindows = `
  import {Dialog} from '@crawlfoundry/ui'
  import {BusinessDialog} from './maps-business.tsx'
  import {RunsDialog} from './rankings-runs.tsx'
  import {SpendingRequest} from './team-spending-request.tsx'
  import {SearchImport} from './backlinks-import.tsx'
  import {CustomerBilling} from './billing-report.tsx'
  import {DomainDetail} from './competitors.tsx'
  import {formats} from './competitors-data.ts'
  import {DomainEditor,DomainPicker} from './domains-editor.tsx'
  import {KeywordDetail} from './keyword-discovery-detail.tsx'
  import {ListWindow} from './keyword-list-window.tsx'
  import {MarketImport} from './market-import.tsx'
  import {ReportOrder} from './market-report-section.tsx'
  import {MarketSeriesPanel} from './market-series.tsx'
  import {ObservedResults} from './ranking-evidence.tsx'
  import {TopUpButton} from './top-up.tsx'

  // Opens the window behind the first button and presses the named ones in it.
  // With outside the first button stands on the page and opens the window.
  function Walk({to=[],outside=false,children}){
    React.useEffect(()=>{
      const left=[...to]
      window.walking=true
      const wait=setInterval(()=>{
        const dialog=document.querySelector('dialog[open]')
        const place=dialog??(outside&&left.length===to.length?document.querySelector('main'):null)
        if(!place)return
        const button=[...place.querySelectorAll('button:not(:disabled)')].find((button)=>button.checkVisibility()&&[button.textContent.trim(),button.getAttribute('aria-label')].includes(left[0]))
        if(button){left.shift();button.click()}
        if(!left.length){clearInterval(wait);window.walking=false}
      },60)
      return ()=>clearInterval(wait)
    },[])
    return outside?children:<Pressed>{children}</Pressed>
  }
  const euros=(net)=>({netCents:net,taxCents:net*19/100,grossCents:net*119/100})
  const selling=(profile)=>({organizationId:id(2),asOf:now,quotes:profile?[1000,2000,5000,10000].map(euros):[],quoteBlock:profile?null:{blocked:'profile',missing:['name','street']},
    privateBuyer:false,confirmed:false,availableCents:1200,debtCents:300,items:[],total:0,
    credit:{sources:{paid:{balanceCents:1200,availableCents:700},start:{balanceCents:500,availableCents:500}},qualifyUntil:until},
    accounts:[{id:id(8001),provider:'stripe',mode:'live',seller:'operator'},{id:id(8002),provider:'polar',mode:'live',seller:'polar'}]})
  played['/payments/page']=()=>selling(window.billed)
  played['/invoices/page']=()=>({organizationId:id(2),asOf:now,selling:true,block:null,total:0,years:[],items:[],
    profile:window.billed?{version:1,kind:'business',country:'DE',name:'Praxis am Park GmbH',street:'Parkstraße 1',postal:'80331',city:'München',vatId:null,email:null,reference:null,locale:'de',vatValid:null,vatCheckedAt:null}:null})
  const TopUp=({page,billed,to})=>{window.billed=billed;return <Walk to={to}><TopUpButton {...page} view={{organization}} balance={1200} total={1700}/></Walk>}
  windows.guthabenAufladen=({page})=><TopUp page={page} billed/>
  windows.guthabenPruefen=({page})=><TopUp page={page} billed to={['Betrag prüfen']}/>
  windows.guthabenRechnungAendern=({page})=><TopUp page={page} billed to={['Betrag prüfen','Ändern']}/>
  windows.guthabenRechnungsdaten=({page})=><TopUp page={page} billed={false} to={['Betrag prüfen']}/>

  const target={domain:'wettbewerber-mit-langem-namen.example',market:{engine:'google',market:'DE',language:'de',device:'desktop',location:null}}
  const week=7*day
  const slots=many(12,(i)=>now+(i+1)*week)
  const order=(i)=>({id:id(8100+i),kind:'domainSnapshot',payer:'wallet',domain:target.domain,simulated:false,state:'complete',maximumCents:120,chargedCents:90,
    documentId:id(8200+i),documentDate:'2026-12-01',acceptedAt:now})
  const series=(i)=>({id:id(8000+i),version:1,workspaceId:id(1),selection:{kind:'domainSnapshot',...target,from:'2026-12-01',to:'2026-12-31',page:1},cadence:'weekly',
    firstAt:slots[0],slots,nextAt:slots[6],maximumRuns:12,admitted:6,state:'active',reason:null,canResume:true,host:'api.anbieter.example',simulated:false,payer:'wallet',
    rows:500,priceVersion:1,maximumCents:120,availableCents:9000,totalCents:1440,totalExternalUsd:null,validUntil:until,expiresAt:until,
    runs:slots.slice(0,6).map((scheduledAt,n)=>({scheduledAt,order:order(i*10+n)}))})
  answers.marketSeries=()=>({workspaceId:id(1),items:many(30,series),total:64})
  answers.marketOffers=()=>({workspaceId:id(1),items:[],enabled:true,purchase:{host:'api.anbieter.example',simulated:false,maxRows:2000}})
  answers.previewMarketSeries=(input)=>{
    const slots=many(input.maximumRuns,(i)=>now+(i+1)*week)
    return {...series(9),...input,rows:500,state:'quoted',admitted:0,runs:[],slots,firstAt:slots[0],nextAt:slots[0],totalCents:120*slots.length}
  }
  answers.quoteMarket=(request)=>({id:id(8300),priceVersion:1,maximumCents:120,kind:request.selection.kind,payer:'wallet',domain:target.domain,simulated:false,
    host:'api.anbieter.example',expiresAt:until,rows:500,availableCents:9000,documentId:null,pending:false,...(request.report&&{report:request.report})})
  windows.zeitplaene=()=><Pressed><MarketSeriesPanel {...target}/></Pressed>
  windows.zeitplanVerlauf=()=><Walk to={['Details und Verlauf']}><MarketSeriesPanel {...target}/></Walk>
  windows.zeitplanNeu=()=><Walk to={['Regelmäßige Domainanalyse planen']}><MarketSeriesPanel {...target}/></Walk>
  windows.zeitplanPreis=()=><Walk to={['Regelmäßige Domainanalyse planen','Termine und Preis prüfen']}><MarketSeriesPanel {...target}/></Walk>
  windows.berichtKaufen=()=><Walk to={['Preis prüfen']}><ReportOrder request={{type:'pages'}} target={target} close={nothing} done={nothing}/></Walk>

  played['/billing-report']=({month,markupBps})=>({organizationId:id(2),customer:customers[0],month,markupBps:markupBps??0,baseCents:9000,totalCents:10350,undeliveredCents:40,
    lines:many(60,(i)=>({date:month+'-'+String(i%28+1).padStart(2,'0'),service:['audit','market','visibility','agent'][i%4],basis:'platform',priceVersion:i+1,count:12,costEur:'1.50'}))})
  played['/budgets']=()=>({organizationId:id(2),revision:1,zone:null,items:[{kind:'customer',target:customers[0].id,maximumCents:10000,ceilingCents:10000,
    usedCents:0,reservedCents:0,usageReason:null,setBy:null,managers:null,canChange:true,markupBps:1500}],delegates:[]})
  windows.abrechnung=({page})=><Pressed at={1}><CustomerBilling {...page} view={{organization,customers:[customers[0]],sites:[],members:[],invitations:[]}} asOf={now}/></Pressed>

  const stored=many(25,(i)=>({workspaceId:id(1),id:id(8400+i),kind:'competitor',version:1,title:'wettbewerber-'+i+'.example · DE',updatedAt:now}))
  answers.browse=({text})=>({workspaceId:id(1),items:text?[]:stored,total:text?0:80})
  answers.document=()=>({...stored[0],body:{kind:'competitor',domain:'wettbewerber-0.example',market:'DE',note:'Notiz zum Wettbewerber. '.repeat(25)}})
  windows.domainWaehlen=()=><DomainPicker targets={[]} market="DE" add={nothing} close={nothing}/>
  windows.domainBearbeiten=()=><DomainEditor close={nothing} draft={{domain:'wettbewerber-0.example',market:'DE',record:{...stored[0],body:{kind:'competitor',domain:'wettbewerber-0.example',market:'DE',note:'Notiz. '.repeat(80)}}}}/>
  windows.linksImportieren=()=><SearchImport close={nothing} done={nothing}/>
  windows.datenImportieren=()=><MarketImport target={{kind:'domainSnapshot',...target}} from="2026-12-01" to="2026-12-31" close={nothing} saved={nothing}/>
  windows.listeWaehlen=()=><ListWindow title="In Liste speichern" line="240 Keywords" hint="Alle Keywords dieser Auswahl" action="240 speichern" track={{chosen:true,change:nothing}} send={()=>missing('send')} close={nothing}/>

  const candidate={key:'k1',phrase:'zahnarzt notdienst am wochenende in der nähe',words:7,question:'wo',sources:['autocomplete','search_console','fanout'],saved:false,opportunity:62,
    provenance:many(4,(i)=>({source:'fanout',provider:'anbieter',model:'modell-'+i,prompt:'Welche Zahnarztpraxis hat am Wochenende Notdienst '+i+'?'})),
    metrics:{volume:2400,difficulty:38,cpc:{minor:320,currency:'EUR'},competition:0.5,intent:'transactional',trend:many(12,(i)=>({month:'2026-'+String(i+1).padStart(2,'0')+'-01',volume:2000+i*50})),measuredAt:now},
    position:{position:8.2,url:'https://praxis-am-park.example/leistungen/notdienst-am-wochenende',source:'ranking'},topic:null,createdAt:now}
  const deep={...discovery,api:new Proxy({detail:()=>Promise.resolve({run:7,candidate,history:many(30,(i)=>({at:now-(30-i)*day,position:20-i/2,source:'ranking'})),
    related:many(12,(i)=>({key:'r'+i,phrase:'zahnarzt notdienst mit langem begriff '+i,question:i%2?'wo':null,volume:300+i,opportunity:40+i,via:'seed'}))})},{get:(own,name)=>own[name]??research[name]})}
  windows.keywordDetails=()=><KeywordDetail discovery={deep} run={run} candidate="k1" row={candidate} topics={undefined} move={nothing} close={nothing} buy={nothing} save={nothing} track={nothing} show={nothing}/>

  const seen={observedAt:now-day,source:'provider',depth:100,organic:8,absolute:11,url:'https://praxis-am-park.example/notdienst',features:[]}
  answers.keywordResults=()=>({workspaceId:id(1),id:id(8500),version:1,position:seen,results:{kind:'serp',source:'provider',observedAt:now-day,value:{depth:100,features:[],results:many(100,(i)=>({organic:i+1,absolute:i+3,url:'https://ergebnis-'+i+'.de/eine-seite-mit-langem-pfad/'+i,
    title:'Ein Suchergebnis mit einem ganzen Titel '+i}))}}})
  const stand=(rows)=>({date:'2026-12-30',report:{rows}})
  const saved={totals:stand([{organic:{keywords:18200,traffic:42000,trafficValueUsd:31000},paid:{keywords:120}}]),links:stand([{links:91000,domains:1200,nofollow:9000,rank:420}]),
    pages:stand(many(40,(i)=>({url:'https://praxis-am-park.example/leistungen/behandlung-mit-langem-namen-'+i,organic:{traffic:900-i}}))),rivals:stand([]),history:null,linkHistory:null}
  const analysis={sides:[{host:site.domain,own:true}],data:{hosts:[{keywords:240,top10:80}]},figures:new Map([[site.domain,saved]]),measured:true,
    timeline:{own:{points:[{sample:240,visibility:32.5,averagePosition:12.4}]},items:[]},fmt:formats('de','0.95')}
  windows.domainKennzahlen=()=><DomainDetail shared={analysis} host={site.domain} close={nothing}/>
  const evidence=<ObservedResults point={seen} row={{id:id(8500),version:1,phrase:'zahnarzt notdienst',market:'DE',language:'de',device:'desktop',location:null,topic:'Notdienst',metrics:null}}/>
  windows.suchergebnisse=()=><Pressed>{evidence}</Pressed>
  // A page inside a low window, as in the review of a purchase.
  windows.suchergebnisseImKauf=()=><Walk outside to={['Suchergebnisse']}><Dialog title="Daten abrufen" close={nothing} closeLabel="Schließen"><p>Preis geprüft</p>{evidence}</Dialog></Walk>

  const runs=many(30,(i)=>({id:id(9000+i),workspaceId:id(1),organizationId:id(2),kind:'tracking',depth:100,channel:'cloud',
    simulated:false,priceVersion:1,state:i%4?'completed':'partial',requested:100,cached:0,delivered:i%4?100:60,maximumCents:150,
    chargedCents:120,createdAt:now-i*day,finishedAt:now-i*day+60000,nextCheckAt:null,reducedUrls:false}))
  played['/orders']=()=>({workspaceId:id(1),orderId:id(9000),depth:100,items:many(100,(i)=>({id:id(9100+i),
    phrase:'zahnarzt notdienst am wochenende in der nähe '+i,state:i<40?'missing':'delivered',position:i<40?null:i%9+1,depth:100,
    measuredAt:now}))})
  windows.rankingLaeufe=()=><RunsDialog r={{scope:['test']}} close={nothing}
    measure={{orders:runs,allowed:true,busy:false,start:{},refresh:nothing,elements:null}}/>

  answers.businesses=()=>({workspaceId:id(1),searches:[],items:many(60,(i)=>({id:id(9300+i),version:1,cid:String(1000+i),placeId:null,
    name:'Zahnarztpraxis am Marktplatz '+i,address:'Marktplatz '+i+', 80331 München',position:null,tracked:false,updatedAt:now}))})
  windows.unternehmenWaehlen=()=><BusinessDialog market="DE" language="de" listings={[]} close={nothing} pick={nothing} removed={nothing}/>

  played['/spending']=()=>({organizationId:id(2),spending:{mode:'limited',maximumCents:5000},usedCents:4200,remainingCents:800,
    windowEnd:now+day,approver:{name:'Person mit einem langen Namen',role:'owner'},
    request:{requestId:id(9500),maximumCents:9000,createdAt:now-day,expiresAt:now+day}})
  windows.budgetAnfragen=()=><SpendingRequest organization={organization} needed={900} close={nothing}/>
`
