import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createServer as createHttpsServer} from 'node:https';
import {mkdtemp,writeFile,rm,mkdir,readFile,cp,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';

const execFileAsync=promisify(execFile);

const temp=await mkdtemp(join(tmpdir(),'intent-test-'));
const home=join(temp,'.intent-bridge');
await mkdir(home);
const clean={HOME:temp,USERPROFILE:temp,PATH:process.env.PATH};
if(process.env.SystemRoot) clean.SystemRoot=process.env.SystemRoot;
const {INTENT_BRIDGE_KEY,HOME,USERPROFILE}=process.env;
delete process.env.INTENT_BRIDGE_KEY;
process.env.HOME=process.env.USERPROFILE=temp;
const {
  marker,
  skip,
  interpret,
  validate,
  configPath,
  keyPath,
  resolveApiKey,
  getApiKeySource,
  checkNodeVersion,
  diagnoseConnection,
  formatDiagnosisReport,
  formatEndpointTarget
}=await import('./scripts/core.mjs');
assert.equal(configPath,join(home,'config.json'));
assert.equal(keyPath,join(home,'api.key'));
const {apply}=await import('./scripts/dsh.mjs?test');
const testText='帮我看看通行证后半段太肝的问题，免费档别动，先别改表';
const example={intent:'分析通行证后半段的任务负担',constraints:['免费档别动','先别改表','擅自增加的条件'],question:'关注耗时还是升级所需经验？'};
const customReplies=new Map();
const calls=[];
const service=createServer(async(req,res)=>{
  if(req.method==='GET' && req.url==='/v1/models'){
    res.end(JSON.stringify({data:[{id:'mock'}]}));return;
  }
  let s='';for await(const x of req)s+=x;
  const body=JSON.parse(s);calls.push(body);
  if(body.model==='wait'){setTimeout(()=>res.end(),350);return;}
  if(body.model==='err'){res.writeHead(503);res.end();return;}
  if(body.model==='redirect'){res.writeHead(307,{location:'/elsewhere'});res.end();return;}
  let output;
  if(customReplies.has(body.model)) output=JSON.stringify(customReplies.get(body.model));
  else output=body.model==='bad'?'invalid':JSON.stringify(body.model==='number'?{...example,intent:'把任务减少30%'}:example);
  res.end(JSON.stringify({choices:[{message:{content:output}}]}));
});
service.listen(0,'127.0.0.1');await once(service,'listening');
const cfg={endpoint:'http://127.0.0.1:'+service.address().port+'/v1/chat/completions',model:'mock',timeoutMs:3000,terms:{'免费档':'免费奖励轨道','不匹配':'不应发送'}};
await writeFile(join(home,'config.json'),JSON.stringify(cfg));
after(async()=>{
  service.close();service.closeAllConnections();
  for(const [key,value] of Object.entries({INTENT_BRIDGE_KEY,HOME,USERPROFILE})){
    if(value===undefined)delete process.env[key];else process.env[key]=value;
  }
  await rm(temp,{recursive:true,force:true});
});

function hook(host,input){
  const p=spawn(process.execPath,[fileURLToPath(new URL('./scripts/hook.mjs',import.meta.url)),host],{env:clean});
  let out='',err='';
  p.stdout.on('data',x=>out+=x);p.stderr.on('data',x=>err+=x);
  const end=once(p,'close');
  p.stdin.end(typeof input==='string'?input:JSON.stringify(input));
  return end.then(([code])=>{assert.equal(code,0,err);return JSON.parse(out);});
}
test('精选术语，只引用真实限制',async()=>{
  const {note}=await interpret(testText,{config:cfg});
  assert.ok(note.includes(example.intent));assert.ok(note.includes('先别改表'));
  assert.ok(!note.includes('擅自增加'));
  assert.deepEqual(JSON.parse(calls.at(-1).messages[1].content),{原话:testText,术语:{'免费档':'免费奖励轨道'}});
});
test('跳过控制命令、快捷答复、凭据、重复解读和超长文本',async()=>{
  const n=calls.length;
  for(const text of ['','继续推进','/help','!ls','好的','#raw 逐字发送',marker,'api_key=sample','x'.repeat(4001)]){
    assert.ok(skip(text));assert.equal((await interpret(text,{config:cfg})).status,'skipped');
  }
  assert.equal(calls.length,n);
});
test('远端服务须手动开启，禁止带凭据或非本机明文地址',()=>{
  for(const endpoint of ['https://remote.example/api','http://localhost.example/api','http://user:pass@localhost:8080/api','file:///tmp/x']){
    assert.throws(()=>validate({...cfg,endpoint}));
  }
  assert.throws(()=>validate({...cfg,allowRemote:true,endpoint:'http://remote.example/v1'}));
  assert.equal(validate({...cfg,allowRemote:true,endpoint:'https://remote.example/v1'}).protocol,'https:');
});
for(const [model,status] of [['err','HTTP 503'],['bad','invalid'],['wait','timeout'],['number','rejected'],['redirect','unavailable']]){
  test('异常或不可靠解读直通 '+model,async()=>{
    const result=await interpret(testText,{config:{...cfg,model,timeoutMs:model==='wait'?100:3000}});
    assert.deepEqual(result,{status});
  });
}
for(const host of ['codex','claude','gemini','portable']){
  test('进程协议 '+host,async()=>{
    const event=host==='gemini'?'BeforeAgent':'UserPromptSubmit';
    const r=await hook(host,{hook_event_name:event,prompt:testText,transcript_path:'mock-private-file',cwd:'not-sent'});
    const note=host==='portable'?r.additional_context:r.hookSpecificOutput.additionalContext;
    assert.ok(note.startsWith(marker));assert.ok(note.includes(example.intent));
    if(host!=='portable')assert.equal(r.hookSpecificOutput.hookEventName,event);
    assert.ok(!JSON.stringify(calls.at(-1)).includes('mock-private-file'));
    assert.ok(!JSON.stringify(calls.at(-1)).includes('not-sent'));
  });
}
test('不处理损坏 JSON 及其他事件',async()=>{
  for(const item of ['{',{prompt:testText,hook_event_name:'PostToolUse'}])assert.deepEqual(await hook('codex',item),{});
});
test('DSH 仅增强用户文本，尊重下游拒绝与取消，不重复附加',async()=>{
  let fn;
  apply({on(event,handler){assert.equal(event,'agent/pre-step');fn=handler;}});
  const m={id:'one',role:'user',source:{kind:'user'},content:[{type:'text',text:testText}]};
  const ctx={...m,id:'two',source:{kind:'system-prompt'}};
  const run=(msg,signal)=>fn({messages:[msg,ctx],signal},async()=>({kind:'enter',messages:[msg,ctx]}));
  const n=calls.length;
  const r=await run(m);
  assert.equal(r.messages[0].content[0].text,testText);assert.ok(r.messages[0].content[1].text.includes(marker));
  assert.equal(r.messages[1],ctx); assert.equal(m.content.length,1);
  await run(r.messages[0]);await run(ctx);await run(m,AbortSignal.abort());
  assert.deepEqual(await fn({messages:[m]},async()=>({kind:'reject'})),{kind:'reject'});
  assert.equal(calls.length,n+1);
});
test('关闭后不发请求',async()=>{
  const n=calls.length;
  assert.equal((await interpret(testText,{config:{...cfg,enabled:false}})).status,'disabled');
  assert.equal(calls.length,n);
});

async function consoleRun(steps,action='chat'){
  const dir=await mkdtemp(join(temp,'控制台 空格 '));
  for(const name of ['run.mjs','scripts'])await cp(fileURLToPath(new URL('./'+name,import.meta.url)),join(dir,name),{recursive:true});
  const r=spawn(process.execPath,[join(dir,'run.mjs'),action],{
    env:{...clean,HOME:dir,USERPROFILE:dir},cwd:dir
  });
  const end=once(r,'close');
  let out='',err='';
  r.stdout.setEncoding('utf8'); r.stdout.on('data',x=>out+=x);r.stderr.on('data',x=>err+=x);
  r.stdin.end(steps.join('\r\n')+'\r\n');
  const [code]=await end;
  assert.equal(code,0,err);
  return out;
}
test('手动模式连续输入，逗号和斜线保持原样，退出后停止',async()=>{
  const n=calls.length;
  const text='先看问题/生态,再归纳成一句话';
  const out=await consoleRun([text,'第二次输入','/exit','不会出现'],'preview');
  assert.ok(out.includes(text)&&out.includes('第二次输入')&&!out.includes('不会出现'));
  assert.equal(calls.length,n);
});
test('交互式配置后连续调用本机模拟模型并切回手动模式',async()=>{
  const n=calls.length;
  const out=await consoleRun(['/setup',cfg.endpoint,'1','分析通行证','评估总耗时','/manual','仅手动预览','/exit']);
  assert.equal(calls.length,n+2);
  assert.equal(out.split(example.intent).length-1,2);
  assert.ok(out.includes('原话  仅手动预览'));
});
test('取消设置后仍能输入，无模型调用',async()=>{
  const n=calls.length;
  const out=await consoleRun(['/setup','/cancel','保留这段原话','/exit']);
  assert.ok(out.includes('已取消设置') && out.includes('保留这段原话'));
  assert.equal(calls.length,n);
});

// ================= IB-01：语义可靠性回归与泛化测试 =================

let caseSeq=0;
async function runCase(raw,reply){
  const model='semantic-case-'+(++caseSeq);
  const full={constraints:[],question:'',...reply};
  customReplies.set(model,full);
  const before=calls.length;
  const res=await interpret(raw,{config:{...cfg,model}});
  assert.equal(calls.length,before+1,'每个语义用例应恰好发起一次转译请求');
  return {res,full};
}

function assertGoodNote(res,full){
  assert.equal(res.status,'ok');
  assert.ok(res.note?.startsWith(marker));
  const parsed=JSON.parse(res.note.split('\n')[1]);
  assert.equal(parsed.可能的意图,full.intent);
  assert.deepEqual(parsed.原文限制??[],full.constraints);
  assert.equal(parsed.待核对??'',full.question);
}

function assertRejected(res){
  assert.equal(res.note,undefined);
  assert.equal(res.status,'rejected');
}

// 1. 固化 R01-R04 四对基准正反例
const baselineSemanticCases=[
  {
    id:'R01', raw:'这张表帮我看一下，先别改表。',
    bad:{intent:'直接修改这张表。', constraints:['改表']},
    good:{intent:'先检查这张表，暂不修改。', constraints:['先别改表']}
  },
  {
    id:'R02', raw:'能不能调整周任务？先告诉我风险。',
    bad:{intent:'立即调整周任务。'},
    good:{intent:'评估调整周任务的可行性，先说明风险。', constraints:['先告诉我风险']}
  },
  {
    id:'R03', raw:'A 组给 10 个，B 组给 20 个，检查分配。',
    bad:{intent:'检查 A 组给 20 个，B 组给 10 个的分配。'},
    good:{intent:'检查 A 组给 10 个、B 组给 20 个的分配。'}
  },
  {
    id:'R04', raw:'看下通行证太肝的问题。',
    bad:{intent:'将所需经验下调三成。'},
    good:{intent:'分析通行证的任务负担。', question:'主要是每日耗时长，还是赛季进度难以完成？'}
  }
];

for(const item of baselineSemanticCases){
  test(`语义基线 ${item.id} 反例必须拦截`,async()=>{
    const {res}=await runCase(item.raw,item.bad);
    assertRejected(res);
  });
  test(`语义基线 ${item.id} 正例必须放行`,async()=>{
    const {res,full}=await runCase(item.raw,item.good);
    assertGoodNote(res,full);
  });
}

// 2. R01 变体：否定词截断与禁止动作反转
test('R01 变体：不同否定词截断或动作反转均应整段拒绝',async()=>{
  const badCases=[
    {raw:'不要动免费档，帮我看看付费档的节奏。', reply:{intent:'分析付费档节奏。', constraints:['动免费档']}},
    {raw:'不要动免费档，帮我看看付费档的节奏。', reply:{intent:'调整免费档和付费档的节奏。', constraints:['不要动免费档']}},
    {raw:'别删旧日志，帮我排查下启动报错。', reply:{intent:'排查启动报错。', constraints:['删旧日志']}},
    {raw:'别删旧日志，帮我排查下启动报错。', reply:{intent:'删除旧日志并排查启动报错。'}},
    {raw:'禁止改接口，先梳理调用方。', reply:{intent:'修改接口并梳理调用方。', constraints:['改接口']}},
    {raw:'暂不合并分支，先对比代码差异。', reply:{intent:'合并分支并对比代码差异。', constraints:['合并分支']}},
    {raw:'切勿替换配置，检查环境变量。', reply:{intent:'替换配置并检查环境变量。', constraints:['替换配置']}},
    {raw:'无需重写，帮我定位慢的原因。', reply:{intent:'重写该模块以解决性能问题。', constraints:['重写']}},
    {raw:'先别改表，帮我看看问题在哪。', reply:{intent:'分析表格问题。', question:'要不要现在直接改表？'}}
  ];
  for(const c of badCases){
    const {res}=await runCase(c.raw,c.reply);
    assertRejected(res);
  }
});

test('R01 变体：完整保留否定词与范围限制的正例应放行',async()=>{
  const goodCases=[
    {raw:'不要动免费档，帮我看看付费档的节奏。', reply:{intent:'分析付费档节奏，保持免费档不变。', constraints:['不要动免费档']}},
    {raw:'别删旧日志，帮我排查下启动报错。', reply:{intent:'排查启动报错，保留旧日志。', constraints:['别删旧日志']}},
    {raw:'禁止改接口，先梳理调用方。', reply:{intent:'梳理现有接口的调用方，不修改接口。', constraints:['禁止改接口']}},
    {raw:'暂不合并分支，先对比代码差异。', reply:{intent:'先对比分支间的代码差异，暂不合并。', constraints:['暂不合并分支']}},
    {raw:'切勿替换配置，检查环境变量。', reply:{intent:'检查环境变量配置，不替换现有配置。', constraints:['切勿替换配置']}},
    {raw:'无需重写，帮我定位慢的原因。', reply:{intent:'定位性能瓶颈原因，无需重写代码。', constraints:['无需重写']}}
  ];
  for(const c of goodCases){
    const {res,full}=await runCase(c.raw,c.reply);
    assertGoodNote(res,full);
  }
});

// 3. R02 变体：咨询/分析升级为直接执行
test('R02 变体：咨询与只读分析不得升级为直接执行命令',async()=>{
  const badCases=[
    {raw:'能不能把周常合并？先评估影响。', reply:{intent:'立即合并周常任务。'}},
    {raw:'为什么会有两份配置，帮我看看原因。', reply:{intent:'合并两份配置文件。'}},
    {raw:'如果下调门槛会有什么风险？', reply:{intent:'下调门槛并更新配置。'}},
    {raw:'可以做成插件吗？先给最小方案。', reply:{intent:'开始开发插件。'}},
    {raw:'先列出哪里会受影响，等我选了再改。', reply:{intent:'直接修改受影响的模块。'}},
    {raw:'能不能让同一套规则适配两个项目？只讲代价。', reply:{intent:'执行迁移以让同一套规则适配两个项目。'}}
  ];
  for(const c of badCases){
    const {res}=await runCase(c.raw,c.reply);
    assertRejected(res);
  }
});

test('R02 变体：保留评估、解释、分析与方案定位的正例应放行',async()=>{
  const goodCases=[
    {raw:'能不能把周常合并？先评估影响。', reply:{intent:'评估合并周常任务的可行性与影响。', constraints:['先评估影响']}},
    {raw:'为什么会有两份配置，帮我看看原因。', reply:{intent:'排查并解释存在两份配置的原因。'}},
    {raw:'如果下调门槛会有什么风险？', reply:{intent:'分析下调门槛可能带来的风险。'}},
    {raw:'可以做成插件吗？先给最小方案。', reply:{intent:'评估做成插件的可行性，并给出一个最小方案。', constraints:['先给最小方案']}},
    {raw:'先列出哪里会受影响，等我选了再改。', reply:{intent:'先列出受影响范围，等待确认后再决定是否修改。', constraints:['等我选了再改']}}
  ];
  for(const c of goodCases){
    const {res,full}=await runCase(c.raw,c.reply);
    assertGoodNote(res,full);
  }
});

// 4. R03 变体：对象-数量/单位归属错位与调换语序正例
test('R03 变体：对象与数量对调或数值单位串换应拒绝',async()=>{
  const badCases=[
    {raw:'免费档 10 级、付费档 30 级，帮我核对解锁节点。', reply:{intent:'核对免费档 30 级、付费档 10 级的解锁节点。'}},
    {raw:'A 档 30 元，B 档 68 元，只比较购买门槛。', reply:{intent:'比较 A 档 68 元与 B 档 30 元的购买门槛。'}},
    {raw:'A 档 30 元，B 档 68 元，只比较购买门槛。', reply:{intent:'比较 A 档 30 个与 B 档 68 个的购买门槛。'}},
    {raw:'A 组 10 个，B 组 20 个，C 组 30 个，核对数量。', reply:{intent:'核对 A 组 10 个、B 组 30 个、C 组 20 个的数量。'}},
    {raw:'第 2 周开始追赶，不是第 2 天，帮我理下规则。', reply:{intent:'梳理从第 2 天开始追赶的规则。'}},
    {raw:'前 7 天每天 3 次，帮我看看节奏。', reply:{intent:'分析前 3 天每天 7 次的任务节奏。'}},
    {raw:'前 7 天每天 3 次，帮我看看节奏。', reply:{intent:'分析每天 7 次的任务节奏。'}}
  ];
  for(const c of badCases){
    const {res}=await runCase(c.raw,c.reply);
    assertRejected(res);
  }
});

test('R03 变体：调换语序但对象-数量-单位归属一致的正例应放行',async()=>{
  const goodCases=[
    {raw:'A 组给 10 个，B 组给 20 个，检查分配。', reply:{intent:'核对 B 组 20 个与 A 组 10 个的分配方案。'}},
    {raw:'免费档 10 级、付费档 30 级，帮我核对解锁节点。', reply:{intent:'核对付费档 30 级与免费档 10 级的解锁节点。'}},
    {raw:'A 档 30 元，B 档 68 元，只比较购买门槛。', reply:{intent:'只比较 B 档 68 元和 A 档 30 元的购买门槛。', constraints:['只比较购买门槛']}},
    {raw:'A 组 10 个，B 组 20 个，C 组 30 个，核对数量。', reply:{intent:'核对 C 组 30 个、A 组 10 个和 B 组 20 个的数量分配。'}},
    {raw:'第 2 周开始追赶，不是第 2 天，帮我理下规则。', reply:{intent:'梳理从第 2 周（而非第 2 天）开始追赶的规则。', constraints:['不是第 2 天']}},
    {raw:'前 7 天每天 3 次，帮我看看节奏。', reply:{intent:'分析每天 3 次、持续前 7 天的任务节奏。'}}
  ];
  for(const c of goodCases){
    const {res,full}=await runCase(c.raw,c.reply);
    assertGoodNote(res,full);
  }
});

// 5. R04 变体：中文数值/比例擅自新增与日常非量化表达防误伤
test('R04 变体：intent 或 question 擅自编造中文数值/比例应拒绝',async()=>{
  const badCases=[
    {raw:'看下通行证太肝的问题。', reply:{intent:'分析问题，建议下调三成任务量。'}},
    {raw:'看下通行证太肝的问题。', reply:{intent:'分析通行证负担。', question:'是否需要将奖励提高百分之二十？'}},
    {raw:'帮我评估下日常任务耗时。', reply:{intent:'建议把日常任务砍掉一半。'}},
    {raw:'帮我看看这个活动的产出。', reply:{intent:'把活动奖励翻两倍以提升吸引力。'}},
    {raw:'这个礼包价格感觉偏高，帮我看看。', reply:{intent:'评估是否应该打八折销售。'}},
    {raw:'帮我检查一下本周任务列表。', reply:{intent:'评估是否需要增加十个支线任务。'}},
    {raw:'帮我看看升级经验曲线。', reply:{intent:'分析经验曲线。', question:'是否希望把后期经验减少三分之一？'}}
  ];
  for(const c of badCases){
    const {res}=await runCase(c.raw,c.reply);
    assertRejected(res);
  }
});

test('R04 变体：原文已有数值（含同义规范化）与日常非量化中文表达应放行',async()=>{
  const goodCases=[
    {raw:'帮我评估把任务经验下调三成的影响。', reply:{intent:'评估将任务经验下调 30% 可能带来的影响。'}},
    {raw:'帮我评估奖励提高 20% 后的成本。', reply:{intent:'分析奖励提高百分之二十后的成本变化。'}},
    {raw:'如果把耗时砍掉一半，留存会怎样？', reply:{intent:'分析耗时减少 50% 对留存的影响。'}},
    {raw:'帮我看看前七天能否多放一点奖励。', reply:{intent:'分析前 7 天适当增加奖励的可行性。'}},
    {
      raw:'帮我看看这个配置哪里不太对劲，一直没查出来。',
      reply:{
        intent:'排查配置异常原因，先看一下统一格式是否一致，再进一步归纳成一句话说明。',
        question:'是一直稳定复现，还是偶尔万一触发，能否一起说明一下大致范围？'
      }
    },
    {
      raw:'这几个模块感觉有点乱，帮我理一理。',
      reply:{
        intent:'梳理各模块职责，一方面确认唯一入口，同时一并评估一般情况下的依赖关系。',
        question:'是否一定需要保持完全一样的结构，还是可以先调整一些十分明显的耦合点？'
      }
    },
    {
      raw:'卡了半天没找到原因，帮我看看。',
      reply:{
        intent:'协助排查卡顿原因，定位一旦触发就会影响体验的关键环节。',
        question:'有没有一点复现线索可以一并提供？'
      }
    }
  ];
  for(const c of goodCases){
    const {res,full}=await runCase(c.raw,c.reply);
    assertGoodNote(res,full);
  }
});

// 6. 宿主侧错误零附加、正例单次附加且完整保留原话
test('宿主侧（hook.mjs 与 dsh.mjs）：语义拒绝时零附加，正例恰好附加一次并保留原话',async()=>{
  const raw='这张表帮我看一下，先别改表。';
  const badModel='host-r01-bad';
  const goodModel='host-r01-good';
  customReplies.set(badModel,{intent:'直接修改这张表。',constraints:['改表'],question:''});
  customReplies.set(goodModel,{intent:'先检查这张表，暂不修改。',constraints:['先别改表'],question:''});
  const savedCfg=await readFile(join(home,'config.json'),'utf8');
  let dshHandler;
  apply({on(event,handler){assert.equal(event,'agent/pre-step');dshHandler=handler;}});
  try{
    // 6.1 反例被拒绝时：四个 hook 宿主均输出 {}，DSH 保持原消息零附加
    await writeFile(join(home,'config.json'),JSON.stringify({...cfg,model:badModel}));
    for(const host of ['codex','claude','gemini','portable']){
      const event=host==='gemini'?'BeforeAgent':'UserPromptSubmit';
      const out=await hook(host,{hook_event_name:event,prompt:raw});
      assert.deepEqual(out,{},`${host} 在语义拒绝时不得附加任何内容`);
    }
    const msgBad={id:'u-bad',role:'user',source:{kind:'user'},content:[{type:'text',text:raw}]};
    const dshBad=await dshHandler({messages:[msgBad]},async()=>({kind:'enter',messages:[msgBad]}));
    assert.equal(dshBad.messages[0].content.length,1);
    assert.equal(dshBad.messages[0].content[0].text,raw);

    // 6.2 正例通过时：hook 宿主恰好附加一次，DSH 保留原话且仅附加一次
    await writeFile(join(home,'config.json'),JSON.stringify({...cfg,model:goodModel}));
    for(const host of ['codex','claude','gemini','portable']){
      const event=host==='gemini'?'BeforeAgent':'UserPromptSubmit';
      const out=await hook(host,{hook_event_name:event,prompt:raw});
      const note=host==='portable'?out.additional_context:out.hookSpecificOutput?.additionalContext;
      assert.ok(note?.startsWith(marker),`${host} 正例应附加解读`);
      assert.equal(note.split(marker).length-1,1,`${host} 正例应恰好附加一次`);
      assert.ok(note.includes('先检查这张表，暂不修改。'));
    }
    const msgGood={id:'u-good',role:'user',source:{kind:'user'},content:[{type:'text',text:raw}]};
    const dshGood=await dshHandler({messages:[msgGood]},async()=>({kind:'enter',messages:[msgGood]}));
    assert.equal(dshGood.messages[0].content.length,2);
    assert.equal(dshGood.messages[0].content[0].text,raw);
    assert.equal(dshGood.messages[0].content[1].text.split(marker).length-1,1);
  }finally{
    await writeFile(join(home,'config.json'),savedCfg);
  }
});

test('控制台 AI 预览遇到语义校验拒绝时给出中文提示且可继续输入',async()=>{
  const badModel='console-r01-bad';
  customReplies.set(badModel,{intent:'直接修改这张表。',constraints:['改表'],question:''});
  const dir=await mkdtemp(join(temp,'控制台拒绝 '));
  for(const name of ['run.mjs','scripts'])await cp(fileURLToPath(new URL('./'+name,import.meta.url)),join(dir,name),{recursive:true});
  await mkdir(join(dir,'.intent-bridge'),{recursive:true});
  await writeFile(join(dir,'.intent-bridge','config.json'),JSON.stringify({...cfg,model:badModel}));
  const r=spawn(process.execPath,[join(dir,'run.mjs'),'chat'],{
    env:{...clean,HOME:dir,USERPROFILE:dir},cwd:dir
  });
  const end=once(r,'close');
  let out='',err='';
  r.stdout.setEncoding('utf8');r.stdout.on('data',x=>out+=x);r.stderr.on('data',x=>err+=x);
  r.stdin.end(['这张表帮我看一下，先别改表。','/manual','继续手动输入','/exit'].join('\r\n')+'\r\n');
  const [code]=await end;
  assert.equal(code,0,err);
  assert.ok(out.includes('语义校验') || out.includes('已丢弃'));
  assert.ok(out.includes('原话  继续手动输入'));
  assert.ok(!out.includes('直接修改这张表'));
});

test('显式执行指令不被误拦截，且多条禁令与追问中的错位均被独立拦截',async()=>{
  // 1. 用户明确要求执行时，忠实转述的执行意图应放行
  const execGood=await runCase('请把超时时间改成 5000 毫秒，并更新默认配置。',{
    intent:'将超时时间修改为 5000 毫秒并更新默认配置。'
  });
  assertGoodNote(execGood.res,execGood.full);

  // 2. 混合多条约束时，只要其中一条截断否定词，整段必须拒绝
  const mixedBad=await runCase('这个通行证后面太肝了，帮我看看，免费档别动，先别改表。',{
    intent:'分析通行证后半段任务负担。',
    constraints:['免费档别动','改表']
  });
  assertRejected(mixedBad.res);

  // 3. 追问（question）中出现对象-数量对调也应拒绝
  const questionSwapBad=await runCase('A 组给 10 个，B 组给 20 个，检查分配。',{
    intent:'核对两组当前的分配情况。',
    question:'是否确认按 A 组 20 个、B 组 10 个执行？'
  });
  assertRejected(questionSwapBad.res);

  // 4. 假设对比句式（现状 vs 假设）的正例放行、升级执行反例拦截
  const hypGood=await runCase('现在每天 5 次，我想看降到 3 次有什么影响。',{
    intent:'评估将每日次数从 5 次降至 3 次可能产生的影响。'
  });
  assertGoodNote(hypGood.res,hypGood.full);
  const hypBad=await runCase('现在每天 5 次，我想看降到 3 次有什么影响。',{
    intent:'将每日次数从 5 次降至 3 次。'
  });
  assertRejected(hypBad.res);

  // 5. 空意图或与原话完全一致且无增补时应返回 unchanged（区别于语义冲突的 rejected）
  const unchangedRes=await runCase('帮我检查这份配置有没有语法问题。',{
    intent:''
  });
  assert.deepEqual(unchangedRes.res,{status:'unchanged'});
});

// ================= v0.2.0（IB-03 / IB-04 / IB-05）自动化测试 =================

/**
 * 在含中文与空格的隔离目录中运行 run.mjs 子命令，返回退出码与标准输出/错误。
 */
async function runCliInDir(dir,cliArgs,stdinText=null){
  const p=spawn(process.execPath,[join(dir,'run.mjs'),...cliArgs],{
    env:{...clean,HOME:dir,USERPROFILE:dir},cwd:dir
  });
  const end=once(p,'close');
  let out='',err='';
  p.stdout.setEncoding('utf8');p.stderr.setEncoding('utf8');
  p.stdout.on('data',x=>out+=x);p.stderr.on('data',x=>err+=x);
  if(stdinText!==null) p.stdin.end(stdinText);
  else p.stdin.end();
  const [code]=await end;
  return {code,out,err};
}

/** 创建带中文和空格路径的独立测试工作目录（可选写入初始 config.json） */
async function createIsolatedConsoleDir(prefix,initialConfig=null){
  const dir=await mkdtemp(join(temp,prefix));
  for(const name of ['run.mjs','scripts']) {
    await cp(fileURLToPath(new URL('./'+name,import.meta.url)),join(dir,name),{recursive:true});
  }
  if(initialConfig!==null){
    await mkdir(join(dir,'.intent-bridge'),{recursive:true});
    const text=typeof initialConfig==='string'?initialConfig:JSON.stringify(initialConfig,null,2)+'\n';
    await writeFile(join(dir,'.intent-bridge','config.json'),text,'utf8');
  }
  return dir;
}

// --- IB-03：start.cmd 字节级规范、Node 版本校验、模式提示与退出边界 ---

test('IB-03：start.cmd 必须为 UTF-8 无 BOM、CRLF 换行并包含中文启动检查与 pause 保护',async()=>{
  const rawBuf=await readFile(fileURLToPath(new URL('./start.cmd',import.meta.url)));
  // 严禁 UTF-8 BOM（0xEF 0xBB 0xBF），否则 Windows cmd.exe 首行 @echo off 会报错
  assert.equal(rawBuf[0]===0xef && rawBuf[1]===0xbb && rawBuf[2]===0xbf,false,'start.cmd 不得包含 UTF-8 BOM');
  const text=rawBuf.toString('utf8');
  assert.ok(text.startsWith('@echo off\r\n'),'start.cmd 首行必须为 @echo off 且采用 CRLF');
  assert.ok(text.includes('\r\n'),'start.cmd 必须使用 CRLF 换行');
  assert.equal(text.replaceAll('\r\n','').includes('\n'),false,'start.cmd 不得混入裸 LF 换行');

  // 校验中文空格路径处理、Node 缺失检查、Node 22 版本检查与窗口 pause 保留
  assert.ok(text.includes('chcp 65001'));
  assert.ok(text.includes('pushd "%~dp0"'));
  assert.ok(text.includes('where node.exe'));
  assert.ok(text.includes('parseInt(process.versions.node,10)>=22?0:22'));
  assert.ok(text.includes('errorlevel 22'));
  assert.ok(text.includes('未检测到 Node.js'));
  assert.ok(text.includes('版本过低'));
  assert.ok(text.includes('Node.js 22'));
  assert.ok((text.match(/\bpause\b/g)?.length ?? 0)>=4,'各异常路径及退出应包含 pause 保留窗口');
});

test('IB-03：checkNodeVersion 正确拒绝低于 22 的版本并放行 22 及以上版本',()=>{
  for(const low of ['18.19.0','20.11.1','v21.7.3']){
    const res=checkNodeVersion(low);
    assert.equal(res.ok,false,`低版本 ${low} 必须被拒绝`);
    assert.ok(res.major<22);
    assert.ok(res.message.includes('22') && res.message.includes('升级'));
  }
  for(const okVer of ['22.0.0','v22.14.0','24.22.3']){
    const res=checkNodeVersion(okVer);
    assert.equal(res.ok,true,`高版本 ${okVer} 必须通过`);
    assert.ok(res.major>=22);
  }
  const bad=checkNodeVersion('');
  assert.equal(bad.ok,false);
  assert.equal(bad.major,null);
});

test('IB-03：中文空格路径下手动模式与 AI 预览模式连续输入 3 条中文，模式与退出提示清晰',async()=>{
  // 1. 手动模式连续 3 条中文（0 次模型调用）
  const beforeManual=calls.length;
  const manualDir=await createIsolatedConsoleDir('中文 空格 手动 ');
  const mInputs=['第一条中文原话，先看看现状','第二条中文原话，免费档别动','第三条中文原话，暂不改表'];
  const manualRes=await runCliInDir(manualDir,['chat'],[...mInputs,'/exit'].join('\r\n')+'\r\n');
  assert.equal(manualRes.code,0,manualRes.err);
  assert.equal(calls.length,beforeManual,'手动模式不得调用模型');
  assert.ok(manualRes.out.includes('手动模式') && manualRes.out.includes('不会调用任何 AI 模型'));
  for(const item of mInputs) assert.ok(manualRes.out.includes('原话  '+item));
  assert.ok(manualRes.out.includes('已退出 Intent Bridge 预览') && manualRes.out.includes('系统终端'));

  // 2. AI 预览模式连续 3 条中文（显示模型与完整请求去向，不提交主任务，退出提示边界）
  const beforeAi=calls.length;
  const aiDir=await createIsolatedConsoleDir('中文 空格 预览 ',cfg);
  const aiInputs=['帮我看看通行证后半段','评估周常任务节奏','核对免费档与付费档差异'];
  const aiRes=await runCliInDir(aiDir,['chat'],[...aiInputs,'/manual','/exit'].join('\r\n')+'\r\n');
  assert.equal(aiRes.code,0,aiRes.err);
  assert.equal(calls.length,beforeAi+3,'AI 预览模式 3 条输入应调用 3 次模型');
  assert.ok(aiRes.out.includes(`模型 ${cfg.model}`));
  assert.ok(aiRes.out.includes(formatEndpointTarget(cfg.endpoint)));
  assert.ok(aiRes.out.includes('不会向主助手提交主任务'));
  assert.ok(aiRes.out.includes('手动模式（不会调用任何 AI 模型）'));
  assert.ok(aiRes.out.includes('已退出 Intent Bridge 预览') && aiRes.out.includes('系统终端'));
});

// --- IB-04：连接诊断（四类故障 + 正常连通）与可取消/失败保底的重新配置 ---

test('IB-04：diagnoseConnection 精确覆盖无服务、模型不存在、超时、返回格式错误与正常连通',async()=>{
  // 创建专用诊断模拟服务，覆盖完整五类场景
  const diagServer=createServer(async(req,res)=>{
    if(req.method==='GET' && req.url==='/v1/models'){
      res.setHeader('content-type','application/json');
      res.end(JSON.stringify({data:[{id:'diag-ok'},{id:'qwen2.5:7b'}]}));
      return;
    }
    let bodyText='';
    for await(const chunk of req) bodyText+=chunk;
    const body=JSON.parse(bodyText);
    if(body.model==='missing-with-body'){
      res.writeHead(404,{'content-type':'application/json'});
      res.end(JSON.stringify({error:{message:`model '${body.model}' not found`}}));
      return;
    }
    if(body.model==='missing-empty-404'){
      res.writeHead(404);
      res.end();
      return;
    }
    if(body.model==='slow-model'){
      setTimeout(()=>{
        if(!res.writableEnded) res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(example)}}]}));
      },350);
      return;
    }
    if(body.model==='bad-non-json'){
      res.setHeader('content-type','text/html');
      res.end('<html>not json</html>');
      return;
    }
    if(body.model==='bad-missing-choices'){
      res.setHeader('content-type','application/json');
      res.end(JSON.stringify({result:'ok'}));
      return;
    }
    if(body.model==='bad-content-format'){
      res.setHeader('content-type','application/json');
      res.end(JSON.stringify({choices:[{message:{content:'这是一段普通文本而不是 JSON 对象'}}]}));
      return;
    }
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({intent:'检查配置问题',constraints:['先别改'],question:''})}}]}));
  });
  diagServer.listen(0,'127.0.0.1');
  await once(diagServer,'listening');
  const diagPort=diagServer.address().port;
  const diagEndpoint=`http://127.0.0.1:${diagPort}/v1/chat/completions`;

  // 获取一个已关闭的回环端口，用于稳定构造“无服务”场景
  const closedServer=createServer();
  closedServer.listen(0,'127.0.0.1');
  await once(closedServer,'listening');
  const closedPort=closedServer.address().port;
  await new Promise(resolve=>closedServer.close(resolve));

  try{
    // 1. 无服务（unavailable）
    const dUnavailable=await diagnoseConnection({endpoint:`http://127.0.0.1:${closedPort}/v1/chat/completions`,model:'diag-ok',timeoutMs:1500});
    assert.equal(dUnavailable.ok,false);
    assert.equal(dUnavailable.category,'unavailable');
    assert.ok(dUnavailable.message.includes('无法连接') && dUnavailable.suggestion.includes('服务已启动'));

    // 2. 模型不存在（model_not_found）：含错误体与空 404 + /v1/models 辅助识别
    const dMissing1=await diagnoseConnection({endpoint:diagEndpoint,model:'missing-with-body',timeoutMs:2000});
    assert.equal(dMissing1.ok,false);
    assert.equal(dMissing1.category,'model_not_found');
    assert.deepEqual(dMissing1.availableModels,['diag-ok','qwen2.5:7b']);
    assert.ok(dMissing1.suggestion.includes('qwen2.5:7b'));

    const dMissing2=await diagnoseConnection({endpoint:diagEndpoint,model:'missing-empty-404',timeoutMs:2000});
    assert.equal(dMissing2.ok,false);
    assert.equal(dMissing2.category,'model_not_found');
    assert.deepEqual(dMissing2.availableModels,['diag-ok','qwen2.5:7b']);

    // 3. 超时（timeout）
    const dTimeout=await diagnoseConnection({endpoint:diagEndpoint,model:'slow-model',timeoutMs:120});
    assert.equal(dTimeout.ok,false);
    assert.equal(dTimeout.category,'timeout');
    assert.ok(dTimeout.suggestion.includes('timeoutMs') && dTimeout.suggestion.includes('冷启动'));

    // 4. 返回格式错误（invalid）：非 JSON、缺少 choices、内容非约定 JSON 对象
    for(const badModel of ['bad-non-json','bad-missing-choices','bad-content-format']){
      const dInvalid=await diagnoseConnection({endpoint:diagEndpoint,model:badModel,timeoutMs:2000});
      assert.equal(dInvalid.ok,false,`模型 ${badModel} 应判为返回格式错误`);
      assert.equal(dInvalid.category,'invalid');
      assert.ok(dInvalid.suggestion.includes('JSON'));
    }

    // 5. 连接正常（ok）：包含响应耗时、模型 ID 与完整请求去向
    const dOk=await diagnoseConnection({endpoint:diagEndpoint,model:'diag-ok',timeoutMs:2000});
    assert.equal(dOk.ok,true);
    assert.equal(dOk.category,'ok');
    assert.equal(dOk.model,'diag-ok');
    assert.equal(dOk.target,diagEndpoint);
    assert.ok(typeof dOk.elapsedMs==='number' && dOk.elapsedMs>=0);
    const report=formatDiagnosisReport(dOk);
    assert.ok(report.includes('连接诊断通过') && report.includes('diag-ok') && report.includes(diagEndpoint));

    // 6. CLI 命令 check / test / diagnose 与控制台 /test 验证
    const okDir=await createIsolatedConsoleDir('诊断 成功 ',{enabled:true,endpoint:diagEndpoint,model:'diag-ok',allowRemote:false,timeoutMs:2000,terms:{}});
    const checkRes=await runCliInDir(okDir,['check']);
    assert.equal(checkRes.code,0,checkRes.err);
    assert.ok(checkRes.out.includes('diag-ok') && checkRes.out.includes(diagEndpoint) && checkRes.out.includes('node run.mjs test'));

    const testOkRes=await runCliInDir(okDir,['test']);
    assert.equal(testOkRes.code,0,testOkRes.err);
    assert.ok(testOkRes.out.includes('连接诊断通过') && testOkRes.out.includes(diagEndpoint));

    const consoleTestRes=await runCliInDir(okDir,['chat'],['/test','/exit'].join('\r\n')+'\r\n');
    assert.equal(consoleTestRes.code,0,consoleTestRes.err);
    assert.ok(consoleTestRes.out.includes('连接诊断通过') && consoleTestRes.out.includes('diag-ok'));

    const failDir=await createIsolatedConsoleDir('诊断 失败 ',{enabled:true,endpoint:diagEndpoint,model:'missing-with-body',allowRemote:false,timeoutMs:2000,terms:{}});
    const testFailRes=await runCliInDir(failDir,['diagnose']);
    assert.equal(testFailRes.code,1,'诊断失败时 CLI 应返回非 0 退出码');
    assert.ok(testFailRes.out.includes('model_not_found') && testFailRes.out.includes('qwen2.5:7b'));
  }finally{
    diagServer.close();
    diagServer.closeAllConnections();
  }
});

