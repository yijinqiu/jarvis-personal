// Model choices belong to this signed-in page and the currently selected thread.
export function modelPicker({$,api,account,toast}){
  const home=$('homeModel'),workSelect=$('workModel')
  let owner=null,generation=0,loading=null,models=[],ready=false,thread=null,pending=false,threadId=null
  const supported=()=>account()?.portal?.models===true
  const option=(text,value)=>{const node=document.createElement('option');node.textContent=text;node.value=value;return node}
  function fill(select,label,selected=''){
    const key=JSON.stringify([label,models])
    if(select.dataset.catalog!==key){
      select.replaceChildren(option(label,''),...models.map(model=>option(model.name+(model.isDefault?' · 默认':''),model.id)))
      select.dataset.catalog=key
    }
    select.value=models.some(model=>model.id===selected)?selected:''
  }
  function render(){
    const visible=supported()&&owner===account()?.id
    $('homeModelField').hidden=$('workModelField').hidden=!visible
    const homeValue=home.dataset.restoreModel??home.value
    fill(home,'默认模型',homeValue)
    if(ready)delete home.dataset.restoreModel
    home.dataset.ready=String(visible&&ready)
    home.disabled=!visible||!ready||$('ask').disabled
    const locked=!!thread&&(thread.canSteer||!thread.canResume&&!thread.canSend)
    fill(workSelect,thread?'沿用原模型':'默认模型',locked?'':workSelect.value)
    workSelect.disabled=!visible||!ready||pending||locked
    const hint=$('workModelHint')
    hint.hidden=!locked
    hint.textContent=locked?'桌面持有或尚未接入的会话，只支持沿用原模型。':''
    workSelect.title=locked?hint.textContent:thread?'选择本轮使用的模型，可能影响后续轮次':'仅为这个新任务选择模型'
  }
  function clear(){
    generation++;owner=null;loading=null;models=[];ready=false;thread=null;pending=false;threadId=null
    delete home.dataset.restoreModel
    home.value=workSelect.value=''
    render()
  }
  async function load(){
    const current=account()
    if(!current?.id||!supported()){clear();return}
    if(owner!==current.id){clear();owner=current.id}
    if(loading)return loading
    const call=++generation,id=owner
    ready=false;render()
    loading=(async()=>{
      try{
        const result=await api('answer',{mode:'models'})
        if(call!==generation||account()?.id!==id||!supported())return
        const unique=new Map()
        for(const item of Array.isArray(result?.models)?result.models:[]){
          if(typeof item?.id!=='string'||!item.id||item.id.length>200||unique.has(item.id))continue
          unique.set(item.id,{id:item.id,name:typeof item.name==='string'&&item.name.trim()?item.name.slice(0,120):item.id,isDefault:item.isDefault===true})
        }
        models=[...unique.values()];ready=true
      }catch{
        if(call===generation&&account()?.id===id)toast('模型列表暂时不可用，本次仍可使用默认或原模型。')
      }finally{
        if(call===generation){loading=null;render()}
      }
    })()
    return loading
  }
  function work(next=null,busy=false){
    const nextId=next?.id||''
    if(nextId!==threadId)workSelect.value=''
    threadId=nextId;thread=next;pending=!!busy
    render()
  }
  home.addEventListener('change',()=>{delete home.dataset.restoreModel})
  clear()
  return {load,work,clear}
}
