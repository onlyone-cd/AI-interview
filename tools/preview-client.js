// Only loaded by tools/preview.mjs. Only local voice mode sends audio to the loopback recognizer.
(() => {
  localStorage.setItem("ai_candidate_token","preview");
  const voice=document.documentElement.dataset.localVoice==="true";
  const questions=["请简单介绍一下你最近完成的一个项目。","项目中遇到的最大困难是什么？你是如何处理的？","如果重新开始，你最想改变什么？"];
  const item={id:"demo",status:"assigned",roundName:"模拟面试",roundSubtitle:voice?"本机中文语音 · 3 道题":"体验版 · 3 道题",minutes:3};
  const report={roundName:item.roundName,total:80,verdict:{label:"示例分数，不代表实际表现"},dimensions:[]};
  const reply=data=>new Response(JSON.stringify(data),{headers:{"Content-Type":"application/json"}});
  const turn=i=>({round:"r1",roundName:item.roundName,role:"体验岗位",minutes:item.minutes,question:{question:questions[i]},
    questionNumber:i+1,totalQuestions:questions.length,turnId:i});
  const get=window.fetch.bind(window);
  window.fetch=async (url,opts={})=>{
    if(!String(url).startsWith("/api/"))return get(url,opts);
    if(voice && url.endsWith("/speech/asr")){
      const {audio}=JSON.parse(opts.body);
      const wav=Uint8Array.from(atob(audio.split(",")[1]),c=>c.charCodeAt(0));
      const response=await get("/local-asr",{method:"POST",headers:{"Content-Type":"audio/wav"},body:wav});
      if(!response.ok)return response;
      const {text}=await response.json();
      const {speechIntent}=await import("./speech-intent.js");
      return reply({text,intent:speechIntent(text)});
    }
    if(url.endsWith("/me"))return reply({candidate:{name:"体验者",phone:"00000000000"},jobTitle:"体验场 · 请勿填写个人信息",interviews:[item]});
    if(url.endsWith("/start"))return reply(turn(0));
    if(url.endsWith("/turn")){
      const {turnId,action}=JSON.parse(opts.body);
      if(action==="clarify")return reply({turnId,clarify:["您最近做了哪件事？请说说您负责的部分。","哪一步最难？您是怎么解决的？","如果再做一次，您会怎么改进？"][turnId]});
      if(turnId+1<questions.length)return reply(turn(turnId+1));
      item.status="completed";item.total=report.total;
      return reply({completed:true,report});
    }
    if(url.endsWith("/demo"))return reply({report,roundName:item.roundName});
    if(url.endsWith("/login"))return reply({token:"preview"});
    return reply({speech:{tts:{ready:false},asr:{ready:voice}}});
  };
  document.addEventListener("DOMContentLoaded",()=>{
    document.querySelector("#installApp").onclick=()=>location.reload();
    document.querySelector("#phone").disabled=document.querySelector("#candidateName").disabled=true;
    document.querySelector("#loginBtn").textContent="继续体验";
    document.querySelector("#loginBtn").onclick=()=>location.reload();
  });
})();
