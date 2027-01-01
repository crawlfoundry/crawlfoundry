// The windows of the long tables: their conditions, their saved views and one ranking in detail.
export const filterWindows = `
  import {TableFilters} from '@crawlfoundry/ui'
  import {filterPages} from './paged.tsx'
  import {RankingDetail} from './rankings-detail.tsx'
  import {filterText} from './rankings-table.tsx'

  const options=(count,name)=>many(count,(i)=>({value:name+i,label:name+' '+(i+1),count:900-i*7}))
  const text=(id,label)=>({id,label,kind:'text'})
  const range=(id,label,more)=>({id,label,kind:'range',min:0,...more})
  const choice=(id,label,options,more)=>({id,label,kind:'choice',options,...more})
  const steps=many(24,(i)=>i*100)
  // The button opens the window, by its text or by its name.
  function Filters({page,press,...table}){
    return <Walk outside to={[press]}><TableFilters pages={filterPages} quick={[]} quickValue="" quickChange={nothing}
      values={{}} change={nothing} text={{...filterText(page.t,String),clear:'Leeren'}} {...table}/></Walk>
  }
  windows.filterRankings=({page})=><Filters page={page} press={page.t('rkFilter')} fields={[
    text('phrase','Keyword'),text('url','Rankende URL'),range('position','Position'),range('volume','Suchvolumen'),
    range('change','Änderung'),choice('state','Zustand',options(4,'Zustand')),choice('flag','Auffällig',options(6,'Grund')),
    choice('measurement','Messung',options(4,'Stand')),choice('place','Ort',options(40,'Stadt')),
    choice('tag','Listen',options(25,'Liste')),choice('topic','Thema',options(30,'Thema'))]}/>
  windows.filterRecherche=({page})=><Filters page={page} press={page.t('rkFilter')} wide fields={[
    {...text('phrase','Keyword'),ops:['contains','excludes','starts','exact']},range('volume','Suchvolumen'),
    range('difficulty','Schwierigkeit'),range('cpc','Klickpreis',{unit:'€'}),range('trend','Trend im Jahr',{unit:'%'}),
    range('words','Wörter'),choice('intent','Suchabsicht',options(4,'Absicht'),{chips:true}),
    choice('source','Herkunft',options(9,'Herkunft'),{chips:true}),choice('topic','Thema',options(60,'Behandlung'),{chips:true}),
    choice('order','Kauf',options(12,'Kauf'),{chips:true,multiple:false})]}/>
  windows.filterBibliothek=({page})=><Filters page={page} press={page.t('rkFilter')}
    panes={{total:12,spread:undefined,watch:nothing}} fields={[
    choice('serp','Suchergebnis',options(24,'Element'),{find:'Element suchen'}),range('position','Position',{steps}),
    range('volume','Volumen',{steps}),range('potential','Potenzial',{steps}),range('aiRequests','KI-Anfragen',{steps}),
    range('difficulty','Schwierigkeit',{steps}),choice('currency','Währung',options(3,'Währung')),range('cpc','CPC',{steps}),
    range('competition','Wettbewerb',{steps}),range('momentum','Entwicklung',{steps}),choice('question','Frage',options(2,'Frage')),
    choice('intent','Suchabsicht',options(4,'Absicht')),choice('priority','Priorität',options(3,'Stufe')),
    choice('topic','Thema',options(40,'Thema'),{find:'Thema suchen'}),choice('supplier','Quelle',options(3,'Quelle'))]}/>
  windows.ansichten=({page})=><Filters page={page} press={page.t('rkViews')} fields={[]}
    views={{items:many(30,(i)=>({id:'a'+i,name:'Ansicht mit einem etwas längeren Namen '+(i+1)})),apply:nothing,save:nothing,remove:nothing}}/>

  const own='https://praxis-am-park.example/leistungen/behandlung-mit-einem-langen-namen-'
  const rival=(i)=>'wettbewerber-mit-langem-namen-'+i+'.example'
  const placed=(i)=>({id:id(9900+i),version:1,phrase:'zahnarzt notdienst am wochenende in der nähe',market:'DE',language:'de',
    device:'mobile',location:'Berlin',topic:null,lists:[],tracked:true,measuredAt:now,position:4,depth:100,measurement:'measured',
    url:own+'2',targetPage:null,targetMismatch:false,baseline:{measuredAt:now-30*day,position:9,depth:100,url:own+'1'},
    status:'up',change:5,flags:[],features:{types:['organic','local_pack','people_also_ask'],own:['organic']},volume:2400,
    cpc:{minor:240,currency:'EUR'},estimatedClicks:120,searchConsole:{clicks:140,impressions:5200}})
  const daily=(i)=>new Date(now-(89-i)*day).toISOString().slice(0,10)
  const history={workspaceId:id(1),keyword:placed(0),period:{from:daily(0),to:daily(89)},urlChanges:[],
    points:many(90,(i)=>({day:daily(i),measuredAt:now-(89-i)*day,position:i%9+3,depth:100,url:own+(i>>5),
      features:{types:[],own:[]},results:100,top10:many(10,(n)=>({position:n+1,host:n===3?'praxis-am-park.example':rival(n),
        url:n===3?own+(i>>5):'https://'+rival(n)+'/notdienst-am-wochenende/',own:n===3}))})),
    competitors:many(8,(n)=>({host:rival(n),fixed:n<3,points:many(90,(i)=>({day:daily(i),position:(i+n)%12+1}))})),
    urls:many(4,(i)=>({url:own+i,days:20,first:daily(i),last:daily(89),best:3}))}
  answers.keyword=()=>({entry:{metrics:null},results:null})
  const Detail=(more)=><RankingDetail r={{scope:['test'],range:'3m',period:history.period,api:{history:async()=>history}}}
    row={{...placed(3),...more}} count={50} index={3} move={nothing} close={nothing} measure={nothing} price={3} untrack={nothing}/>
  windows.rankingDetail=()=><Detail/>
  windows.rankingZweifel=()=><Detail doubt={{state:'shallow',observedAt:now,depth:30,searched:{kind:'replaced',phrase:'zahnarzt notdienst berlin'}}}/>
`