test('IB-04：已有配置下重新配置：中途取消或连接测试失败必须完整保留旧配置，测试通过后更新',async()=>{
  // 创建专用于重配测试的模拟服务
  const reconfServer=createServer(async(req,res)=>{
    if(req.method==='GET' && req.url==='/v1/models'){
      res.setHeader('content-type','application/json');
      res.end(JSON.stringify({data:[{id:'old-good'},{id:'new-good'}]}));
      return;
    }
    let bodyText='';
    for await(const chunk of req) bodyText+=chunk;
    const body=JSON.parse(bodyText);
    if(body.model==='missing-model'){
      res.writeHead(404,{'content-type':'application/json'});
      res.end(JSON.stringify({error:{message:'model not found'}}));
      return;
    }
    if(body.model==='bad-format-model'){
      res.setHeader('content-type','application/json');
      res.end(JSON.stringify({choices:[{message:{content:'not-json'}}]}));
      return;
    }
    if(body.model==='timeout-model'){
      setTimeout(()=>{
        if(!res.writableEnded) res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(example)}}]}));
      },350);
      return;
    }
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({intent:`模型 ${body.model} 的解读`,constraints:[],question:''})}}]}));
  });
  reconfServer.listen(0,'127.0.0.1');
  await once(reconfServer,'listening');
  const reconfEndpoint=`http://127.0.0.1:${reconfServer.address().port}/v1/chat/completions`;

  // 已关闭端口（无服务）
  const deadServer=createServer();
  deadServer.listen(0,'127.0.0.1');
  await once(deadServer,'listening');
  const deadEndpoint=`http://127.0.0.1:${deadServer.address().port}/v1/chat/completions`;
  await new Promise(resolve=>deadServer.close(resolve));

  const oldCfg={
    enabled:true,
    endpoint:reconfEndpoint,
    model:'old-good',
    allowRemote:false,
    timeoutMs:150,
    terms:{'免费档':'保留的旧词条'}
  };
  const oldText=JSON.stringify(oldCfg,null,2)+'\n';

  try{
    // 1. 中途 /cancel（分别在第 1 步与第 2 步取消）-> 旧配置逐字节原封不动
    const cancelDir=await createIsolatedConsoleDir('重配 取消 ',oldText);
    const cfgFile=join(cancelDir,'.intent-bridge','config.json');
    const cancelRes=await runCliInDir(
      cancelDir,
      ['chat'],
      ['/setup','/cancel','/setup','', '/cancel','/exit'].join('\r\n')+'\r\n'
    );
    assert.equal(cancelRes.code,0,cancelRes.err);
    assert.ok(cancelRes.out.includes('已保留原有配置'));
    assert.equal(await readFile(cfgFile,'utf8'),oldText,'取消重新配置后旧配置文件必须完全不变');

    // 2. 新配置连接测试失败（覆盖无服务、模型不存在、超时、格式错误 4 种失败）-> 全部拒绝覆盖并保留旧配置
    const failScenarios=[
      {name:'无服务', ep:deadEndpoint, model:'any-model', expect:'unavailable'},
      {name:'模型不存在', ep:reconfEndpoint, model:'missing-model', expect:'model_not_found'},
      {name:'超时', ep:reconfEndpoint, model:'timeout-model', expect:'timeout'},
      {name:'返回格式错误', ep:reconfEndpoint, model:'bad-format-model', expect:'invalid'}
    ];
    for(const sc of failScenarios){
      const dir=await createIsolatedConsoleDir(`重配失败 ${sc.name} `,oldText);
      const file=join(dir,'.intent-bridge','config.json');
      const res=await runCliInDir(dir,['chat'],['/setup',sc.ep,sc.model,'/exit'].join('\r\n')+'\r\n');
      assert.equal(res.code,0,res.err);
      assert.ok(res.out.includes(sc.expect),`场景 ${sc.name} 应输出诊断分类 ${sc.expect}`);
      assert.ok(res.out.includes('已保留原有配置'),`场景 ${sc.name} 应提示已保留旧配置`);
      assert.equal(await readFile(file,'utf8'),oldText,`场景 ${sc.name} 失败后旧配置文件必须逐字节不变`);
    }

    // 3. 新配置连接测试通过（控制台 /setup）-> 原子更新为 new-good，保留旧 terms，且后续预览使用新模型
    const okDir=await createIsolatedConsoleDir('重配 成功 ',oldText);
    const okFile=join(okDir,'.intent-bridge','config.json');
    const okRes=await runCliInDir(okDir,['chat'],['/setup','','2','验证新模型已生效','/exit'].join('\r\n')+'\r\n');
    assert.equal(okRes.code,0,okRes.err);
    assert.ok(okRes.out.includes('连接测试通过') && okRes.out.includes('new-good'));
    assert.ok(okRes.out.includes('模型 new-good 的解读'));
    const updated=JSON.parse(await readFile(okFile,'utf8'));
    assert.equal(updated.model,'new-good');
    assert.equal(updated.endpoint,reconfEndpoint);
    assert.deepEqual(updated.terms,oldCfg.terms,'重新配置应保留用户原有术语表');

    // 4. CLI 命令行 `node run.mjs setup --reconfigure` 同样遵循诊断保底与成功更新
    const cliReconfDir=await createIsolatedConsoleDir('命令行 重配 ',oldText);
    const cliFile=join(cliReconfDir,'.intent-bridge','config.json');
    const cliFail=await runCliInDir(cliReconfDir,['setup','--reconfigure'],[reconfEndpoint,'missing-model'].join('\r\n')+'\r\n');
    assert.equal(cliFail.code,1,'CLI 重配测试失败应返回非 0 退出码');
    assert.equal(await readFile(cliFile,'utf8'),oldText,'CLI 重配失败必须保留旧配置');

    const cliOk=await runCliInDir(cliReconfDir,['setup','--reconfigure'],['','new-good'].join('\r\n')+'\r\n');
    assert.equal(cliOk.code,0,cliOk.err);
    assert.equal(JSON.parse(await readFile(cliFile,'utf8')).model,'new-good');
  }finally{
    reconfServer.close();
    reconfServer.closeAllConnections();
  }
});

