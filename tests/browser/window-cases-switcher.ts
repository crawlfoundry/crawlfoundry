// The switch between websites with one, a few, many and very many of them (window-cases.ts).
export const switcherWindows = `
  // sizes: websites per organization. here: the organization and the website on screen.
  const switcher=(first,sizes,here)=>{
    const companies=['Praxis am Park','Zahnzentrum Nord mit langem Namen und mehreren Standorten','Agentur Süd','Neue Marke']
    const organizations=sizes.map((_,o)=>({...organization,organizationId:id(first+o),name:companies[o]}))
    const sites=organizations.flatMap((org,o)=>many(sizes[o],(i)=>({...site,workspaceId:id(first*1000+o*500+i),
      organizationId:org.organizationId,organization:org.name,domain:(i%5?'standort-'+(i+1):'ein-standort-mit-sehr-langem-namen-'+(i+1))+'.praxis-'+(o+1)+'.de'})))
    const of=(o)=>sites.filter((own)=>own.organizationId===organizations[o].organizationId)
    organizations.forEach((org,o)=>{
      played['/organizations/'+org.organizationId]=()=>({organization:org,customers:[{id:id(first+50+o),name:'Dr. Berger und Partner'}],
        sites:of(o).map(({workspaceId,domain},i)=>({workspaceId,domain,customerId:i%3?null:id(first+50+o)}))})
    })
    const current=of(here[0])[here[1]]
    const visited=[current,...sites.filter((own)=>own!==current)].slice(0,3)
    return ({page,t})=>{
      Object.defineProperty(window,'sessionStorage',{configurable:true,value:{getItem:()=>visited.map((own)=>own.workspaceId).join(',')}})
      const own={...page,site:current,data:{...page.data,sites,
        directory:{operator:true,canCreate:true,organizations}}}
      return <SessionContext.Provider value={own}><PageContext.Provider value={own}>
        <Dialog title={t('switcher')} close={nothing} closeLabel={t('close')} dismissible>
          <Switcher close={nothing} create={nothing}/>
        </Dialog>
      </PageContext.Provider></SessionContext.Provider>
    }
  }
  windows.websiteWechseln1=switcher(9100,[1],[0,0])
  windows.websiteWechseln4=switcher(9200,[1,3],[0,0])
  // Room for more than the organization on screen: the one above opens as well.
  windows.websiteWechseln9=switcher(9250,[6,3],[1,2])
  windows.websiteWechseln12=switcher(9300,[5,4,3],[1,2])
  windows.websiteWechseln60=switcher(9400,[2,38,20],[1,30])
  windows.websiteWechseln400=switcher(9500,[12,380,8,0],[1,200])`
