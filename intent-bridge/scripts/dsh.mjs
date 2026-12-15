import {interpret} from './core.mjs';
export const name='intent-bridge';
export function apply(ctx){
  ctx.on('agent/pre-step',async ({messages,signal},next)=>{
    const decision=await next();
    if(decision.kind!=='enter'||signal?.aborted||!messages?.length) return decision;
    // 只处理源自用户的单条纯文本，忽略工具和上下文插件注入的消息。
    const direct=m=>m.role==='user' && m.source?.kind==='user';
    const originals=messages.filter(direct);
    if(originals.length!==1) return decision;
    const original=originals[0];
    const i=decision.messages.findIndex(m=>direct(m) && m.id===original.id);
    if(i<0) return decision;
    const m=decision.messages[i];
    if(m.content.length!==1||m.content[0].type!=='text'||m.content[0].text!==original.content[0]?.text) return decision;
    const {note}=await interpret(m.content[0].text,{signal});
    if(!note || signal?.aborted) return decision;
    const out=decision.messages.slice();
    out[i]={...m, content:[...m.content,{type:'text',text:'\n\n'+note}]};
    return {...decision,messages:out};
  });
}