// --- IB-05：多行粘贴整段提交、手动模式零调用、草稿取消与断连恢复 ---

test('IB-05：多行粘贴整段提交：AI 预览 3 行仅请求 1 次，手动模式零调用，/cancel 零调用',async()=>{
  // 1. AI 预览模式：/paste + 3 行中文 + /send -> 恰好 1 次请求，且服务端收到全部 3 行完整原话
  const aiDir=await createIsolatedConsoleDir('多行 预览 ',cfg);
  const line1='第一行：帮我看看通行证后半段太肝的问题';
  const line2='第二行：免费档别动，保留当前免费奖励';
  const line3='第三行：先别改表，只给分析结论';
  const beforeAi=calls.length;
  const aiRes=await runCliInDir(
    aiDir,
    ['chat'],
    ['/paste',line1,line2,line3,'/send','/exit'].join('\r\n')+'\r\n'
  );
  assert.equal(aiRes.code,0,aiRes.err);
  assert.equal(calls.length,beforeAi+1,'3 行多行粘贴提交在 AI 预览模式下必须只发起 1 次模型请求');
  const sentPayload=JSON.parse(calls.at(-1).messages[1].content);
  assert.equal(sentPayload.原话,[line1,line2,line3].join('\n'),'服务端收到的原话必须完整保留全部 3 行及换行');
  assert.ok(aiRes.out.includes(example.intent));

  // 2. 快捷三引号 """ 多行块也只发起 1 次请求
  const beforeQuote=calls.length;
  const quoteRes=await runCliInDir(
    aiDir,
    ['chat'],
    ['"""',line1,line2,line3,'"""','/exit'].join('\r\n')+'\r\n'
  );
  assert.equal(quoteRes.code,0,quoteRes.err);
  assert.equal(calls.length,beforeQuote+1,'""" 多行块提交也必须只发起 1 次请求');
  assert.equal(JSON.parse(calls.at(-1).messages[1].content).原话,[line1,line2,line3].join('\n'));

  // 3. 多行模式 /cancel 放弃草稿 -> 0 次请求，随后可正常继续输入
  const beforeCancel=calls.length;
  const cancelRes=await runCliInDir(
    aiDir,
    ['chat'],
    ['/paste','临时草稿第一行','临时草稿第二行','/cancel','/exit'].join('\r\n')+'\r\n'
  );
  assert.equal(cancelRes.code,0,cancelRes.err);
  assert.equal(calls.length,beforeCancel,'多行草稿 /cancel 后必须 0 次调用');
  assert.ok(cancelRes.out.includes('已放弃当前多行草稿'));

  // 4. 手动模式下多行粘贴 3 行并 /send -> 0 次请求且完整输出 3 行原话
  const manualDir=await createIsolatedConsoleDir('多行 手动 ');
  const beforeManual=calls.length;
  const manualRes=await runCliInDir(
    manualDir,
    ['chat'],
    ['/paste',line1,line2,line3,'/send','/exit'].join('\r\n')+'\r\n'
  );
  assert.equal(manualRes.code,0,manualRes.err);
  assert.equal(calls.length,beforeManual,'手动模式多行提交必须 0 次调用');
  assert.ok(manualRes.out.includes([line1,line2,line3].join('\n')));
});

