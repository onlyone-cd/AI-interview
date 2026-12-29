import test from "node:test";
import assert from "node:assert/strict";
import {audit,blindRows} from "../tools/score-audit.mjs";
import {cases,calibration} from "../tools/score-benchmark.mjs";

test("离线校准不泄露预期，按原题和原话绑定标注",()=>{
  for(const group of [calibration,cases]){
    const rows=blindRows(group);
    assert.equal(new Set(rows.map(x=>x.key)).size,group.length);
    assert.ok(rows.every(r=>!("range" in r)&&!("label" in r)&&r.max===null&&r.min===null));
  }
  const sample=cases.slice(0,4);
  const rows=sample.map(({role,label},id)=>({role,label,id,level:[4,3,1,0][id]})).reverse();
  assert.equal(audit(rows,sample).counts.within,4);
  const labels=blindRows(sample.slice(0,1)).map(x=>({...x,min:2,max:3,reason:"缺关键证据"}));
  assert.equal(audit(rows,sample,labels).counts.outside,1);
  assert.equal(audit(rows,sample,labels).counts.unlabeled,3);
  assert.throws(()=>audit(rows,sample,labels.concat(labels)),/重复/);
  assert.throws(()=>audit(rows,sample,[{...labels[0],key:"other"}]),/不属于/);
  assert.throws(()=>audit(rows.slice(1),sample),/数量/);
  assert.throws(()=>audit(rows,sample,blindRows(sample)),/依据/);
});
test("空值、接口异常与 0 分分别统计",()=>{
  const sample=cases.slice(0,4);
  const rows=sample.map(({role,label},id)=>({id,role,label,level:[null,0,1,0][id]}));
  rows[2]={id:2,error:429};
  assert.deepEqual(audit(rows,sample).counts,{within:1,outside:1,pending:1,errors:1,unlabeled:0});
});
