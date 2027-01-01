// Windows around one long list.
export const listWindows = `
  import {Reviews} from './business-reviews.tsx'
  import {ChangeDialog,ReportDialog} from './change-report-dialogs.tsx'
  import {KeywordList,LandingPages} from './domains-detail.tsx'
  import {ChooseGoals} from './goals-choice.tsx'
  import {GoalFlow} from './goals-flow.tsx'
  import {TagsDialog} from './keyword-library-tags.tsx'
  import {Details} from './order-attention.tsx'
  import {RefreshDialog} from './report-refresh.tsx'
  import {ComparisonWindow} from './site-comparison-window.tsx'
  import {comparedSite} from '@crawlfoundry/contracts/site-comparison'
  import {Result} from './trash.tsx'
  import {Spellings} from './visibility-spellings.tsx'
  import {AssignQuestions,JoinTopics} from './visibility-topics-dialogs.tsx'

  const changed=many(30,(i)=>({path:'/leistungen/behandlung-mit-einem-langen-namen-'+i+'/',checkable:true,
    report:i%3?null:{at:now-day,state:'failed',reason:'busy'},
    google:i%4?null:{status:'crawled',checkedAt:now,crawledAt:now-day,fetched:false}}))
  const change={id:id(10),liveAt:now-3*day,report:'open',reportedAt:null,google:'waiting',arrivedAt:null,
    counts:{pages:30,open:20,fetched:3,notIndexed:2},
    impact:{state:'running',days:4,before:12,after:14,change:0.16},pages:changed}
  answers.indexNow=()=>({workspaceId:id(1),mayRun:true,key:'ab'.repeat(16),host:null,
    checkedAt:null,reason:null,used:0,limit:10000,last:null})
  windows.seitenMelden=()=><ReportDialog changes={[change]} close={nothing} say={nothing}/>
  windows.aenderung=()=><ChangeDialog change={change} title="Texte der Leistungen erneuert" connected mayCheck
    google={{busy:[],pending:false,check:nothing,problem:null}} report={nothing} close={nothing}/>

  const compared=many(60,(i)=>({id:id(100+i),phrase:'zahnarzt in der nähe mit notdienst '+i,version:1,tracked:false,
    volume:320,latest:{observedAt:now,source:'dataforseo',depth:100,ranks:[3,5,9,12,22,40],urls:null,absolute:null},prior:null}))
  windows.keywordsAufListe=()=><KeywordList rows={compared} close={nothing}/>

  answers.goalEvents=()=>({workspaceId:id(1),canManage:true,period:null,events:many(60,(i)=>({event:'kontakt_formular_'+i,
    label:null,ownLabel:null,counts:i<5,ownCounts:null,marked:i<5,once:false,count:900-i,before:800}))})
  windows.zieleWaehlen=()=><ChooseGoals span={30} close={nothing} saved={nothing}/>

  const entries=many(25,(i)=>({path:i===24?null:'/leistungen/behandlung-mit-einem-langen-namen-'+i+'/',visits:900-i*30,goals:40-i,
    rate:0.04,purchases:0,revenue:null}))
  const report={channels:[],pages:entries,flow:entries.slice(-3).map((row)=>({...row,from:[]})),currency:null,
    sells:{purchases:true,revenue:false}}
  windows.einstiegsseiten=()=><Walk outside to={['Weitere Seiten']}><GoalFlow report={report} measure="goals" channel={null} show={nothing}/></Walk>

  // The longest review a window has to show, and an answer that is being written.
  const review={id:id(500),at:now-day,rating:2,text:'Der Termin am Wochenende war schnell vereinbart, die Wartezeit dagegen sehr lang. '.repeat(24),
    answer:null,answeredAt:null}
  played['/reviews/'+review.id+'/answer']=()=>({text:null,open:false,offer:{maximumCents:4,payer:'balance',short:false},missing:null})
  played['/evaluations/reviews']=()=>({total:1,rows:[review]})
  windows.rezension=()=><Walk outside to={['Antworten']}><Reviews chosen={{id:id(501),ours:true,key:'c123',name:'Praxis am Park mit einem langen Namen',
    reviews:{stored:1,unanswered:1,critical:1,low:1}}} change={nothing} load={nothing}/></Walk>

  const tags=many(40,(i)=>({id:id(200+i),name:'Schlagwort '+i,color:['blue','green','amber','rose'][i%4],count:i*3}))
  windows.schlagwoerter=()=><TagsDialog tags={tags} canEdit close={nothing} done={nothing}/>

  const phrases=many(100,(i)=>'zahnarzt notdienst '+i)
  played['/keywords/quotes']=({kind,depth,targets})=>({id:crypto.randomUUID(),workspaceId:id(1),organizationId:id(2),kind,depth,channel:'selfhost',simulated:false,
    priceVersion:1,maximumCents:0,externalUsd:'0.4',createdAt:now,expiresAt:now+365*day,fresh:true,items:targets.map((target)=>({...target,measuredAt:null,unit:target.id})),
    breakdown:{request:'0.02',lookup:'0'},availability:{checkedAt:now,budget:{maximumCents:40,eurPerUsd:'0.95'},availableCents:900,giftCents:null,reason:null}})
  windows.offeneMessungen=()=><Details close={nothing} group={{cause:'rankings',reports:[],crawls:[],open:4,running:0,done:0,
    charged:null,rankings:many(4,(i)=>({workspaceId:id(1),at:now-i*day,state:'open',phrases,
      request:{market:'DE',language:'de',device:'desktop',kind:'tracking',depth:100,fresh:true,targets:many(20,(n)=>({id:id(20000+i*100+n),version:1}))}}))}}/>

  const reports=many(24,(i)=>({provider:'gsc',to:'2026-12-30',request:{feature:'googleSearch',key:'k'+i,fetchedAt:now-day},
    site:{...site,workspaceId:id(300+i),domain:'website-'+i+'.example.org'}}))
  windows.datenstaende=({page})=><RefreshDialog page={page} targets={reports} close={nothing}/>

  const facts=(i)=>({ms:300+i*90,bytes:90000+i*20000,scripts:12,styles:4,images:20+i,missingAlt:i,titles:1,descriptions:i%2,
    headings:1,structured:2,noindex:false,rules:['response_slow','description_missing','alt_missing'].slice(0,i%4)})
  const hosts=['praxis-am-park.example',...many(10,(i)=>'wettbewerber-'+i+'.de')]
  const sides=hosts.map((host,at)=>{
    const list=many(10,(i)=>({url:'https://'+host+'/leistungen/behandlung-'+i+'/',source:i?'link':'home',state:'read',
      reason:null,status:null,facts:facts(i)}))
    return {...comparedSite({host,own:at===0},list),list,side:{host,label:null,own:!at,index:at,color:'#456',tone:'tone-'+at}}
  })
  windows.seitenvergleich=()=><ComparisonWindow rows={sides} first={hosts[0]} close={nothing}/>

  const binned=many(30,(i)=>({id:id(400+i),kind:'keywords.tag',label:'Schlagwort '+i}))
  windows.papierkorbErgebnis=()=><Result rows={binned} busy={false} problem={null} close={nothing} back={nothing}
    items={binned.map((row,i)=>({id:row.id,needs:null,error:i%3?null:'duplicate'}))}/>

  const brands=many(20,(i)=>'Praxis am Park Variante '+i)
  answers.ownBrand=()=>({workspaceId:id(1),domain:'praxis-am-park.example',names:brands,excludes:brands.map((n)=>n+' Hof'),version:1,
    updatedAt:now,brands:many(8,(i)=>({brand:'Parkpraxis '+i,questions:i+1,known:false})),waiting:0})
  answers.rivalNames=()=>({workspaceId:id(1),confirmed:[],items:many(24,(i)=>({id:id(500+i),version:1,
    domain:'wettbewerber-mit-langem-namen-'+i+'.de',names:many(i%2?21:3,(n)=>'Zahnzentrum Nord '+i+' '+n),market:'DE'}))})
  windows.schreibweisenMarke=()=><Spellings tab="own" change={nothing} data={{reason:null,offer:null}} close={nothing} done={nothing}/>
  windows.schreibweisenWettbewerber=()=><Spellings tab="rivals" change={nothing} data={{reason:null,offer:null}} close={nothing} done={nothing}/>

  const topics=many(40,(i)=>({topic:'Thema '+i,questions:i===20?90:i,important:false}))
  windows.themenZusammenlegen=()=><JoinTopics topics={topics} pending={false} problem={null} join={nothing} close={nothing}/>
  answers.measuredQuestions=({page,size})=>({workspaceId:id(1),total:47,page,size,assistants:[],counts:{},track:null,
    rows:many(Math.min(size,47-(page-1)*size),(i)=>({prompt:id(600+page*100+i),version:1,topic:i%2?'Zahnersatz':null,
      question:'Welche Zahnarztpraxis in der Nähe hat am Wochenende Notdienst und nimmt neue Patienten auf, Frage '+page+'-'+i+'?'}))})
  windows.fragenZuordnen=()=><AssignQuestions names={topics} close={nothing} done={nothing}/>
`