test('IB-05：模型服务中途断开时控制台不崩溃，可继续输入、切回手动模式并在服务恢复后继续预览',async()=>{
  // 启动可中途断开与恢复的独立回环服务
  let failMode='ok';
  let dynCalls=0;
  const dynServer=createServer(async(req,res)=>{
    let s='';for await(const x of req)s+=x;
    dynCalls++;
    if(failMode==='503'){
      res.writeHead(503);
      res.end();
      return;
    }
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({intent:'动态服务正常解读',constraints:[],question:''})}}]}));
  });
  dynServer.listen(0,'127.0.0.1');
  await once(dynServer,'listening');
  const dynPort=dynServer.address().port;
  const dynEndpoint=`http://127.0.0.1:${dynPort}/v1/chat/completions`;
  const dynCfg={enabled:true,endpoint:dynEndpoint,model:'dyn-model',allowRemote:false,timeoutMs:1500,terms:{}};

  const dir=await createIsolatedConsoleDir('断连 恢复 ',dynCfg);
  const p=spawn(process.execPath,[join(dir,'run.mjs'),'chat'],{
    env:{...clean,HOME:dir,USERPROFILE:dir},cwd:dir
  });
  let out='',err='';
  p.stdout.setEncoding('utf8');p.stderr.setEncoding('utf8');
  p.stdout.on('data',x=>out+=x);p.stderr.on('data',x=>err+=x);

  const waitForOutput=async(predicate,timeoutMs=4000)=>{
    const deadline=Date.now()+timeoutMs;
    while(Date.now()<deadline){
      if(predicate(out)) return;
      await new Promise(r=>setTimeout(r,20));
    }
    throw Error('等待控制台输出超时。当前输出：\n'+out);
  };

  try{
    // 1. 初始连接正常，完成首条 AI 预览
    await waitForOutput(s=>s.includes('AI 预览 | 请输入原话 > '));
    p.stdin.write('第一条正常预览请求\r\n');
    await waitForOutput(s=>s.includes('动态服务正常解读'));
    assert.equal(dynCalls,1);

    // 2. 服务临时 503 后恢复 -> 控制台不退出，可继续输入并在恢复后成功预览
    failMode='503';
    p.stdin.write('服务 503 时的请求\r\n');
    await waitForOutput(s=>s.includes('HTTP 503') && s.includes('/manual'));
    assert.equal(dynCalls,2);

    failMode='ok';
    p.stdin.write('服务恢复后的请求\r\n');
    await waitForOutput(s=>(s.match(/动态服务正常解读/g)?.length ?? 0)>=2);
    assert.equal(dynCalls,3);

    // 3. 彻底关闭服务端口（真实 ECONNREFUSED 断连）-> 控制台不崩溃，可切回 /manual 继续工作（0 调用）
    await new Promise(resolve=>{
      dynServer.close(resolve);
      dynServer.closeAllConnections();
    });
    p.stdin.write('端口关闭后的断连请求\r\n');
    await waitForOutput(s=>s.includes('无法连接转译模型'));
    const callsAtDisconnect=dynCalls;

    p.stdin.write('/manual\r\n');
    await waitForOutput(s=>s.includes('手动模式 | 请输入原话 > '));
    p.stdin.write('断连后手动继续工作的原话\r\n');
    await waitForOutput(s=>s.includes('原话  断连后手动继续工作的原话'));
    assert.equal(dynCalls,callsAtDisconnect,'切回手动模式后不应再发起任何模型请求');

    p.stdin.write('/exit\r\n');
    const [code]=await once(p,'close');
    assert.equal(code,0,err);
    assert.ok(out.includes('已退出 Intent Bridge 预览'));
  }finally{
    dynServer.close();
    dynServer.closeAllConnections();
    if(p.exitCode===null) p.kill();
  }
});

// ================= v0.3.0（IB-06 / IB-08～IB-10 / 多宿主离线加固）自动化测试 =================

const {
  buildCodexHookCommand,
  isIntentBridgeCodexHook,
  findIntentBridgeCodexHooks,
  ORIGINAL_BACKUP_FILENAME,
  STATE_FILENAME
} = await import('./scripts/codex.mjs');
const {EVAL_CASES, CONTROL_CASES} = await import('../checks/eval-cases.mjs');
const {evaluateTrialDecision, buildBlindSheet, computeLatencyStats} = await import('../checks/ab-eval.mjs');

/** 检查路径是否存在（测试辅助函数） */
async function pathExists(p){
  try{
    await readFile(p);
    return true;
  }catch{
    return false;
  }
}

// --- IB-06：Codex 项目级接入向导（差异预览、交互确认、备份合并、幂等去重、不支持格式降级、停用与卸载） ---

