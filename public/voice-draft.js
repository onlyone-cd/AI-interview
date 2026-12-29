// 只保存加密 PCM。标签页会话密钥不写入 IndexedDB。
(() => {
  const name="interview-audio-v1",ttl=30*60*1000;
  let database,queue=Promise.resolve(),active,expiry;
  function open(){
    return database ||= new Promise((resolve,reject)=>{
      const request=indexedDB.open(name,1);
      const timeout=setTimeout(()=>reject(Error("暂存超时")),2500);
      request.onupgradeneeded=()=>request.result.createObjectStore("drafts");
      request.onsuccess=()=>{clearTimeout(timeout);resolve(request.result);};
      request.onerror=()=>reject(request.error);
      request.onblocked=()=>reject(Error("录音暂存不可用"));
    });
  }
  async function run(operation){
    const db=await open();
    return new Promise((resolve,reject)=>{
      const tx=db.transaction("drafts","readwrite"),store=tx.objectStore("drafts");
      const result=operation(store);
      tx.oncomplete=()=>resolve(result?.result);
      tx.onabort=()=>reject(tx.error);
    });
  }
  function purge(){
    return run(store=>{
      const r=store.openCursor();
      r.onsuccess=()=>{
        const c=r.result;
        if(!c)return;
        if(c.value.until<=Date.now())c.delete();
        c.continue();
      };
    });
  }
  function enqueue(task,report){
    queue=queue.then(task).catch(()=>report?.());
    return queue;
  }
  async function begin(token,id,turn,enabled,report){
    active=null;
    clearTimeout(expiry);
    const old=sessionStorage.getItem(name);
    if(!enabled&&!old)return;
    let secret=old;
    if(!secret){
      secret=crypto.randomUUID();
      sessionStorage.setItem(name,secret);
    }
    const hash=s=>crypto.subtle.digest("SHA-256",new TextEncoder().encode(s));
    const key=await crypto.subtle.importKey("raw",await hash(secret+":"+token),"AES-GCM",false,["encrypt","decrypt"]);
    const slot=Array.from(new Uint8Array(await hash(secret+":"+id))).join("-");
    await queue;
    await purge();
    const draft=await run(s=>s.get(slot));
    const context={key,slot,turn,report,enabled};
    active=context;
    if(!draft)return;
    if(draft.turn!==turn||draft.until<=Date.now()){
      await run(s=>s.delete(slot));
      return;
    }
    const bytes=await crypto.subtle.decrypt({name:"AES-GCM",iv:draft.iv,additionalData:new TextEncoder().encode(slot+":"+turn)},key,draft.bytes);
    if(active!==context||draft.until<=Date.now())return;
    expiry=setTimeout(()=>purge().catch(()=>{}),draft.until-Date.now());
    return new Int16Array(bytes);
  }
  function save(samples){
    const ctx=active;
    if(!ctx)return;
    if(!ctx.enabled)return clear();
    const {key,slot,turn,report}=ctx;
    enqueue(async()=>{
      const iv=crypto.getRandomValues(new Uint8Array(12));
      const bytes=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:new TextEncoder().encode(slot+":"+turn)},key,samples);
      await run(s=>s.put({iv,bytes,turn,until:Date.now()+ttl},slot));
      clearTimeout(expiry);
      expiry=setTimeout(()=>purge().catch(()=>{}),ttl+50);
    },report);
  }
  function clear(next){
    const ctx=active;
    if(!ctx)return;
    if(next!=null)ctx.turn=next;
    enqueue(()=>run(s=>s.delete(ctx.slot)),ctx.report);
  }
  function logout(){
    clear();
    active=null;
    try{sessionStorage.removeItem(name);}catch{}
  }
  window.VoiceDraft={begin,save,clear,logout,get enabled(){return active?.enabled;}};
  if(window.indexedDB)purge().catch(()=>{});
})();
