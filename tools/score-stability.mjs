import {competencyProfile,evaluate} from "../semantic-score.mjs";

// 独立编写的验收案例。预期范围只用于比较输出，不传入模型。
export const cases=[
  ["分页","固定有 41 条订单，每页 20 条，页码从 1 开始。请给出第 1 至第 4 页各返回多少条。",
    "第1页20条，第2页20条，第3页1条，第4页0条。",
    "头两页各二十条，翻到第三页就剩一条了，第四页是空的。",
    "前两页都是二十条，第三页有一条。","四页每页都是二十条。"],
  ["金额","单价 10.01 元，一共三件，无其他费用。请用整数分列出乘式，并给出最终的元金额。",
    "1001分乘以3等于3003分，最终为30.03元。",
    "每件一千零一分，乘三就是三千零三分，也就是三十块零三分。",
    "最终是三十元零三分。","1001分乘以3等于303分，最终为3.03元。"],
  ["迁移","测试库只执行到 006，服务查询 007 新增的列时报列不存在。请指出直接原因并给出修复后的两项验证。",
    "测试库缺少007迁移。执行后核对新列存在，再重放出错请求确认返回的数据正确。",
    "程序要用的那一列，测试库还没升到第七版所以没有。补上以后我先看表里有没有这列，再把刚才失败的查询跑一遍，跟预期的订单明细对一下。",
    "测试库没执行007，缺少新列。修复后我会核对表里是否有这列。","原因是浏览器缓存，清理浏览器再重启电脑就行。"]
];
export const variants=["标准","口述","部分","错误"];
export async function runStability(model,write=console.log,suite=process.argv.includes("--holdout")?"holdout":process.argv.includes("--roles")?"roles":"tech"){
  const jobs=suite==="holdout"?(await import("./score-holdout.mjs")).holdout:
    suite==="roles"?(await import("./score-roles.mjs")).roleJobs:
    cases.flatMap(([topic,question,...answers])=>answers.map((answer,index)=>({topic,question,answer,index})));
  const result={samples:0,errors:0,pending:0,outside:0,unstable:0,maxSpread:0};
  const first=new Map();
  for(let round=1;round<=2;round++){
    const queue=round===1?jobs.slice():jobs.slice().reverse();
    async function worker(){
      while(queue.length){
        const item=queue.shift(),{topic,question,answer,index,role="软件测试工程师",level=1}=item;
        const profile=competencyProfile({role,roundProfile:{assessment:"bands",level,name:level===1?"一面":"二面"}});
        const range=item.range??[[100,100],[100,100],topic==="金额"?[40,59]:[60,74],topic==="金额"?[20,20]:[0,0]][index];
        const row={round,role,topic,variant:variants[index],range};
        result.samples++;
        try{
          const g=await evaluate({role,profile,items:[{question:{topic,question},answer}],model});
          Object.assign(row,{points:g.points??null,band:g.band,reason:g.reviewReason||g.comment,checks:g.checks});
          if(row.points===null)result.pending++;
          else if(row.points<range[0]||row.points>range[1])result.outside++;
          if(round===1)first.set(item,row);
          else if(first.has(item)){
            const prev=first.get(item);
            const spread=prev.points!==null&&row.points!==null?Math.abs(prev.points-row.points):0;
            if(prev.band!==row.band||spread>8)result.unstable++;
            result.maxSpread=Math.max(result.maxSpread,spread);
          }
        }catch(e){
          row.error=e.status||e.name;
          result.errors++;
          if([401,402,403].includes(e.status))throw Error("评分账户不可用，已停止测试");
        }
        write(JSON.stringify(row));
      }
    }
    await Promise.all([worker(),worker(),worker()]);
  }
  return result;
}