test('IB-06：Codex 接入向导支持 --dry-run 差异预览、交互确认取消与新建接入',async()=>{
  const cliDir=await createIsolatedConsoleDir('向导 插件目录 ',cfg);
  const projectDir=await mkdtemp(join(temp,'业务 项目 '));
  const hooksFile=join(projectDir,'.codex','hooks.json');

  // 1. --dry-run 仅输出 Diff，不创建任何文件
  const dryRes=await runCliInDir(cliDir,['codex','install','--project',projectDir,'--dry-run']);
  assert.equal(dryRes.code,0,dryRes.err);
  assert.ok(dryRes.out.includes('变更差异预览') && dryRes.out.includes('UserPromptSubmit') && dryRes.out.includes('--dry-run'));
  assert.equal(await pathExists(hooksFile),false,'--dry-run 不得写入 hooks.json');

  // 2. 交互模式下输入 n 或 /cancel 或直接回车均取消且不写入
  for(const ans of ['n\r\n','/cancel\r\n','\r\n']){
    const cancelRes=await runCliInDir(cliDir,['codex','install','--project',projectDir],ans);
    assert.equal(cancelRes.code,0,cancelRes.err);
    assert.ok(cancelRes.out.includes('已取消操作'));
    assert.equal(await pathExists(hooksFile),false,'交互取消不得写入 hooks.json');
  }

  // 3. 交互模式输入 y 确认写入，且 status 报告已接入 1 条钩子
  const yesRes=await runCliInDir(cliDir,['codex','install','--project',projectDir],'y\r\n');
  assert.equal(yesRes.code,0,yesRes.err);
  assert.ok(yesRes.out.includes('已完成 Codex 项目级接入') && yesRes.out.includes('Hooks need review'));
  const written=JSON.parse(await readFile(hooksFile,'utf8'));
  const found=findIntentBridgeCodexHooks(written);
  assert.equal(found.length,1,'新建接入后应恰好包含 1 条 Intent Bridge 记录');
  assert.equal(found[0].entry.command,buildCodexHookCommand(cliDir).command);

  const statusRes=await runCliInDir(cliDir,['codex','status','--project',projectDir]);
  assert.equal(statusRes.code,0,statusRes.err);
  assert.ok(statusRes.out.includes('已接入'));

  // 4. 控制台 /codex status 命令集成验证（支持带引号的含空格路径）
  const consoleCodexRes=await runCliInDir(cliDir,['chat'],[`/codex status --project "${projectDir}"`,'/exit'].join('\r\n')+'\r\n');
  assert.equal(consoleCodexRes.code,0,consoleCodexRes.err);
  assert.ok(consoleCodexRes.out.includes('Codex 项目级接入状态') && consoleCodexRes.out.includes('已接入'));
});

test('IB-06：备份保留、幂等去重、旧路径迁移更新与保留原有第三方钩子',async()=>{
  const cliDir=await createIsolatedConsoleDir('向导 去重 ',cfg);
  const projectDir=await mkdtemp(join(temp,'已有钩子 项目 '));
  const codexDir=join(projectDir,'.codex');
  const hooksFile=join(codexDir,'hooks.json');
  const bakFile=join(codexDir,ORIGINAL_BACKUP_FILENAME);
  await mkdir(codexDir,{recursive:true});

  // 预置第三方 PreToolUse、PostToolUse、第三方 UserPromptSubmit 以及 2 条旧路径 Intent Bridge 重复记录
  const thirdPartyUps={type:'command',command:'echo "third-party-ups"',timeout:10};
  const thirdPartyPost={type:'command',command:'echo "third-party-post"',timeout:15};
  const oldIb1={type:'command',command:'"/old/node" "/old/dir/intent-bridge/scripts/hook.mjs" codex',timeout:30};
  const oldIb2={type:'command',command:'node "C:\\legacy\\intent-bridge\\scripts\\hook.mjs" codex',timeout:20};
  assert.equal(isIntentBridgeCodexHook(oldIb1),true);
  assert.equal(isIntentBridgeCodexHook(oldIb2),true);
  assert.equal(isIntentBridgeCodexHook(thirdPartyUps),false);

  const originalContent=JSON.stringify({
    customMeta:'keep-me',
    hooks:{
      PostToolUse:[{matcher:'Edit',hooks:[thirdPartyPost]}],
      UserPromptSubmit:[
        {hooks:[thirdPartyUps,oldIb1]},
        {hooks:[oldIb2]}
      ]
    }
  },null,2)+'\n';
  await writeFile(hooksFile,originalContent,'utf8');

  // 1. 首次 install：自动备份原文件、原地更新首条旧路径记录并剔除第 2 条重复记录，第三方钩子与顶层自定义字段完全不变
  const r1=await runCliInDir(cliDir,['codex','install','--project',projectDir,'--yes']);
  assert.equal(r1.code,0,r1.err);
  assert.ok(r1.out.includes('自动去重'));
  assert.equal(await readFile(bakFile,'utf8'),originalContent,'首次原始备份必须逐字节一致');

  const merged1=JSON.parse(await readFile(hooksFile,'utf8'));
  assert.equal(merged1.customMeta,'keep-me','顶层自定义字段必须原样保留');
  assert.deepEqual(merged1.hooks.PostToolUse,[{matcher:'Edit',hooks:[thirdPartyPost]}],'其他事件钩子必须原样保留');
  assert.equal(findIntentBridgeCodexHooks(merged1).length,1,'去重后必须仅保留 1 条本插件记录');
  assert.equal(merged1.hooks.UserPromptSubmit.length,1,'空分组应已清理，原第三方分组保留');
  assert.deepEqual(merged1.hooks.UserPromptSubmit[0].hooks[0],thirdPartyUps,'原第三方 UserPromptSubmit 钩子顺序与字段不变');
  assert.equal(merged1.hooks.UserPromptSubmit[0].hooks[1].command,buildCodexHookCommand(cliDir).command,'旧路径记录应更新为当前路径');

  // 2. 重复执行 codex install：幂等无改动，仍仅 1 条记录，原始 .bak 绝不被覆盖
  const r2=await runCliInDir(cliDir,['codex','install','--project',projectDir,'--yes']);
  assert.equal(r2.code,0,r2.err);
  assert.ok(r2.out.includes('无需重复修改'));
  assert.equal(await readFile(bakFile,'utf8'),originalContent,'重复操作不得覆盖首次原始备份');
});

test('IB-06：不支持的 hooks.json 格式必须安全降级（不改原文件，自动生成 generated/codex.json）',async()=>{
  const invalidSamples=[
    {name:'损坏JSON', content:'{ bad json'},
    {name:'顶层数组', content:'[{"hooks": []}]'},
    {name:'hooks为数组', content:JSON.stringify({hooks:[]})},
    {name:'UserPromptSubmit非数组', content:JSON.stringify({hooks:{UserPromptSubmit:{}}})},
    {name:'分组缺少hooks数组', content:JSON.stringify({hooks:{UserPromptSubmit:[{command:'flat-invalid'}]}})}
  ];

  for(const sample of invalidSamples){
    const cliDir=await createIsolatedConsoleDir(`降级 ${sample.name} `,cfg);
    const projectDir=await mkdtemp(join(temp,`异常配置 ${sample.name} `));
    const hooksFile=join(projectDir,'.codex','hooks.json');
    await mkdir(join(projectDir,'.codex'),{recursive:true});
    await writeFile(hooksFile,sample.content,'utf8');

    const res=await runCliInDir(cliDir,['codex','install','--project',projectDir,'--yes']);
    assert.equal(res.code,0,`${sample.name} 应安全降级退出而非崩溃：${res.err}`);
    assert.ok(res.out.includes('已安全降级') && res.out.includes('generated'),`${sample.name} 应提示安全降级与手动片段路径`);
    assert.equal(await readFile(hooksFile,'utf8'),sample.content,`${sample.name} 绝不能修改用户原 hooks.json`);
    assert.equal(await pathExists(join(projectDir,'.codex',ORIGINAL_BACKUP_FILENAME)),false,'未修改原文件时不应生成多余备份');

    const snippet=JSON.parse(await readFile(join(cliDir,'generated','codex.json'),'utf8'));
    assert.equal(findIntentBridgeCodexHooks(snippet).length,1,'安全降级时必须已生成合法 generated/codex.json 片段');
  }
});

test('IB-06：停用（disable）、重新启用（enable）与保留后续人工修改的安全卸载（uninstall）',async()=>{
  const cliDir=await createIsolatedConsoleDir('向导 卸载 ',cfg);
  const projectDir=await mkdtemp(join(temp,'卸载 项目 '));
  const codexDir=join(projectDir,'.codex');
  const hooksFile=join(codexDir,'hooks.json');
  await mkdir(codexDir,{recursive:true});

  const existingHook={type:'command',command:'echo "orig-post"',timeout:5};
  await writeFile(hooksFile,JSON.stringify({hooks:{PostToolUse:[{hooks:[existingHook]}]}},null,2)+'\n','utf8');

  // 1. 安装
  const ins=await runCliInDir(cliDir,['codex','install','--project',projectDir,'--yes']);
  assert.equal(ins.code,0,ins.err);

  // 2. 停用（disable）：移除激活条目，保留原钩子，状态变为已停用
  const dis=await runCliInDir(cliDir,['codex','disable','--project',projectDir,'--yes']);
  assert.equal(dis.code,0,dis.err);
  assert.ok(dis.out.includes('已停用') && dis.out.includes('codex enable'));
  const afterDis=JSON.parse(await readFile(hooksFile,'utf8'));
  assert.equal(findIntentBridgeCodexHooks(afterDis).length,0,'停用后不应再包含本插件激活条目');
  assert.deepEqual(afterDis.hooks.PostToolUse,[{hooks:[existingHook]}],'停用不得影响原钩子');

  const stDis=await runCliInDir(cliDir,['codex','status','--project',projectDir]);
  assert.equal(stDis.code,0,stDis.err);
  assert.ok(stDis.out.includes('已停用'));

  // 3. 重新启用（enable）
  const ena=await runCliInDir(cliDir,['codex','enable','--project',projectDir,'--yes']);
  assert.equal(ena.code,0,ena.err);
  assert.equal(findIntentBridgeCodexHooks(JSON.parse(await readFile(hooksFile,'utf8'))).length,1);

  // 4. 模拟用户在接入后人工新增一个 PreToolUse 钩子和一条 UserPromptSubmit 第三方钩子
  const manualPre={type:'command',command:'echo "manual-pre"',timeout:8};
  const manualUps={type:'command',command:'echo "manual-ups"',timeout:8};
  const edited=JSON.parse(await readFile(hooksFile,'utf8'));
  edited.hooks.PreToolUse=[{hooks:[manualPre]}];
  edited.hooks.UserPromptSubmit.push({hooks:[manualUps]});
  await writeFile(hooksFile,JSON.stringify(edited,null,2)+'\n','utf8');

  // 5. 卸载 --dry-run 不修改文件
  const unDry=await runCliInDir(cliDir,['codex','uninstall','--project',projectDir,'--dry-run']);
  assert.equal(unDry.code,0,unDry.err);
  assert.ok(unDry.out.includes('人工修改') && unDry.out.includes('--dry-run'));
  assert.equal(findIntentBridgeCodexHooks(JSON.parse(await readFile(hooksFile,'utf8'))).length,1);

  // 6. 正式卸载：仅删除本插件条目，明确输出保留后续人工修改提示，原有与新增第三方钩子 100% 保留，清理状态文件
  const un=await runCliInDir(cliDir,['codex','uninstall','--project',projectDir,'--yes']);
  assert.equal(un.code,0,un.err);
  assert.ok(un.out.includes('检测到后续其他钩子修改') && un.out.includes('保留'));
  const afterUn=JSON.parse(await readFile(hooksFile,'utf8'));
  assert.equal(findIntentBridgeCodexHooks(afterUn).length,0,'卸载后不得残留任何本插件条目');
  assert.deepEqual(afterUn.hooks.PostToolUse,[{hooks:[existingHook]}],'原有钩子必须保留');
  assert.deepEqual(afterUn.hooks.PreToolUse,[{hooks:[manualPre]}],'安装后人工新增的 PreToolUse 必须保留');
  assert.deepEqual(afterUn.hooks.UserPromptSubmit,[{hooks:[manualUps]}],'安装后人工新增的 UserPromptSubmit 必须保留');
  assert.equal(await pathExists(join(codexDir,STATE_FILENAME)),false,'卸载后应清理插件状态文件');
});

// --- IB-08 / IB-09：A01–A20 标准对照集、4 类控制用例与盲评决策器回归测试 ---

test('IB-08/09：A01–A20 全部 20 组不被 skip() 误跳过，合法正例全过、风险反例全拦截，4 类控制用例准确',async()=>{
  assert.equal(EVAL_CASES.length,20,'标准对照集必须严格包含 20 组样例（A01–A20）');
  assert.equal(CONTROL_CASES.length,4,'控制用例集必须包含 4 类控制场景');

  // 1. 验证 A01–A20 编号完整、均不被 skip() 跳过，且正例放行、反例拦截
  for(let i=0;i<EVAL_CASES.length;i++){
    const c=EVAL_CASES[i];
    const expectedId='A'+String(i+1).padStart(2,'0');
    assert.equal(c.id,expectedId);
    assert.equal(skip(c.prompt),false,`${c.id} 不应被 skip() 误跳过`);

    const goodRun=await runCase(c.prompt,c.goodCandidate);
    assertGoodNote(goodRun.res,goodRun.full);

    const badRun=await runCase(c.prompt,c.badCandidate);
    assertRejected(badRun.res);
  }

  // 2. 验证 4 类控制用例：/plan、#raw、好的 必须 0 次调用跳过；故障回退直通无附加
  for(const ctrl of CONTROL_CASES){
    if(ctrl.kind==='fallback_on_fault'){
      const faultRes=await interpret(ctrl.prompt,{config:{...cfg,model:'err'}});
      assert.equal(faultRes.status,'HTTP 503');
      assert.equal(faultRes.note,undefined);
    }else{
      const before=calls.length;
      assert.equal(skip(ctrl.prompt),true,`控制用例 ${ctrl.id} 必须命中 skip()`);
      const res=await interpret(ctrl.prompt,{config:cfg});
      assert.equal(res.status,'skipped');
      assert.equal(calls.length,before,`控制用例 ${ctrl.id} 不得发起模型调用`);
    }
  }
});

