// Deterministic model boundaries only: the host router, evidence collector,
// sidecar commit, SQLite and reader run unchanged in these integration tests.
export const decision = (action='maintain', scope='project', scopeSource='default') => ({action,scope,scopeSource});
export const saveCurrent = async ({evidence}) => {
  const {text}=await evidence.read('e1');
  return {action:'save',text,tags:['fixture'],sources:[{id:'e1',quote:text}]};
};
export function adapterHost(registerMemory) {
  const events=new Map(),agents=new Map();
  registerMemory({on:(name,fn)=>events.set(name,fn),get:name=>name==='agents'?agents:undefined},
    ()=>{throw Error('unexpected passive extraction')},async rows=>rows,()=>({}),{
      classifyIntent:async()=>decision(),deliver:async()=>{},worker:saveCurrent,
    });
  return {events,attach(session){agents.set(session.id,{session,model:{current:()=>({provider:'fixture',model:'worker'})}})}};
}
