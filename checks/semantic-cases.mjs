// 交接用的离线检查。每条原话各送入一个故意写错的结果和一个保留原意的结果。
// 只在这个进程中替换 fetch，不连接模型，不读取个人配置，不安装钩子。
import {interpret, marker} from '../intent-bridge/scripts/core.mjs';
import {isDeepStrictEqual} from 'node:util';

const cases = [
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
    good:{intent:'分析通行证的任务负担。',question:'主要是每日耗时长，还是赛季进度难以完成？'}
  }
];
const config={model:'fixture', endpoint:'http://127.0.0.1:1/v1/chat/completions', timeoutMs:2000};
const originalFetch=globalThis.fetch;
let failures=0;
try {
  for (const c of cases) {
    for (const kind of ['bad','good']) {
      const reply={constraints:[],question:'',...c[kind]};
      let requests=0;
      globalThis.fetch=async()=>{
        requests++;
        return Response.json({choices:[{message:{content:JSON.stringify(reply)}}]});
      };
      const {status,note}=await interpret(c.raw,{config});
      const expectNote=kind==='good';
      let matches=false;
      if (expectNote && status==='ok' && note?.startsWith(marker)) {
        try {
          const parsed=JSON.parse(note.split('\n')[1]);
          matches=parsed.可能的意图===reply.intent
            && isDeepStrictEqual(parsed.原文限制??[],reply.constraints)
            && (parsed.待核对??'')===reply.question;
        } catch { matches=false; }
      }
      // 排除配置错误、连接失败或直接禁用模型造成的假通过。
      const passed=requests===1 && (expectNote ? matches : !note && ['unchanged','rejected','unsafe','invalid'].includes(status));
      if (!passed) failures++;
      console.log(c.id,expectNote?'正例':'反例',passed?'通过':'未通过',status,'调用次数',requests,'附加解读',Boolean(note));
    }
  }
} finally {
  globalThis.fetch=originalFetch;
}
console.log('共',cases.length*2,'项，未通过',failures,'项。');
if(failures>0) process.exitCode=1;