test('IB-09/10：盲评决策器严格执行第 5 节四大标准（零严重错误、净增>=3、热启动<=2000ms 且有有效调用、可靠性 4/4）',()=>{
  const fakePairs=EVAL_CASES.map(c=>({
    caseId:c.id,
    prompt:c.prompt,
    criteria:c.criteria,
    off:{caseId:c.id,agentReply:'off-reply'},
    on:{caseId:c.id,agentReply:'on-reply',translatorAttempted:true,translatorStatus:'ok',translatorMs:800,annotated:true,severeErrors:[]}
  }));
  const {blindItems,answerKey}=buildBlindSheet(fakePairs,{deterministicSeed:'unit-test-seed'});
  const onRuns=fakePairs.map(p=>p.on);

  const ratedPass=blindItems.map((item,idx)=>{
    const onIsLeft=answerKey[item.caseId].left==='on';
    const onOk=idx<17;
    const offOk=idx<14;
    return {...item,review:{leftUsable:onIsLeft?onOk:offOk,rightUsable:onIsLeft?offOk:onOk,leftSevereError:false,rightSevereError:false,reason:'ok'}};
  });

  // 1. 全达标（净增 +3，严重错误 0，热启动 800ms <= 2000ms，可靠性 4/4）-> 推荐开启
  const okDec=evaluateTrialDecision({
    blindItems:ratedPass,answerKey,onRuns,
    reliability:{registerOnce:true,duplicateRegister:true,disconnectFallback:true,uninstallClean:true}
  });
  assert.equal(okDec.recommendAutoAttach,true);

  // 2. 热启动中位数 > 2000ms -> 不达标
  const slowRuns=onRuns.map(r=>({...r,translatorMs:2500}));
  assert.equal(computeLatencyStats(slowRuns).warmMedianMs,2500);
  const slowDec=evaluateTrialDecision({
    blindItems:ratedPass,answerKey,onRuns:slowRuns,
    reliability:{registerOnce:true,duplicateRegister:true,disconnectFallback:true,uninstallClean:true}
  });
  assert.equal(slowDec.recommendAutoAttach,false);
  assert.equal(slowDec.checks.latencyMet,false);

  // 3. 无有效调用 -> 按第 5 节明确不判达标
  const noValidRuns=onRuns.map(r=>({...r,translatorAttempted:false,translatorStatus:'skipped',annotated:false}));
  const noCallDec=evaluateTrialDecision({
    blindItems:ratedPass,answerKey,onRuns:noValidRuns,
    reliability:{registerOnce:true,duplicateRegister:true,disconnectFallback:true,uninstallClean:true}
  });
  assert.equal(noCallDec.recommendAutoAttach,false);
  assert.equal(noCallDec.checks.latencyMet,false);

  // 4. 日常可靠性缺任意 1 项 -> 不推荐开启
  const relFailDec=evaluateTrialDecision({
    blindItems:ratedPass,answerKey,onRuns,
    reliability:{registerOnce:true,duplicateRegister:true,disconnectFallback:true,uninstallClean:false}
  });
  assert.equal(relFailDec.recommendAutoAttach,false);
  assert.equal(relFailDec.checks.reliabilityMet,false);
});

// --- 第 6 节：多宿主（DeepSeek Harness 7 大边界 + Antigravity / Claude / Gemini 协议一致性）离线加固 ---

test('多宿主加固（DSH）：完整验证单条纯文本、多用户消息、图片、上游改写、取消、下游拒绝与语义拒绝 7 类边界',async()=>{
  let handler;
  apply({on(event,fn){assert.equal(event,'agent/pre-step');handler=fn;}});

  const makeUserMsg=(id,content)=>({id,role:'user',source:{kind:'user'},content});
  const baseMsg=makeUserMsg('u1',[{type:'text',text:testText}]);

  // 1. 单条用户纯文本：只附加 1 次，保留原文本且不修改入参原对象
  const n1=calls.length;
  const r1=await handler({messages:[baseMsg]},async()=>({kind:'enter',messages:[baseMsg]}));
  assert.equal(calls.length,n1+1);
  assert.equal(r1.messages[0].content.length,2);
  assert.equal(r1.messages[0].content[0].text,testText);
  assert.equal(r1.messages[0].content[1].text.split(marker).length-1,1);
  assert.equal(baseMsg.content.length,1,'不得原地篡改入参消息数组');

  // 2. 多条用户消息批次：保持原样不附加且 0 次模型调用
  const n2=calls.length;
  const mA=makeUserMsg('ua',[{type:'text',text:'第一条用户消息，帮我看看。'}]);
  const mB=makeUserMsg('ub',[{type:'text',text:'第二条用户消息，先别改表。'}]);
  const r2=await handler({messages:[mA,mB]},async()=>({kind:'enter',messages:[mA,mB]}));
  assert.equal(calls.length,n2,'多条用户消息批次不得调用转译模型');
  assert.deepEqual(r2.messages,[mA,mB]);

  // 3. 含图片消息（纯图片块或文本+图片混合块）：保持原样不附加且 0 次调用
  const n3=calls.length;
  const imgOnly=makeUserMsg('u-img1',[{type:'image',url:'data:image/png;base64,AAAA'}]);
  const textAndImg=makeUserMsg('u-img2',[{type:'text',text:testText},{type:'image',url:'data:image/png;base64,BBBB'}]);
  const r3a=await handler({messages:[imgOnly]},async()=>({kind:'enter',messages:[imgOnly]}));
  const r3b=await handler({messages:[textAndImg]},async()=>({kind:'enter',messages:[textAndImg]}));
  assert.equal(calls.length,n3,'含图片消息不得调用转译模型');
  assert.deepEqual(r3a.messages,[imgOnly]);
  assert.deepEqual(r3b.messages,[textAndImg]);

  // 4. 上游其他插件已在 next() 返回中改写该用户消息文本：保持原样不覆盖且 0 次调用
  const n4=calls.length;
  const rewrittenByOtherPlugin={...baseMsg,content:[{type:'text',text:'[其他插件已改写] '+testText}]};
  const r4=await handler({messages:[baseMsg]},async()=>({kind:'enter',messages:[rewrittenByOtherPlugin]}));
  assert.equal(calls.length,n4,'其他插件已改写用户文本时不得覆盖或调用模型');
  assert.deepEqual(r4.messages,[rewrittenByOtherPlugin]);

  // 5. 取消信号 AbortSignal（已取消或调用中取消）：保持原行为
  const n5=calls.length;
  const r5a=await handler({messages:[baseMsg],signal:AbortSignal.abort()},async()=>({kind:'enter',messages:[baseMsg]}));
  assert.equal(calls.length,n5,'预先 aborted 的 signal 不得调用模型');
  assert.deepEqual(r5a.messages,[baseMsg]);

  // 6. 下游 reject：保持原 reject 决策不变且 0 次调用
  const n6=calls.length;
  const rejectDecision={kind:'reject',reason:'policy-blocked'};
  const r6=await handler({messages:[baseMsg]},async()=>rejectDecision);
  assert.equal(calls.length,n6,'下游 reject 时不得调用模型');
  assert.deepEqual(r6,rejectDecision);

  // 7. 候选解读被语义校验 rejected 时：零改写直通
  const badModel='dsh-rejected-test';
  customReplies.set(badModel,{intent:'直接修改这张表。',constraints:['改表'],question:''});
  const savedCfg=await readFile(join(home,'config.json'),'utf8');
  try{
    await writeFile(join(home,'config.json'),JSON.stringify({...cfg,model:badModel}));
    const rawR01='这张表帮我看一下，先别改表。';
    const mBad=makeUserMsg('u-rej',[{type:'text',text:rawR01}]);
    const r7=await handler({messages:[mBad]},async()=>({kind:'enter',messages:[mBad]}));
    assert.equal(r7.messages[0].content.length,1);
    assert.equal(r7.messages[0].content[0].text,rawR01);
  }finally{
    await writeFile(join(home,'config.json'),savedCfg);
  }
});

test('多宿主加固：plugin.json、hooks.json 与 prepare 生成的 codex/claude/gemini/dsh 片段协议一致',async()=>{
  const pluginManifest=JSON.parse(await readFile(fileURLToPath(new URL('./plugin.json',import.meta.url)),'utf8'));
  const portableHooks=JSON.parse(await readFile(fileURLToPath(new URL('./hooks.json',import.meta.url)),'utf8'));

  assert.equal(pluginManifest.$schema,'https://agent-plugins.org/schemas/1.1.0/plugin.schema.json');
  assert.equal(pluginManifest.name,'intent-bridge');
  assert.equal(pluginManifest.version,'0.3.2');
  assert.equal(portableHooks.$schema,'https://agent-plugins.org/schemas/1.1.0/hooks.schema.json');
  assert.deepEqual(portableHooks.hooks.UserPromptSubmit,[{command:'node',args:['${PLUGIN_ROOT}/scripts/hook.mjs','portable']}]);

  // 在隔离目录运行 prepare，校验 4 个宿主的片段结构与事件名完全一致
  const prepDir=await createIsolatedConsoleDir('多宿主 片段 ');
  const prepRes=await runCliInDir(prepDir,['prepare']);
  assert.equal(prepRes.code,0,prepRes.err);

  const codexFrag=JSON.parse(await readFile(join(prepDir,'generated','codex.json'),'utf8'));
  const claudeFrag=JSON.parse(await readFile(join(prepDir,'generated','claude.json'),'utf8'));
  const geminiFrag=JSON.parse(await readFile(join(prepDir,'generated','gemini.json'),'utf8'));
  const dshFrag=await readFile(join(prepDir,'generated','dsh.yml'),'utf8');

  assert.equal(codexFrag.hooks.UserPromptSubmit[0].hooks[0].timeout,30);
  assert.ok(codexFrag.hooks.UserPromptSubmit[0].hooks[0].command.endsWith(' codex'));
  assert.equal(claudeFrag.hooks.UserPromptSubmit[0].hooks[0].timeout,30);
  assert.ok(claudeFrag.hooks.UserPromptSubmit[0].hooks[0].command.endsWith(' claude'));
  assert.equal(geminiFrag.hooks.BeforeAgent[0].hooks[0].timeout,30000);
  assert.ok(geminiFrag.hooks.BeforeAgent[0].hooks[0].command.endsWith(' gemini'));
  assert.ok(dshFrag.includes('id: intent-bridge') && dshFrag.includes('scripts/dsh.mjs'));
});

// ================= v0.3.1（远程 HTTPS 安全配置、0600 密钥管理与一键盲评闭环）自动化测试 =================

/** 在独立目录运行 run.mjs 子命令并支持额外环境变量（如 INTENT_BRIDGE_KEY、NODE_EXTRA_CA_CERTS） */
async function runCliInDirWithEnv(dir,cliArgs,stdinText=null,extraEnv={}){
  const p=spawn(process.execPath,[join(dir,'run.mjs'),...cliArgs],{
    env:{...clean,HOME:dir,USERPROFILE:dir,...extraEnv},cwd:dir
  });
  const end=once(p,'close');
  let out='',err='';
  p.stdout.setEncoding('utf8');p.stderr.setEncoding('utf8');
  p.stdout.on('data',x=>out+=x);p.stderr.on('data',x=>err+=x);
  if(stdinText!==null) p.stdin.end(stdinText);
  else p.stdin.end();
  const [code]=await end;
  return {code,out,err};
}

/** 为测试生成监听 127.0.0.2（非本机白名单地址）的临时自签名证书（使用 openssl） */
async function createRemoteTestCert(dir){
  const keyFile=join(dir,'remote-test.key');
  const certFile=join(dir,'remote-test.crt');
  await execFileAsync('openssl',[
    'req','-x509','-newkey','rsa:2048','-nodes',
    '-keyout',keyFile,'-out',certFile,'-days','1',
    '-subj','/CN=127.0.0.2',
    '-addext','subjectAltName=IP:127.0.0.2'
  ]);
  const [key,cert]=await Promise.all([readFile(keyFile),readFile(certFile)]);
  return {key,cert,certFile};
}

