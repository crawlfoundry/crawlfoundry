// Windows of the keyword database and of the lists behind a number.
export const keywordWindows = `
  import {AdoptionBar,KeywordWindow,WindowList,useAdoption,useKeptChoice} from './keyword-window.tsx'
  import {pickColumn} from './domain-view-parts.tsx'
  import {Measure} from './keyword-dialogs.tsx'
  import {ColumnsDialog} from './keyword-library-columns.tsx'
  import {ListDialog} from './keyword-lists-dialogs.tsx'
  import {ListWindow} from './keyword-list-window.tsx'
  import {TrendWindow} from './search-trends-window.tsx'

  const place={market:'DE',language:'de',device:'desktop',engine:'google',location:null}
  answers.keywordLists=()=>({workspaceId:id(1),lists:many(40,(i)=>({id:id(700+i),name:'Liste mit einem Namen '+i,mode:'manual',
    count:i*7,color:'teal',icon:'list',rules:null,version:1,createdAt:now,updatedAt:now}))})
  answers.lookupKeywords=(input)=>({workspaceId:id(1),ids:input.phrases.map(()=>null)})
  function Ranked({t,picked}){
    const state=useAdoption(place)
    const chosen=useKeptChoice('position')
    const rows=many(130,(i)=>({phrase:'zahnarzt in der nähe mit notdienst '+i,position:1+i%40,volume:9000-i*50}))
    const [first]=React.useState(()=>picked)
    React.useEffect(()=>{if(first)chosen.replace(rows.slice(0,3).map((row)=>row.phrase))},[first])
    return <KeywordWindow title="Position 4–10 · 130" view="position" close={nothing} state={{...state,allowed:true}}>
      <WindowList id="position" caption="Position 4–10" rows={rows} fallback="-volume" chosen={chosen}
        columns={(keys)=>[pickColumn(t,chosen,keys,(r)=>r.phrase,(r)=>r.phrase),
          {id:'phrase',title:'Keyword',sort:(r)=>r.phrase,display:(r)=>r.phrase},
          {id:'position',title:'Position',numeric:true,sort:(r)=>r.position,display:(r)=>r.position},
          {id:'volume',title:'Suchen im Monat',numeric:true,sort:(r)=>r.volume,display:(r)=>r.volume.toLocaleString('de-DE')}]}
        identify={(r)=>r.phrase} text={(r)=>r.phrase} chooseAll={(count)=>'Alle '+count} empty="Leer"
        bar={(all)=><AdoptionBar state={{...state,allowed:true}} phrases={chosen.chosen} chosen={chosen} extra={all}/>}/>
    </KeywordWindow>
  }
  windows.keywordFenster=({t})=><Ranked t={t}/>
  windows.keywordFensterAuswahl=({t})=><Ranked t={t} picked/>

  const keyword={...place,id:id(20),version:1,phrase:'zahnarzt notdienst',normalized:'zahnarzt notdienst',tracked:true,metrics:null,position:null,previous:null}
  windows.messungEintragen=()=><Measure entry={keyword} kind="metrics" close={nothing} done={nothing}/>
  windows.rankingsEintragen=()=><Measure entry={keyword} kind="serp" close={nothing} done={nothing}/>

  const all=['intent','volume','change','trend','difficulty','cpc','competition','potential','position','movement','url','status','tags','lists']
  const views=many(24,(i)=>({id:id(800+i),name:'Ansicht für das Team '+i,state:{visible:all},version:1}))
  windows.spalten=()=><ColumnsDialog columns={all} views={views} active="Ansicht für das Team 3" canEdit close={nothing}
    apply={nothing} save={nothing} remove={nothing}/>

  const labels=many(60,(i)=>'Schlagwort '+i)
  const rules={match:'all',conditions:[
    {field:'phrase',operator:'contains',value:'notdienst'},
    {field:'tag',operator:'in',values:labels.slice(0,4)},
    {field:'intent',operator:'in',values:['informational']},
    ...many(9,()=>({field:'volume',operator:'gte',value:100}))]}
  answers.previewKeywordList=()=>({workspaceId:id(1),count:240,
    figures:{withVolume:200,volume:90000,difficulty:30,topTen:12},
    items:many(10,(i)=>({id:id(830+i),phrase:'zahnarzt notdienst am wochenende '+i,volume:900-i,difficulty:20+i}))})
  windows.listeRegeln=()=><ListDialog tags={labels} close={nothing} changed={nothing} start={{mode:'smart',name:'Notdienst',rules}}/>
  windows.listeAnlegen=()=><ListDialog tags={labels} close={nothing} changed={nothing}/>
  windows.aufListeSpeichern=()=><ListWindow title="Auf eine Liste speichern" line="120 Keywords" hint="Aus der Recherche" action="120 speichern"
    track={{chosen:false,change:nothing}} close={nothing} send={()=>Promise.resolve({leave:nothing,left:'2 Keywords fehlen, weil sie zu lang sind.'})}/>

  const months=many(90,(i)=>new Date(Date.UTC(2019,6+i,1)).toISOString().slice(0,7))
  const trend={id:id(30),phrase:'zahnbleaching vor weihnachten',market:'DE',language:'de',at:now,average:1900,yearChange:12,
    season:'strong',strong:[11,12],advice:'prepare',soon:true,prepareFrom:'2026-09',onlineBy:'2026-10',startsIn:'2026-11',peaksIn:'2026-12',
    plan:[],index:[80,70,70,80,90,90,90,100,110,130,140,150],keywordId:null}
  played['/trends/']=()=>({...trend,months:months.map((month,i)=>({month,volume:1000+200*(i%12)}))})
  windows.suchtrend=()=><TrendWindow row={trend} close={nothing}/>
`
