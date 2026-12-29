import test from "node:test";
import assert from "node:assert/strict";
import {speechReceipt,verifiedAnswer} from "../spoken.mjs";
import {speechIntent} from "../public/speech-intent.js";

test("整句语音意图归类，回答中提及指令不丢弃",()=>{
  const cases={
    clarify:["这个问题是什么意思，能换个说法吗？","我想请您举个例子","我没有理解的意思，可以换种说话吗","不好意思，我没太理解您的意思，可以换个说法吗？","您指的是技术方面还是业务方面？","您能举个例子吗？","能不能说得具体一点？"],
    repeat:["刚才网络不好，我没听到。","我刚才没听清楚","可以再说一遍吗","麻烦您重复一下题目"],
    wait:["我能先思考一下吗？","我想一下","不好意思，我还没说完","稍等一下"],
    slow:["可以说慢一点吗？","能不能说的慢一点？"],
    finish:["我说完了","回答完毕"],
    restart:["刚才说错了，我想重新回答。","我可以重新回答吗？","我想重新回答一次"],
    skip:["这个问题我确实不会","请跳过这道题"],
    answer:["这方面我没有工作经验，但是自己学习过。","刚才网络不好，我没听到客户的要求，所以我回拨了。","我举个例子，两个线程都读到了五。","我会请双方拿同一笔跨月收入举例，明确报表主体、截止日期和确认规则，形成字段口径表，再用同一批明细试算，核对一致后请双方确认。","当时客户说没听清楚，我又解释了一次","我不会直接放弃，会先排查日志。","我一开始没理解需求，后来通过用户访谈确定了方向。","我负责订单系统的优化。"]
  };
  for(const [type,phrases] of Object.entries(cases))
    for(const phrase of phrases)assert.equal(speechIntent(phrase),type,phrase);
});
test("合并录音逐段对应转写，拒绝跨题、改字及音频替换",()=>{
  const wav=Buffer.alloc(32044);
  wav.write("RIFF");wav.write("WAVE",8);wav.writeUInt32LE(16000,24);wav.writeUInt32LE(32000,40);
  const parts=[speechReceipt("a",3,"第一段",wav.subarray(0,16044)),speechReceipt("a",3,"第二段",wav.subarray(16000))];
  const input={turnId:3,parts,audio:wav.toString("base64")};
  assert.equal(verifiedAnswer("a",input).answer,"第一段\n第二段");
  assert.equal(verifiedAnswer("a",{...input,turnId:4}),null);
  assert.equal(verifiedAnswer("b",input),null);
  wav[120]=1;
  assert.equal(verifiedAnswer("a",{...input,audio:wav.toString("base64")}),null);
  parts[0].text="修改";
  assert.equal(verifiedAnswer("a",input),null);
});