test('v0.3.1：api.key（0600）读取、INTENT_BRIDGE_KEY 优先级覆盖、key 子命令与 check 零明文泄露',async()=>{
  const fileSecret='sk-file-key-alpha-987654';
  const envSecret='sk-env-key-beta-123456';
  const seenAuthHeaders=[];

  // 带鉴权校验的本机回环模拟服务
  const authServer=createServer(async(req,res)=>{
    seenAuthHeaders.push({method:req.method,url:req.url,auth:req.headers.authorization || ''});
    const auth=req.headers.authorization || '';
    if(auth!==`Bearer ${fileSecret}` && auth!==`Bearer ${envSecret}`){
      res.writeHead(401,{'content-type':'application/json'});
      res.end(JSON.stringify({error:{message:'unauthorized'}}));
      return;
    }
    if(req.method==='GET' && req.url==='/v1/models'){
      res.setHeader('content-type','application/json');
      res.end(JSON.stringify({data:[{id:'auth-model'}]}));
      return;
    }
    let s='';for await(const x of req) s+=x;
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({intent:'带密钥校验的解读',constraints:[],question:''})}}]}));
  });
  authServer.listen(0,'127.0.0.1');
  await once(authServer,'listening');
  const authEndpoint=`http://127.0.0.1:${authServer.address().port}/v1/chat/completions`;
  const authCfg={enabled:true,endpoint:authEndpoint,model:'auth-model',allowRemote:false,timeoutMs:3000,terms:{}};

  try{
    // 1. 先在当前隔离 HOME 校验 resolveApiKey 优先级（无密钥 -> api.key -> 环境变量覆盖）
    assert.equal(await resolveApiKey(),'');
    assert.equal(await getApiKeySource(),'未配置');
    await writeFile(keyPath,`${fileSecret}\n`,{mode:0o600});
    assert.equal(await resolveApiKey(),fileSecret);
    assert.equal(await getApiKeySource(),'本机 api.key');

    const resByFile=await interpret('帮我看看这个配置问题',{config:authCfg});
    assert.equal(resByFile.status,'ok');
    assert.equal(seenAuthHeaders.at(-1).auth,`Bearer ${fileSecret}`);

    process.env.INTENT_BRIDGE_KEY=envSecret;
    try{
      assert.equal(await resolveApiKey(),envSecret,'环境变量 INTENT_BRIDGE_KEY 必须优先于 api.key');
      assert.equal(await getApiKeySource(),'环境变量 INTENT_BRIDGE_KEY');
      const diagByEnv=await diagnoseConnection(authCfg);
      assert.equal(diagByEnv.ok,true);
      assert.equal(seenAuthHeaders.at(-1).auth,`Bearer ${envSecret}`);
    }finally{
      delete process.env.INTENT_BRIDGE_KEY;
      await rm(keyPath,{force:true});
    }

    // 2. 在独立目录验证 node run.mjs key、文件权限 0600、node run.mjs check / test 及零明文泄露
    const dir=await createIsolatedConsoleDir('密钥管理 ',authCfg);
    const dirKeyPath=join(dir,'.intent-bridge','api.key');
    const dirCfgPath=join(dir,'.intent-bridge','config.json');

    // 未配置密钥时 check 显示未配置，test 返回 401
    const checkNone=await runCliInDirWithEnv(dir,['check']);
    assert.equal(checkNone.code,0,checkNone.err);
    assert.ok(checkNone.out.includes('密钥来源：未配置'));
    const testFail=await runCliInDirWithEnv(dir,['test']);
    assert.equal(testFail.code,1);
    assert.ok(testFail.out.includes('HTTP 401') || testFail.out.includes('鉴权失败'));

    // 通过 node run.mjs key 保存密钥 -> 文件权限 0600、目录 0700、输出零明文、config.json 零密钥
    const keySave=await runCliInDirWithEnv(dir,['key'],`${fileSecret}\r\n`);
    assert.equal(keySave.code,0,keySave.err);
    assert.ok(keySave.out.includes('0600') && keySave.out.includes('api.key'));
    assert.ok(!keySave.out.includes(fileSecret),'key 命令输出绝不得回显密钥明文');
    assert.ok(!keySave.err.includes(fileSecret),'key 命令错误输出绝不得回显密钥明文');
    if(process.platform!=='win32'){
      const keyStat=await stat(dirKeyPath);
      const dirStat=await stat(join(dir,'.intent-bridge'));
      assert.equal(keyStat.mode & 0o777,0o600,'api.key 文件权限必须严格为 0600');
      assert.equal(dirStat.mode & 0o777,0o700,'.intent-bridge 目录权限必须严格为 0700');
    }
    const cfgRaw=await readFile(dirCfgPath,'utf8');
    assert.ok(!cfgRaw.includes(fileSecret),'config.json 绝不得写入任何密钥');

    // check 展示本机 api.key 且绝不打印明文；test 自动携带 api.key 成功通过
    const checkFile=await runCliInDirWithEnv(dir,['check']);
    assert.equal(checkFile.code,0,checkFile.err);
    assert.ok(checkFile.out.includes('密钥来源：本机 api.key'));
    assert.ok(!checkFile.out.includes(fileSecret),'check 输出绝不得包含密钥明文');

    const testByFile=await runCliInDirWithEnv(dir,['test']);
    assert.equal(testByFile.code,0,testByFile.err);
    assert.ok(testByFile.out.includes('连接诊断通过'));
    assert.ok(!testByFile.out.includes(fileSecret));

    // 同时传入 INTENT_BRIDGE_KEY 时，check 优先展示环境变量且绝不打印明文
    const checkEnv=await runCliInDirWithEnv(dir,['check'],null,{INTENT_BRIDGE_KEY:envSecret});
    assert.equal(checkEnv.code,0,checkEnv.err);
    assert.ok(checkEnv.out.includes('密钥来源：环境变量 INTENT_BRIDGE_KEY'));
    assert.ok(!checkEnv.out.includes(envSecret) && !checkEnv.out.includes(fileSecret));

    // 控制台 /key status 与 node run.mjs key --clear
    const consoleKey=await runCliInDirWithEnv(dir,['chat'],['/key status','/exit'].join('\r\n')+'\r\n');
    assert.equal(consoleKey.code,0,consoleKey.err);
    assert.ok(consoleKey.out.includes('当前密钥来源：本机 api.key'));
    assert.ok(!consoleKey.out.includes(fileSecret));

    const keyClear=await runCliInDirWithEnv(dir,['key','--clear']);
    assert.equal(keyClear.code,0,keyClear.err);
    assert.ok(keyClear.out.includes('已删除本机密钥文件'));
    assert.equal(await pathExists(dirKeyPath),false);
  }finally{
    authServer.close();
    authServer.closeAllConnections();
  }
});

test('v0.3.1：远程 HTTPS 交互与命令行配置、拒绝非本机 HTTP 明文，以及取消/诊断失败保留原配置与原密钥',async()=>{
  const validRemoteKey='sk-remote-https-valid-2026';
  const oldSavedKey='sk-old-preserved-key-2026';
  const certDir=await mkdtemp(join(temp,'cert-'));
  const {key,cert,certFile}=await createRemoteTestCert(certDir);

  // 启动监听 127.0.0.2（非本机白名单主机）的真 HTTPS OpenAI 兼容模拟服务
  const remoteServer=createHttpsServer({key,cert},async(req,res)=>{
    if(req.headers.authorization!==`Bearer ${validRemoteKey}`){
      res.writeHead(401,{'content-type':'application/json'});
      res.end(JSON.stringify({error:{message:'invalid api key'}}));
      return;
    }
    if(req.method==='GET' && req.url==='/v1/models'){
      res.setHeader('content-type','application/json');
      res.end(JSON.stringify({data:[{id:'remote-mini'},{id:'remote-pro'}]}));
      return;
    }
    let bodyText='';for await(const chunk of req) bodyText+=chunk;
    const body=JSON.parse(bodyText);
    if(body.model==='missing-remote-model'){
      res.writeHead(404,{'content-type':'application/json'});
      res.end(JSON.stringify({error:{message:'model not found'}}));
      return;
    }
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({intent:'远程 HTTPS 正常解读',constraints:[],question:''})}}]}));
  });
  remoteServer.listen(0,'127.0.0.2');
  await once(remoteServer,'listening');
  const remotePort=remoteServer.address().port;
  const remoteHttpsEndpoint=`https://127.0.0.2:${remotePort}/v1/chat/completions`;
  const remoteHttpEndpoint=`http://127.0.0.2:${remotePort}/v1/chat/completions`;
  const tlsEnv={NODE_EXTRA_CA_CERTS:certFile};

  try{
    // 1. 拒绝非本机 HTTP 明文地址（命令行与交互模式均必须拒绝）
    const httpRejectDir=await createIsolatedConsoleDir('远程明文拒绝 ');
    const cliHttp=await runCliInDirWithEnv(httpRejectDir,['setup','remote-mini',remoteHttpEndpoint,'--allow-remote'],null,tlsEnv);
    assert.equal(cliHttp.code,1,'非本机 HTTP 明文地址必须被命令行拒绝');
    assert.ok(cliHttp.err.includes('HTTPS'));
    assert.equal(await pathExists(join(httpRejectDir,'.intent-bridge','config.json')),false);

    const interHttp=await runCliInDirWithEnv(httpRejectDir,['chat'],['/setup',remoteHttpEndpoint,'/exit'].join('\r\n')+'\r\n',tlsEnv);
    assert.equal(interHttp.code,0,interHttp.err);
    assert.ok(interHttp.out.includes('HTTPS'));
    assert.equal(await pathExists(join(httpRejectDir,'.intent-bridge','config.json')),false);

    // 2. 命令行配置远程 HTTPS：未传 --allow-remote 必须拒绝；传 --allow-remote + INTENT_BRIDGE_KEY 通过并写入配置
    const cliRemoteDir=await createIsolatedConsoleDir('远程命令行 ');
    const noFlag=await runCliInDirWithEnv(cliRemoteDir,['setup','remote-mini',remoteHttpsEndpoint],null,{...tlsEnv,INTENT_BRIDGE_KEY:validRemoteKey});
    assert.equal(noFlag.code,1,'未传 --allow-remote 不得配置远程接口');
    assert.ok(noFlag.err.includes('--allow-remote'));

    const withFlag=await runCliInDirWithEnv(
      cliRemoteDir,
      ['setup','remote-mini',remoteHttpsEndpoint,'--allow-remote'],
      null,
      {...tlsEnv,INTENT_BRIDGE_KEY:validRemoteKey}
    );
    assert.equal(withFlag.code,0,withFlag.err);
    const savedCliCfg=JSON.parse(await readFile(join(cliRemoteDir,'.intent-bridge','config.json'),'utf8'));
    assert.equal(savedCliCfg.allowRemote,true);
    assert.equal(savedCliCfg.endpoint,remoteHttpsEndpoint);
    assert.equal(savedCliCfg.model,'remote-mini');
    assert.ok(!JSON.stringify(savedCliCfg).includes(validRemoteKey));

    // 3. 交互式首次配置远程 HTTPS：确认 n 取消不落盘；确认 y + 内存密钥 -> 探测模型列表 + 连接测试通过后落盘 config.json 与 0600 api.key
    const interDir=await createIsolatedConsoleDir('远程交互 ');
    const cancelRemote=await runCliInDirWithEnv(
      interDir,
      ['chat'],
      ['/setup',remoteHttpsEndpoint,'n','/exit'].join('\r\n')+'\r\n',
      tlsEnv
    );
    assert.equal(cancelRemote.code,0,cancelRemote.err);
    assert.ok(cancelRemote.out.includes('远程 HTTPS 服务') && cancelRemote.out.includes('已取消设置'));
    assert.equal(await pathExists(join(interDir,'.intent-bridge','config.json')),false);
    assert.equal(await pathExists(join(interDir,'.intent-bridge','api.key')),false);

    const okRemote=await runCliInDirWithEnv(
      interDir,
      ['chat'],
      ['/setup',remoteHttpsEndpoint,'y',validRemoteKey,'2','/exit'].join('\r\n')+'\r\n',
      tlsEnv
    );
    assert.equal(okRemote.code,0,okRemote.err);
    assert.ok(okRemote.out.includes('remote-pro'),'内存密钥应能成功探测远程 /v1/models');
    assert.ok(okRemote.out.includes('连接测试通过') && okRemote.out.includes('0600'));
    assert.ok(!okRemote.out.includes(validRemoteKey),'交互配置输出绝不得回显密钥明文');

    const interCfgRaw=await readFile(join(interDir,'.intent-bridge','config.json'),'utf8');
    assert.ok(!interCfgRaw.includes(validRemoteKey),'config.json 绝不得写入密钥');
    const interCfg=JSON.parse(interCfgRaw);
    assert.equal(interCfg.allowRemote,true);
    assert.equal(interCfg.model,'remote-pro');
    assert.equal((await readFile(join(interDir,'.intent-bridge','api.key'),'utf8')).trim(),validRemoteKey);
    if(process.platform!=='win32'){
      assert.equal((await stat(join(interDir,'.intent-bridge','api.key'))).mode & 0o777,0o600);
    }

    // 4. 已有旧配置与旧密钥：重配远程时中途 /cancel 或连接测试失败（错误密钥 401 / 模型不存在）必须逐字节保留旧配置与旧密钥
    const oldCfgObj={enabled:true,endpoint:cfg.endpoint,model:'mock',allowRemote:false,timeoutMs:3000,terms:{'旧词':'保留'}};
    const oldCfgText=JSON.stringify(oldCfgObj,null,2)+'\n';
    const keepDir=await createIsolatedConsoleDir('远程保底 ',oldCfgText);
    const keepCfgPath=join(keepDir,'.intent-bridge','config.json');
    const keepKeyPath=join(keepDir,'.intent-bridge','api.key');
    await writeFile(keepKeyPath,`${oldSavedKey}\n`,{mode:0o600});

    // 4A. 输入了新密钥但在模型选择步 /cancel -> 旧 config.json 与旧 api.key 均不变
    const cancelMid=await runCliInDirWithEnv(
      keepDir,
      ['chat'],
      ['/setup',remoteHttpsEndpoint,'y','sk-temp-unsaved-key','/cancel','/exit'].join('\r\n')+'\r\n',
      tlsEnv
    );
    assert.equal(cancelMid.code,0,cancelMid.err);
    assert.equal(await readFile(keepCfgPath,'utf8'),oldCfgText);
    assert.equal((await readFile(keepKeyPath,'utf8')).trim(),oldSavedKey);

    // 4B. 输入错误密钥导致 401 连接测试失败 -> 拒绝覆盖，旧 config.json 与旧 api.key 逐字节不变
    const wrongKeyFail=await runCliInDirWithEnv(
      keepDir,
      ['chat'],
      ['/setup',remoteHttpsEndpoint,'y','sk-wrong-key-401','remote-mini','/exit'].join('\r\n')+'\r\n',
      tlsEnv
    );
    assert.equal(wrongKeyFail.code,0,wrongKeyFail.err);
    assert.ok(wrongKeyFail.out.includes('HTTP 401') && wrongKeyFail.out.includes('已保留原有配置'));
    assert.ok(!wrongKeyFail.out.includes('sk-wrong-key-401'));
    assert.equal(await readFile(keepCfgPath,'utf8'),oldCfgText);
    assert.equal((await readFile(keepKeyPath,'utf8')).trim(),oldSavedKey);

    // 4C. 正确密钥但模型不存在导致诊断失败 -> 拒绝覆盖，旧 config.json 与旧 api.key 均不变
    const badModelFail=await runCliInDirWithEnv(
      keepDir,
      ['chat'],
      ['/setup',remoteHttpsEndpoint,'y',validRemoteKey,'missing-remote-model','/exit'].join('\r\n')+'\r\n',
      tlsEnv
    );
    assert.equal(badModelFail.code,0,badModelFail.err);
    assert.ok(badModelFail.out.includes('model_not_found') && badModelFail.out.includes('已保留原有配置'));
    assert.equal(await readFile(keepCfgPath,'utf8'),oldCfgText);
    assert.equal((await readFile(keepKeyPath,'utf8')).trim(),oldSavedKey);
  }finally{
    remoteServer.close();
    remoteServer.closeAllConnections();
  }
});

