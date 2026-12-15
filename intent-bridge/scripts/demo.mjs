// 只访问回环，用固定例子检查请求和响应路径，不对结果质量做承诺。
import {createServer} from 'node:http';
import {once} from 'node:events';
import {interpret} from './core.mjs';

export async function demo(){
  const prompt='这个通行证后面太肝了，帮我看看，免费档别动，先别改表。';
  const reply={intent:'分析通行证后半段的任务负担，先给出判断。',constraints:['免费档别动','先别改表'],question:'主要是每天耗时长，还是按当前进度无法满级？'};
  const server=createServer(async(req,res)=>{
    for await (const chunk of req) { /* 读取测试请求，不写入日志 */ }
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(reply)}}]}));
  });
  delete process.env.INTENT_BRIDGE_KEY;
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  try{
    const config={endpoint:'http://127.0.0.1:'+server.address().port+'/v1/chat/completions',model:'fixed-example',timeoutMs:3000};
    const {note,status}=await interpret(prompt,{config});
    if(!note)throw Error('本地演示未成功 '+status);
    const fields=JSON.parse(note.split('\n')[1]);
    console.log('离线演示 · 固定模拟回答，未调用真实模型。\n');
    console.log('你输入的原话\n'+prompt);
    console.log('\n主助手还会收到一段补充信息');
    console.log('  可能的意图  '+fields.可能的意图);
    console.log('  原文限制    '+fields.原文限制.join('、'));
    console.log('  待核对      '+fields.待核对);
    console.log('\n本次只演示转译过程，没有发给主助手。双击 start.cmd 或执行 node run.mjs chat 可连续输入。');
  } finally {server.close();server.closeAllConnections();}
}
