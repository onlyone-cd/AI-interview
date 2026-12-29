import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {fileURLToPath} from "node:url";

test("体验服务只提供候选人演示资源，不接受面试数据", {timeout:12000}, async t=>{
  const child=spawn(process.execPath,[fileURLToPath(new URL("../tools/preview.mjs",import.meta.url))],
    {windowsHide:true,env:{...process.env,PREVIEW_PORT:"0"}});
  t.after(async()=>{
    if(child.exitCode===null && !child.signalCode){
      const closed=once(child,"exit");
      child.kill();
      await closed;
    }
  });
  const [output]=await once(child.stdout,"data");
  const url=new URL(String(output).trim());
  assert.equal(url.hostname,"127.0.0.1");
  const page=await (await fetch(url)).text();
  assert.match(page,/preview-client\.js/);
  assert.doesNotMatch(page,/install\.js/);
  for(const [,path] of page.matchAll(/(?:src|href)="(\/[^"]+)"/g)){
    assert.equal((await fetch(new URL(path,url))).status,200,path);
  }
  for(const path of ["/admin","/admin.js","/api/candidate/me","/data/interviews.db","/server.mjs"]){
    assert.equal((await fetch(new URL(path,url))).status,404,path);
  }
  assert.equal((await fetch(url,{method:"POST",body:"demo"})).status,404);
});