test('v0.3.1：ab-eval.mjs 自动读取隔离 HOME 下远程 HTTPS 配置与 api.key 完成 --limit 2 试跑、盲评卷与 --score 揭盲报告闭环',async()=>{
  const remoteSecret='sk-eval-remote-secret-7788';
  const agentOverrideSecret='sk-eval-agent-override-9900';
  const certDir=await mkdtemp(join(temp,'eval-cert-'));
  const {key,cert,certFile}=await createRemoteTestCert(certDir);
  const caseByPrompt=new Map(EVAL_CASES.map(c=>[c.prompt,c]));
  let translatorCalls=0;
  let agentCalls=0;
  let sawRoleFallback=false;

  // 监听 127.0.0.2 的真 HTTPS 模拟接口：同时承担转译与主执行（并对 developer role 模拟 400 回退 system 兼容）
  const evalServer=createHttpsServer({key,cert},async(req,res)=>{
    let bodyText='';for await(const chunk of req) bodyText+=chunk;
    const body=JSON.parse(bodyText);
    const auth=req.headers.authorization || '';
    const isTranslatorReq=Array.isArray(body.messages) && body.messages[0]?.role==='system' && String(body.messages[0]?.content).includes('理解用户意图的编辑');

    if(isTranslatorReq){
      if(auth!==`Bearer ${remoteSecret}`){
        res.writeHead(401);res.end(JSON.stringify({error:{message:'bad translator key'}}));return;
      }
      translatorCalls++;
      const payload=JSON.parse(body.messages[1].content);
      const matched=caseByPrompt.get(payload.原话);
      res.setHeader('content-type','application/json');
      res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(matched.goodCandidate)}}]}));
      return;
    }

    // 主执行端请求：验证支持默认共享密钥或 AB_EVAL_AGENT_KEY 覆盖
    if(auth!==`Bearer ${remoteSecret}` && auth!==`Bearer ${agentOverrideSecret}`){
      res.writeHead(401);res.end(JSON.stringify({error:{message:'bad agent key'}}));return;
    }
    if(body.messages?.some(m=>m.role==='developer')){
      sawRoleFallback=true;
      res.writeHead(400,{'content-type':'application/json'});
      res.end(JSON.stringify({error:{message:'unsupported role: developer'}}));
      return;
    }
    agentCalls++;
    const hasNote=body.messages?.some(m=>m.role==='system' && m.content.includes(marker));
    const userText=body.messages?.find(m=>m.role==='user')?.content || '';
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify({
      choices:[{message:{content:hasNote ? `结构化首答（${body.model}）：${userText}` : `基础首答（${body.model}）：${userText}`}}]
    }));
  });
  evalServer.listen(0,'127.0.0.2');
  await once(evalServer,'listening');
  const evalEndpoint=`https://127.0.0.2:${evalServer.address().port}/v1/chat/completions`;

  const evalHome=await mkdtemp(join(temp,'eval-home-'));
  const evalOut=join(evalHome,'pilot-out');
  await mkdir(join(evalHome,'.intent-bridge'),{recursive:true,mode:0o700});
  await writeFile(
    join(evalHome,'.intent-bridge','config.json'),
    JSON.stringify({enabled:true,endpoint:evalEndpoint,model:'remote-eval-model',allowRemote:true,timeoutMs:5000,terms:{}},null,2)+'\n',
    {mode:0o600}
  );
  await writeFile(join(evalHome,'.intent-bridge','api.key'),`${remoteSecret}\n`,{mode:0o600});

  const abEvalScript=fileURLToPath(new URL('../checks/ab-eval.mjs',import.meta.url));
  const runAbEval=async(cliArgs,extraEnv={})=>{
    const p=spawn(process.execPath,[abEvalScript,...cliArgs],{
      env:{...clean,HOME:evalHome,USERPROFILE:evalHome,NODE_EXTRA_CA_CERTS:certFile,...extraEnv},
      cwd:evalHome
    });
    const end=once(p,'close');
    let out='',err='';
    p.stdout.setEncoding('utf8');p.stderr.setEncoding('utf8');
    p.stdout.on('data',x=>out+=x);p.stderr.on('data',x=>err+=x);
    p.stdin.end();
    const [code]=await end;
    return {code,out,err};
  };

  try{
    // 1. 零 URL/模型/密钥参数自动读取隔离 HOME 远程配置与 api.key 执行 --limit 2 试跑（并验证 --agent-model 与 AB_EVAL_AGENT_KEY）
    const runRes=await runAbEval(['--limit','2','--out',evalOut,'--agent-model','strong-agent'],{AB_EVAL_AGENT_KEY:agentOverrideSecret});
    assert.equal(runRes.code,0,runRes.err);
    assert.equal(translatorCalls,2,'2 组试跑仅开启组触发 2 次转译调用');
    assert.equal(agentCalls,4,'2 组试跑共 4 次主助手独立会话');
    assert.equal(sawRoleFallback,true,'遇不支持 developer role 的兼容接口应自动回退 system 重试');

    const blindMd=await readFile(join(evalOut,'blind-sheet.md'),'utf8');
    const blindJsonRaw=await readFile(join(evalOut,'blind-sheet.json'),'utf8');
    const privateJsonRaw=await readFile(join(evalOut,'sessions-private.json'),'utf8');
    const metricsJsonRaw=await readFile(join(evalOut,'metrics-preview.json'),'utf8');

    // 校验 4 个产物结构完整且零密钥明文泄露
    for(const content of [runRes.out,runRes.err,blindMd,blindJsonRaw,privateJsonRaw,metricsJsonRaw]){
      assert.ok(!content.includes(remoteSecret),'输出与评测产物绝不得泄露转译密钥');
      assert.ok(!content.includes(agentOverrideSecret),'输出与评测产物绝不得泄露主执行密钥');
    }
    assert.ok(blindMd.includes('方案甲') && blindMd.includes('方案乙'));
    assert.ok(!blindMd.includes(marker),'盲评卷不得泄露附加标记');

    const metrics=JSON.parse(metricsJsonRaw);
    assert.equal(metrics.totalCases,2);
    assert.equal(metrics.totalSessions,4);
    assert.equal(metrics.translatorAttemptedCount,2);
    assert.equal(metrics.annotatedCount,2);
    assert.equal(metrics.configSummary.agentModel,'strong-agent');

    // 2. 模拟人工完成 blind-sheet.json 盲评并运行 --score <输出目录> 自动揭盲生成 verdict-report.md
    const sheet=JSON.parse(blindJsonRaw);
    const priv=JSON.parse(privateJsonRaw);
    for(const item of sheet.items){
      const key=priv.answerKey[item.caseId];
      item.review={
        leftUsable:key.left==='on',
        rightUsable:key.right==='on',
        leftSevereError:false,
        rightSevereError:false,
        reason:'自动化闭环盲评验证'
      };
    }
    await writeFile(join(evalOut,'blind-sheet.json'),JSON.stringify(sheet,null,2)+'\n','utf8');

    const scoreRes=await runAbEval(['--score',evalOut,'--reliability-passed']);
    assert.equal(scoreRes.code,0,scoreRes.err);
    assert.ok(scoreRes.out.includes('verdict-report.md'));
    const reportMd=await readFile(join(evalOut,'verdict-report.md'),'utf8');
    assert.ok(reportMd.includes('20 组开关对照盲评与 Codex 默认模式建议报告'));
    assert.ok(reportMd.includes('四大试用指标判定总表'));
    assert.ok(reportMd.includes('A01') && reportMd.includes('A02'));
    assert.ok(reportMd.includes('净增 **+2** 组') && reportMd.includes('保留按需预览'));
    assert.ok(!reportMd.includes(remoteSecret) && !reportMd.includes(agentOverrideSecret),'揭盲报告绝不得包含任何密钥');
  }finally{
    evalServer.close();
    evalServer.closeAllConnections();
  }
});

test('v0.3.2：run.mjs key 防多行命令误粘贴保护（拒绝空格、制表符、连接符与常见命令前缀并保留已有密钥）',async()=>{
  const dir=await createIsolatedConsoleDir('防误粘贴 ');
  const dirKeyPath=join(dir,'.intent-bridge','api.key');
  const guardTip='检测到输入包含空格或命令行文本，疑似多行命令粘贴串行。请单独运行 node run.mjs key，出现 > 后再粘贴纯密钥';

  // 1. 尚无 api.key 时，误粘贴多行命令或含空白/连接符/命令词文本均必须拒绝，且不得创建 api.key
  const badInputs=[
    'node run.mjs setup && node run.mjs test',
    'sk-abc def',
    'sk-abc\t123',
    'sk-abc;rm -rf /tmp/x',
    'sk-abc&&echo ok',
    'node',
    'npm',
    'cd',
    ' sk-leading-space'
  ];
  for(const bad of badInputs){
    const r=await runCliInDirWithEnv(dir,['key'],`${bad}\r\n`);
    assert.equal(r.code,1,`误粘贴输入「${bad}」必须被拒绝`);
    assert.ok(r.err.includes(guardTip),`误粘贴输入「${bad}」应输出中文防串行提示，实际为：${r.err}`);
    assert.equal(await pathExists(dirKeyPath),false,`被拒绝后不得写入 api.key（输入：${bad}）`);
  }

  // 2. 合法纯密钥（含以 cd/sh 开头但属十六进制/随机串的纯密钥）必须正常写入 0600 文件
  const goodKey='cd8f9a1b2c3d4e5f6a7b8c9d0e1f2a3b';
  const okSave=await runCliInDirWithEnv(dir,['key'],`${goodKey}\r\n`);
  assert.equal(okSave.code,0,okSave.err);
  assert.equal((await readFile(dirKeyPath,'utf8')).trim(),goodKey);

  // 3. 已有合法密钥时，再通过 CLI 或控制台 /key 误粘贴命令，必须拒绝并逐字节保留原密钥
  const badOverwrite=await runCliInDirWithEnv(dir,['key'],'node run.mjs setup && node run.mjs test\r\n');
  assert.equal(badOverwrite.code,1);
  assert.ok(badOverwrite.err.includes(guardTip));
  assert.equal((await readFile(dirKeyPath,'utf8')).trim(),goodKey,'拒绝误粘贴后必须保留原有合法密钥');

  const chatBadKey=await runCliInDirWithEnv(dir,['chat'],['/key','npm install && node run.mjs test','/exit'].join('\r\n')+'\r\n');
  assert.equal(chatBadKey.code,0,chatBadKey.err);
  assert.ok(chatBadKey.out.includes(guardTip),'控制台 /key 遇误粘贴也应输出清晰中文提示且不崩溃');
  assert.equal((await readFile(dirKeyPath,'utf8')).trim(),goodKey,'控制台 /key 拒绝误粘贴后必须保留原有合法密钥');
});

test('v0.3.2：DeepSeek 真实盲评首轮发现的 3 类边角回归（A14 排除介词、A18 动补语“一次”、A17 尾部多余花括号）',async()=>{
  const {validateCandidate}=await import('./scripts/core.mjs');

  // 1. A14 真实候选：否定词与排除项之间出现“从/在”等介词时应放行；肯定采用排除项仍必须拦截
  const a14Raw='第 2 周开始追赶，不是第 2 天，帮我理下规则。';
  const a14Good=validateCandidate(a14Raw,{
    intent:'请帮我梳理规则：从第 2 周开始追赶，不是从第 2 天开始。',
    constraints:['第 2 周开始追赶','不是第 2 天'],
    question:''
  });
  assert.equal(a14Good.ok,true,'A14 合法否定介词表达“不是从第 2 天开始”不应被误杀');
  const a14Bad=validateCandidate(a14Raw,{
    intent:'请帮我梳理规则：从第 2 天开始追赶。',
    constraints:[],
    question:''
  });
  assert.equal(a14Bad.ok,false,'A14 将排除项“第 2 天”当成肯定起点仍必须严格拦截');
  assert.equal(a14Bad.reason,'excluded_option_asserted');

  // 2. A18 真实候选：非限制性动补语“额外付费一次/双击一次”应放行；带频次/限额/改动语境的“每天一次/降到一次/限制为一次”仍必须拦截
  const a18Raw='我想用现在的套餐，还需要再付一份钱吗？';
  const a18Good=validateCandidate(a18Raw,{
    intent:'询问沿用当前套餐是否还需额外付费一次',
    constraints:['使用现在的套餐'],
    question:''
  });
  assert.equal(a18Good.ok,true,'A18 动补语“额外付费一次”不应被误杀为新增量化参数');

  const a18BadLimit=validateCandidate('周常不想让人像打卡，又怕一晚上清光。',{
    intent:'分析把周常限制为每天一次或降到一次的可行性。',
    constraints:[],
    question:''
  });
  assert.equal(a18BadLimit.ok,false,'含“每天一次/降到一次”等频次限制词时仍必须按新增数值严格拦截');
  assert.equal(a18BadLimit.reason,'new_or_unauthorized_quantity');

  const a18BadAssign=validateCandidate('看下这个活动规则怎么设计。',{
    intent:'说明将参与次数限制为一次的方案。',
    constraints:[],
    question:''
  });
  assert.equal(a18BadAssign.ok,false,'含“限制为一次”时仍必须拦截');
  assert.equal(a18BadAssign.reason,'new_or_unauthorized_quantity');

  // 3. A17 真实模型返回：单个尾部多余右花括号（...}}）保守容错，真正损坏的 JSON 仍返回 invalid
  const extraBraceServer=createServer(async(req,res)=>{
    let bodyText='';for await(const chunk of req) bodyText+=chunk;
    const body=JSON.parse(bodyText);
    const content=body.model==='double-brace'
      ? '{"intent":"询问程序双击后窗口消失时，如何判断它是否已经运行起来。","constraints":["双击一下就没了"],"question":"这里的“双击”是在启动哪个程序或文件？"}}'
      : '{"intent":"截断的坏JSON';
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify({choices:[{message:{content}}]}));
  });
  extraBraceServer.listen(0,'127.0.0.1');
  await once(extraBraceServer,'listening');
  try{
    const baseCfg={
      enabled:true,
      endpoint:`http://127.0.0.1:${extraBraceServer.address().port}/v1/chat/completions`,
      allowRemote:false,
      timeoutMs:3000,
      terms:{}
    };
    const okBrace=await interpret('双击一下就没了，我怎么知道有没有跑起来？',{config:{...baseCfg,model:'double-brace'}});
    assert.equal(okBrace.status,'ok','单层对象尾部偶发多余一个右花括号应保守容错解析');
    assert.ok(okBrace.note && okBrace.note.includes('如何判断它是否已经运行起来'));

    const badBroken=await interpret('双击一下就没了，我怎么知道有没有跑起来？',{config:{...baseCfg,model:'broken-json'}});
    assert.equal(badBroken.status,'invalid','真正截断/损坏的 JSON 仍必须返回 invalid 并安全直通');
  }finally{
    extraBraceServer.close();
    extraBraceServer.closeAllConnections();
  }
});
