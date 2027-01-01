// Windows that list what is on record: measurements, purchases, pages, accounts and limits.
export const recordWindows = `
  import {AreaImport} from './area-import.tsx'
  import {OfferDialog} from './checks-dialogs.tsx'
  import {useBuy} from './competitors-buy.tsx'
  import {ConnectionAccounts} from './connection-accounts.tsx'
  import {StopOrders} from './dashboard-jobs.tsx'
  import {ComparisonProof} from './domains-proof.tsx'
  import {Limits} from './funds-limits.tsx'
  import {PageDialog} from './index-monitor-dialogs.tsx'
  import {MeasurementDialog} from './keyword-detail-history.tsx'
  import {HistoryDialog} from './keyword-orders-history.tsx'
  import {KnowledgeBasics} from './knowledge-basics.tsx'
  import {BundleDetails} from './order-bundle.tsx'
  import {ConflictDialog} from './rankings-pages.tsx'

  const month=(i)=>new Date(Date.UTC(2025,i,1)).toISOString().slice(0,10)
  windows.keywordMessung=()=><MeasurementDialog close={nothing} reading={{observedAt:now,source:'provider',
    value:{volume:2400,difficulty:42,intent:'commercial',cpc:{minor:240,currency:'EUR'},competition:64,
      trend:many(24,(i)=>({month:month(i),volume:1000+i*90}))}}}/>

  const path='https://praxis-am-park.example/leistungen/behandlung-mit-einem-langen-namen'
  played['/cannibalization']=()=>({workspaceId:id(1),period:{from:month(20),to:month(23)},measured:900,keywords:40,pages:2,
    share:4,switches:40,page:1,pageSize:100,total:40,items:many(40,(i)=>({id:id(9600+i),
      phrase:'zahnarzt notdienst am wochenende in der nähe '+i,position:i%9+1,depth:100,
      urls:[{url:path+'-1',position:i%9+1},{url:path+'-2',position:i%9+12}],
      switches:i%2?[{day:month(22),from:path+'-1',to:path+'-2'}]:[],
      band:[{from:month(20),to:month(21),url:path+'-1'},{from:month(21),to:month(23),url:path+'-2'}]}))})
  windows.seitenStreit=()=><ConflictDialog r={{scope:['test']}} page={path+'-1'} other={path+'-2'} close={nothing}
    query={{period:{from:month(20),to:month(23)},filter:{},baseline:'previous'}}/>

  const running=(i)=>({operationId:id(9700+i),kind:['metrics','serp','tracking'][i%3],workspaceId:id(1),organizationId:id(2),status:'queued',
    createdAt:now-i*3600000,cancellable:true,detail:{channel:'cloud',sentAt:null,maximumCents:40,supplier:'dataforseo'}})
  windows.auftraegeAbbrechen=()=><StopOrders orders={many(25,running)} close={nothing} done={nothing}/>
  windows.kaufpaket=()=><BundleDetails site={site} close={nothing} order={{...running(90),kind:'bundle',status:'partial',
    detail:{channel:'bundle',simulated:false,chargedCents:null,maximumCents:640,externalUsd:null,actualUsd:null,finishedAt:null,name:'domain',domain:'zahnzentrum-nord.example',delivered:3,ordered:16,parts:many(16,(i)=>({...running(i),
      status:i<3?'completed':'queued'}))}}}/>

  const bought=(i)=>({id:id(9800+i),workspaceId:id(1),organizationId:id(2),kind:['metrics','serp','tracking'][i%3],
    depth:i%3?100:null,channel:'selfhost',simulated:false,priceVersion:3,state:i?'completed':'partial',requested:100,cached:12,
    delivered:80,maximumCents:140,chargedCents:120,externalUsd:'1.2400',actualUsd:'1.1200',
    budget:{maximumCents:140,usedCents:120,eurPerUsd:'0.92'},createdAt:now-i*day,finishedAt:now-i*day+60000,nextCheckAt:now+day,
    reducedUrls:false,canCancel:true})
  windows.datenabrufe=()=><HistoryDialog orders={many(30,bought)} close={nothing} check={nothing} busy={false}/>

  windows.vorlageEinlesen=()=><AreaImport close={nothing} saved={nothing}/>

  windows.googleKonten=()=><ConnectionAccounts provider="gsc" owner add={nothing} close={nothing}
    accounts={many(14,(i)=>({id:id(9850+i),label:'google-konto-'+i+'@praxis-am-park.example',own:i<3,shared:true,inUse:i%2===0,createdAt:now-i*day}))}/>

  played['/knowledge/basics']=()=>({version:'1',topics:many(18,(i)=>({topic:'thema-'+i,title:'Titel und Überschriften '+i,
    summary:'Was eine Seite über ihr Thema sagt und wie eine Suchmaschine sie versteht. Dazu Länge, Reihenfolge und Beispiele.',
    ruleCount:12+i}))})
  windows.grundlagen=()=><KnowledgeBasics close={nothing}/>

  const bound=(period,unit,domain,maximum)=>({domain,unit,period,maximum,consumed:maximum/4,reserved:maximum/8})
  windows.weitereGrenzen=({page})=><Walk outside to={[page.t('fundsMoreLimits')]}><Limits {...page} bar={false} view={{organization}}
    funds={{limits:[bound('monthly','cents',null,50000),...many(18,(i)=>bound('daily',i%2?'pages':'jobs','website-'+i+'.praxis.example',800))],
      customerLimits:[]}}/></Walk>

  const domains=['praxis-am-park.example','zahnzentrum-nord.example','smile-studio.example','dental-sued.example']
  windows.domainBelege=()=><ComparisonProof index={1} anchor={0} initial="dmFound" imported={undefined} close={nothing}
    data={{domains,rows:many(60,(i)=>({phrase:'zahnarzt notdienst am wochenende '+i,prior:null,intent:'commercial',volume:300,
      latest:{observedAt:now,source:'provider',depth:100,ranks:[3+i%9,5,9,null],
        urls:domains.map((domain)=>'https://'+domain+'/leistungen/behandlung-mit-einem-langen-namen-'+i+'/'),absolute:null}}))}}/>

  played['/google-index/page']=()=>({workspaceId:id(1),canonical:path+'-1',nextAt:now+day,
    row:{id:7,path:'/leistungen/behandlung-mit-einem-langen-namen/',status:'crawled',checkedAt:now,crawledAt:now-day,clicks:40,impressions:900,move:null},
    history:many(50,(i)=>({at:now-i*day,status:i%2?'crawled':'indexed'}))})
  windows.seiteImIndex=()=><PageDialog page={7} paused={false} close={nothing}
    source={{id:id(9900),provider:'searchConsole',target:'sc-domain:praxis-am-park.example',label:'praxis-am-park.example'}}/>

  played['/checks/quote']=()=>({state:'offer',cents:90,payer:'wallet',extends:null,free:[{id:'links',rows:100,day:month(23)}],
    quote:{id:id(9950),maximumCents:90,priceVersion:1,expiresAt:now+3650*day,affordable:true,blocked:null,availableCents:2000},
    lines:many(24,(i)=>({id:['links','lostLinks','anchors','linkHistory'][i%4],rows:1000,cents:5}))})
  windows.pruefungKaufen=()=><OfferDialog title="Domain prüfen" team={organization} open={nothing} close={nothing}
    terms={{organizationId:id(2),blocked:null,mayBuy:true,payer:'wallet',simulated:false,availableCents:2000,prices:{}}}
    request={{check:{kind:'domain',domain:'zahnzentrum-nord.example',modules:[]}}}/>

  played['/account']=()=>({purchases:{quietCents:0}})
  // Eleven domains, every report open.
  const pool=many(11,(i)=>({host:i?'mitbewerber-mit-langem-namen-'+i+'.de':site.domain,label:null,own:!i,index:i,color:'#187',tone:'tone-'+i,shape:'circle'}))
  const parts=['history','totals','pages','linkTotals','linkHistory']
  const prices={workspaceId:id(1),canBuy:true,canManage:true,items:[...pool.flatMap(({host})=>parts.map((module)=>({domain:host,module,maximumCents:12}))),
    {domain:site.domain,module:'rivals',maximumCents:12},
    ...pool.slice(1).flatMap(({host})=>['gap','linkGap'].map((module)=>({domain:site.domain,module,rival:host,maximumCents:12})))]}
  function Reports(){
    const buy=useBuy({market:{market:'DE',language:'de',device:'mobile'},period:{from:'2026-01-01'},prices,sides:pool,gapDomain:site.domain,
      stored:()=>undefined,due:()=>true,done:nothing})
    return <>{buy.dialog}<button onClick={()=>buy.start(prices.items.map(({domain,module,rival})=>({domain,module,...(rival&&{rival})})))}>Laden</button></>
  }
  windows.berichteWaehlen=()=><Walk outside to={['Laden']}><Reports/></Walk>
`
