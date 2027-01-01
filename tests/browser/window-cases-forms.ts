// Windows that ask for something or decide something: team, crawls, agents, closing.
export const formWindows = `
  import {useEditor} from './customers-dialog.tsx'
  import {AccountClosureCard} from './account-closure.tsx'
  import {AddAgent,ModelDialog} from './agents-dialogs.tsx'
  import {AuditAlerts} from './audit-alerts.tsx'
  import {RuleExceptions} from './audit-exceptions.tsx'
  import {ClosureDialog,PurgeDialog} from './closure-dialogs.tsx'
  import {AuditStart} from './first-audit-crawl.tsx'
  import {WatchedWindow} from './question-watch.tsx'
  import {RepositoryDialog} from './repository-dialogs.tsx'
  import {Start,useStartState} from './start.tsx'
  import {AccessTransfer} from './supplier-access.tsx'
  import {TeamDialog} from './team-dialog.tsx'
  import {AccessRequests} from './team-requests.tsx'

  const customers=many(24,(i)=>({id:id(6000+i),name:'Kundin mit einem langen Namen '+i}))
  const team={organization,customers,mail:true,invitations:[],
    sites:many(60,(i)=>({workspaceId:id(6200+i),domain:'website-mit-langem-namen-'+i+'.de',customerId:customers[i%24].id})),
    members:many(3,(i)=>({id:id(3+i),name:'Person '+i,email:'person'+i+'@example.org',role:i?'member':'owner',level:'edit',scope:'site',
      targets:i?[id(6200),id(6201)]:[],billing:false,lastActiveAt:now,spending:{mode:'limited',maximumCents:5000},spentCents:1200,canSetSpending:true}))}
  const withTeam=(page)=>({...page,view:team,change:()=>missing('change')})
  windows.teamEinladen=({page})=><TeamDialog page={withTeam(page)} intent={{action:'invite',email:'neu@example.org'}} close={nothing}/>
  windows.teamZugriff=({page})=><TeamDialog page={withTeam(page)} intent={{action:'permissions',member:team.members[1]}} close={nothing}/>
  windows.teamEntfernen=({page})=><TeamDialog page={withTeam(page)} intent={{action:'remove',member:team.members[1]}} close={nothing}/>
  const wish={requester:{id:id(4),name:'Person mit einem langen Namen',email:'person1@example.org'},reason:'Ich brauche den Zugriff, '.repeat(10),approver:'Kim Berger',
    mine:true,createdAt:now,expiresAt:until}
  const wishes=[{...wish,id:id(6300),target:{kind:'site',workspaceId:id(6210)},label:'website-mit-langem-namen-10.example',level:'edit',
    current:{level:'read',scope:'site',targets:[id(6200)],billing:false},memberRevision:1}]
  const spending=[{...wish,id:id(6301),maximumCents:20000,spending:{mode:'limited',maximumCents:5000},spentCents:4800}]
  played['/access-requests']=()=>({requests:window.asking==='access'?wishes:[]})
  played['/spending/requests']=()=>({requests:window.asking==='spending'?spending:[]})
  const Asked=({page,kind,at})=>{window.asking=kind;return <Pressed at={at}><AccessRequests page={withTeam(page)} done={nothing}/></Pressed>}
  windows.zugriffFreigeben=({page})=><Asked page={page} kind="access"/>
  windows.zugriffAblehnen=({page})=><Asked page={page} kind="access" at={1}/>
  windows.budgetFreigeben=({page})=><Asked page={page} kind="spending"/>
  windows.budgetAblehnen=({page})=><Asked page={page} kind="spending" at={1}/>

  answers.crawlStatus=()=>({workspaceId:id(1),origin:'https://praxis-am-park.example',online:true,ownerConfirmed:true,
    defaults:{pageLimit:5000,maxDepth:null,exclude:[],rendering:'off'},rendering:true})
  answers.insights=()=>({part:'tree',rows:many(12,(i)=>({folder:'/ein-bereich-mit-langem-namen-'+i+'/',pages:400-i}))})
  const Crawl=({choice})=>{
    const state=useStartState()
    React.useEffect(()=>{
      if(!choice)return
      const wait=setInterval(()=>{
        const card=document.querySelectorAll('dialog[open] input[type=radio]')[choice]
        if(card){clearInterval(wait);card.click()}
      },20)
      return ()=>clearInterval(wait)
    },[])
    return <AuditStart state={state}/>
  }
  const Offline=({page,children})=><PageContext.Provider value={{...page,site:{...site,offline:true,latest:{auditId:id(6600)}}}}><Pressed>{children}</Pressed></PageContext.Provider>
  const Confirm=()=><Start state={useStartState()}/>
  windows.crawlBestaetigen=()=><Pressed><Confirm/></Pressed>
  windows.crawlNeu=({page})=><Offline page={page}><Crawl/></Offline>
  windows.crawlBereich=({page})=><Offline page={page}><Crawl choice={1}/></Offline>
  windows.crawlDateien=({page})=><Offline page={page}><Crawl choice={2}/></Offline>

  const rule={enabled:true,recipients:'managers',triggers:['failed','cancelled','partial','schedule','findings'],severity:'error',threshold:10}
  answers.auditPreferences=()=>({workspaceId:id(1),canManage:true,notices:[],settings:{revision:1,profiles:[],alerts:rule,seriesAlerts:rule}})
  windows.crawlHinweise=()=><Pressed><AuditAlerts/></Pressed>
  played['/audit-exceptions']=()=>({workspaceId:id(1),exceptions:many(40,(i)=>({exceptionId:id(6400+i),rule:'title_missing',scope:'folder',
    path:'/ein-bereich-mit-langem-namen-'+i+'/',reason:'Diese Seiten sind mit Absicht so. '.repeat(6),expiresAt:until+90*day,createdBy:'Kim Berger',createdAt:now,updatedAt:now}))})
  windows.crawlAusnahmen=()=><Pressed><RuleExceptions rule="title_missing"/></Pressed>

  const agents={organizationId:id(2),channel:'cloud',canManage:true,environment:{kind:'crawlfoundry'},agents:[],
    models:many(40,(i)=>({provider:'anthropic',model:'modell-'+i,label:'Modell mit langem Namen '+i,available:i?true:null}))}
  windows.agentNeu=()=><AddAgent view={agents} close={nothing}/>
  windows.agentModell=()=><ModelDialog view={agents} close={nothing} agent={{agentId:id(6500),type:'writer',name:null,model:{policy:'auto'}}}/>
  windows.fragenBeobachtet=()=><WatchedWindow count={40} watched={180} limit={200} close={nothing}
    schedules={many(8,(i)=>({name:'Zeitplan mit langem Namen '+i,questions:40,perRunCents:{before:120,after:180},limitCents:2000,payer:'wallet'}))}
    left={many(3,(i)=>({reason:'Grund mit einem ganzen Satz '+i,names:many(30,(n)=>'Welche Frage steht hier '+n+'?')}))}/>

  const accounts=many(3,(i)=>({installationId:7000+i,account:'konto-'+i,state:'ready',sites:[]}))
  played['/github']=()=>({organizationId:id(2),service:'ready',canSetUp:true,canManage:true,accounts,
    projects:many(120,(i)=>({installationId:7000+i%3,repositoryId:7100+i,owner:'konto-'+i%3,repo:'projekt-mit-langem-namen-'+i,homepageHost:null,updatedAt:now-i*day})),links:[]})
  windows.projektWaehlen=()=><RepositoryDialog choosing taken close={nothing} team={organization} place={{workspaceId:id(1),organizationId:id(2),domain:'praxis-am-park.example',accessRevision:'a'.repeat(64)}}
    view={{workspaceId:id(1),revision:1,service:'ready',canSetUp:true,canManage:true,connection:null}}/>

  played['/closures/preview']=()=>({name:'Praxis am Park',sites:many(40,(i)=>'website-'+i+'.de'),audits:120,pages:90000,keywords:4000,reports:12,documents:30,links:5,tasks:80,
    schedules:6,agents:3,sentOrders:2,sentMaximumCents:400,customers:12,members:9,funds:{paidCents:4200,giftCents:500},erases:true,blocks:[],canErase:true})
  played['/account/closure']=()=>({session:'a'.repeat(64),name:'Kim Berger',accountClosed:false,accountDueAt:null,canPurge:true,organizations:[]})
  const away=(kind)=>({kind,id:id(2),name:'Praxis am Park'})
  windows.kundeArchivieren=()=><ClosureDialog org={organization} target={away('customer')} step="archive" close={nothing}/>
  windows.kundeLoeschen=()=><ClosureDialog org={organization} target={away('customer')} step="delete" close={nothing}/>
  windows.organisationLoeschen=()=><ClosureDialog org={organization} target={away('organization')} step="delete" close={nothing}/>
  windows.endgueltigLoeschen=()=><PurgeDialog org={organization} target={{...away('organization'),state:'scheduled',dueAt:until,sites:0}} close={nothing}/>
  played['/team']=()=>({...team,mail:true,invitations:[]})
  windows.kontoLoeschen=({page})=><SessionContext.Provider value={{...page,data:{...page.data,directory:{...page.data.directory,operator:false}}}}>
    <Pressed><AccountClosureCard email="kim@example.org"/></Pressed></SessionContext.Provider>
  windows.zugangUebergeben=()=><Dialog title="Connect · DataForSEO" closeLabel="Schließen" close={nothing}><AccessTransfer channel="connect" supplier="dataforseo"/></Dialog>
  // Another client for a website, with everybody whose access changes.
  function Assign({page}){
    const website={site:{...site,modules:['reports'],receivedAudits:true},customer:{id:id(700),name:'Kundin mit einem langen Namen'}}
    const view={organization,customers:[website.customer,{id:id(701),name:'Anderer Kunde mit langem Namen'}],
      sites:[{workspaceId:id(1),domain:site.domain,customerId:id(700)}]}
    const row=team.members[0]
    played['/team']=()=>({...view,mail:true,invitations:[],members:[row,...many(30,(i)=>({...row,id:id(710+i),name:'Person mit einem langen Namen '+i,
      email:'person'+i+'@example.org',role:'member',scope:'customer',level:i%5?'edit':'customer',targets:[id(i%2?700:701)]}))]})
    const editor=useEditor({...page,view,data:{...page.data,identity:{...page.data.identity,subject:row.id}}},[website],nothing)
    React.useEffect(()=>editor.open({action:'assign',website,targetId:id(701)}),[])
    return editor.dialog
  }
  windows.kundeZuordnen=({page})=><Assign page={page}/>
`
