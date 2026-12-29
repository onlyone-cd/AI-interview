import test from "node:test";
import assert from "node:assert/strict";
import {statSync} from "node:fs";
import {introOpener} from "../kb.mjs";
import {openingSteps,lines} from "../public/opening.js";

test("自我介绍按经历和岗位选取提示，不让候选人指定追问",()=>{
  for(const [role,experience,pattern] of [
    ["研发工程师","应届毕业生",/校园/],["开发工程师","转行",/过去/],
    ["销售经理","",/客户/],["技术总监","",/团队/],["Java","",/技术方向/],["行政","",/主要职责/]
  ]){
    const prompt=introOpener("r1",role,experience);
    assert.match(prompt,pattern);
    assert.doesNotMatch(prompt,/希望我们|追问|评分/);
  }
});

test("开场随模式与轮次调整，固定台词有对应音频",()=>{
  const data={company:"示例公司",round:"r1",role:"开发",minutes:35};
  const text=openingSteps(data).map(s=>s.text).join("");
  assert.match(text,/示例公司开发岗位的第一轮面试/);
  assert.match(text,/35分钟/);
  assert.match(text,/换个说法/);
  assert.doesNotMatch(text,/输入框|文字作答/);
  assert.match(openingSteps({...data,round:"r2"})[1].text,/第二轮面试/);
  assert.match(openingSteps({...data,round:"r3"})[1].text,/职业规划/);

  assert.equal(openingSteps(data).at(-1).clip,"voice");
  for(const id of Object.keys(lines))assert.ok(statSync(new URL("../public/opening-"+id+".mp3",import.meta.url)).size>1000);
});
