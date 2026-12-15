import {interpret} from './core.mjs';

// 只向标准输出写宿主约定的 JSON。钩子失败时不拦截原消息。
async function main(){
  const host=process.argv[2];
  const event=({codex:'UserPromptSubmit',claude:'UserPromptSubmit',gemini:'BeforeAgent',portable:'UserPromptSubmit'})[host];
  if(!event) return {};
  let data=''; process.stdin.setEncoding('utf8');
  for await(const part of process.stdin) {data+=part; if(data.length>2_000_000) return {};}
  const input=JSON.parse(data);
  if(input.hook_event_name!==event) return {};
  const {note}=await interpret(input.prompt);
  if(!note) return {};
  if(host==='portable') return {additional_context:note};
  return {hookSpecificOutput:{hookEventName:event,additionalContext:note}};
}
process.stdout.write(JSON.stringify(await main().catch(()=>({})))+'\n');
