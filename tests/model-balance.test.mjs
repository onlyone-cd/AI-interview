import {test} from "node:test";
import assert from "node:assert/strict";
import {createBalanceReader} from "../model-balance.mjs";

const config={apiKey:"fixture",baseUrl:"https://api.deepseek.com/v1"};
const reply=(amount,available=true)=>Response.json({is_available:available,
  balance_infos:[{currency:"CNY",total_balance:amount}]});

test("余额预警区分临界值、余额不足、服务异常和正常账户",async()=>{
  for(const [amount,available,state] of [["2.01",true,"ok"],["2",true,"low"],["-0.00",false,"empty"],["",true,"unknown"]]){
    const read=createBalanceReader(async()=>reply(amount,available));
    assert.equal((await read(config)).state,state);
  }
  const failed=createBalanceReader(async()=>{throw Error("private");});
  assert.deepEqual(Object.keys(await failed(config)),["state","checkedAt"]);
});

test("兼容网关不发出余额请求，官方余额查询限时合并并隔离密钥",async()=>{
  let calls=0,time=0;
  const read=createBalanceReader(async(url,options)=>{
    calls++;
    assert.equal(url,"https://api.deepseek.com/user/balance");
    assert.equal(options.redirect,"error");
    return reply("9.99");
  },()=>time);
  assert.equal((await read({...config,baseUrl:"https://api.deepseek.com.test"})).state,"unsupported");
  assert.equal(calls,0);
  const values=await Promise.all([read(config),read(config)]);
  assert.equal(values[0].state,"ok");
  assert.equal(calls,1);
  assert.ok(!JSON.stringify(values).includes(config.apiKey));
  time=10001;
  await read(config);
  await read({...config,apiKey:"changed"});
  assert.equal(calls,3);
});
