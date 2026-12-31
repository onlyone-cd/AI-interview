// 候选人端（小程序形态的 H5）。
// 自助注册或使用 HR 一次性邀请激活。
(function () {
  const $ = (selector) => document.querySelector(selector);
  const TOKEN_KEY = "ai_candidate_token";

  const state = {
    token: localStorage.getItem(TOKEN_KEY) || "",
    me: null,
    interviews: [],
    activeTab: "list",
    current: null,          // { interviewId, round, roundName, totalQuestions }
    question: null,         // 当前题面：kind === "intro" 表示开场自我介绍，不计分
    answered: 0,
    busy: false
  };

  const el = {
    navTitle: $("#navTitle"), navBack: $("#navBack"),
    screenLogin: $("#screenLogin"), screenList: $("#screenList"),
    screenLive: $("#screenLive"), screenReport: $("#screenReport"),
    phone: $("#phone"), name: $("#candidateName"), loginBtn: $("#loginBtn"), loginMsg: $("#loginMsg"),
    greetTitle: $("#greetTitle"), greetSub: $("#greetSub"),
    list: $("#interviewList"), listEmpty: $("#listEmpty"), tipsCard: $("#tipsCard"),
    liveRound: $("#liveRound"), liveProgress: $("#liveProgress"), liveBar: $("#liveBar"),
    chat: $("#chat"), micBtn: $("#micBtn"), micTimer: $("#micTimer"),
    micHint: $("#micHint"), wave: $("#wave"),
    reportBody: $("#reportBody"), tabbar: $("#tabbar"), toast: $("#toast"),
    watermark: $("#watermark")
  };

  // ---------- 基础 ----------
  function toast(text) {
    el.toast.textContent = text;
    el.toast.classList.add("show");
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => el.toast.classList.remove("show"), 2200);
  }

  const escapeHtml = (value) => String(value ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#039;");

  async function api(path, method = "GET", payload, signal) {
    const response = await fetch(path, {
      method,signal,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${state.token}` },
      body: payload ? JSON.stringify(payload) : undefined
    });
    const data = await response.json().catch(() => ({}));
    if (response.status === 401) { if($("#consentSheet").open)$("#consentCancel").click();signOut();el.loginMsg.textContent="登录已过期，请重新登录。"; throw Object.assign(new Error(el.loginMsg.textContent),{status:401}); }
    if (!response.ok) {
      // 业务码要给到调用方：同意被拒（CONSENT_REQUIRED）需要重新弹须知，而不是只弹个提示。
      const error = new Error(data.error || "请求失败，请稍后重试。");
      error.code = data.code || "";
      error.status=response.status;
      throw error;
    }
    return data;
  }

  function show(screen) {
    for (const item of [el.screenLogin, el.screenList, el.screenLive, el.screenReport]) {
      item.classList.toggle("hidden", item !== screen);
    }
    const live = screen === el.screenLive;
    $(".app").classList.toggle("is-live", live);
    if(live) Studio.enter();
    else { stopOpening(); setAuto(false); Voice.reset(); Studio.leave(); cancelCountdown(); }
    const inTabs = screen === el.screenList || screen === el.screenReport;
    el.tabbar.classList.toggle("hidden", !inTabs);
    el.navBack.classList.toggle("hidden", screen !== el.screenReport);
    // 水印只盖面试页：列表和报告页不需要，截图外泄的价值也主要在题目与作答。
    if (el.watermark) el.watermark.classList.toggle("hidden", screen !== el.screenLive || document.body.dataset.proctoring !== "1");
  }

  function setTab(tab) {
    state.activeTab = tab;
    for (const button of el.tabbar.querySelectorAll("button")) button.classList.toggle("active", button.dataset.tab === tab);
    if (tab === "list") { el.navTitle.textContent = "我的面试"; show(el.screenList); }
    if (tab === "report") { el.navTitle.textContent = "我的报告"; renderReportList(); show(el.screenReport); }
    if (tab === "me") { renderMe(); show(el.screenReport); }
  }

  function signOut() {
    window.Preflight?.forget();
    window.VoiceDraft?.logout();
    $("#draftConsent").checked=false;
    window.Voice.reset();
    stopProctoring();
    localStorage.removeItem(TOKEN_KEY);
    state.token = "";
    state.me = null;
    $("#applicantHub").replaceChildren();
    state.interviews=[];
    show(el.screenLogin);
    el.navTitle.textContent = "AI 面试";
    el.tabbar.classList.add("hidden");
  }

  let invite=new URLSearchParams(location.hash.slice(1)).get("invite")||"";
  let registering=!!invite;
  function mode(register){
    registering=register;
    $("#accountModes").hidden=!!invite;
    $("#inviteLabel").hidden=!invite;
    $("#accountLogin").setAttribute("aria-pressed",String(!register));
    $("#accountRegister").setAttribute("aria-pressed",String(register));
    $("#nameField").classList.toggle("hidden",!register||!!invite);
    $("#accountPassword").autocomplete=register?"new-password":"current-password";
    el.loginBtn.textContent=invite?"确认并登录":register?"注册并登录":"登录";
    el.loginMsg.textContent="";
  }
  $("#accountLogin").onclick=()=>mode(false);
  $("#accountRegister").onclick=()=>mode(true);
  if(invite){
    if(new URLSearchParams(location.hash.slice(1)).has("existing")){
      $("#inviteLabel").textContent="接受邀请 · 请输入当前账号密码";
      $("#accountPassword").placeholder="原账号密码";
    }
    history.replaceState(null,"",location.pathname);
    state.token="";
    localStorage.removeItem(TOKEN_KEY);
  }
  mode(registering);

  function renderHub(data){
    const hub=$("#applicantHub"), r=data.resume, esc=escapeHtml;
    const jobs=data.jobs.filter(j=>!data.applications.some(a=>a.jobId===j.id));
    const item=(id,title,desc,mode,submitted)=>`
      <details class="card">
        <summary><span class="tag">${esc(mode)}</span>${esc(title||"招聘邀请")}</summary>
        <p class="jd">${esc(desc)}</p>
        ${submitted||!id?"":`<button class="btn primary" data-apply="${esc(id)}">${r.text?"确认投递简历":"先完善简历"}</button>`}
        <p role="status" class="notice"></p>
      </details>`;
    hub.innerHTML=`
      <details class="card" id="myResume">
        <summary><span class="tag">${r.text?"已保存 · V"+r.version:"待完善"}</span>我的简历</summary>
        <p>支持 PDF、DOCX、TXT、MD，最大 5 MB。也可以直接粘贴正文。只保存提取后的文字和解析结果。</p>
        <input id="resumeUpload" aria-label="选择简历" type="file" accept=".pdf,.docx,.txt,.md">
        <textarea id="resumeBody" maxlength="30000" aria-label="简历正文" placeholder="填写工作、自学或项目经历，至少 20 字"></textarea>
        <label><input id="resumeAI" type="checkbox"> 同意将正文提交给 AI 服务解析，未选时使用本系统规则提取。</label>
        <button id="readResume" class="btn secondary">解析并预览</button>
        <p id="parsedResume" class="jd"></p>
        <button id="saveResume" class="btn primary" hidden>确认保存</button>
        <p>保存后仅自己可见。投递会发送当前版本，后续修改或删除不会影响已投递的档案和已有面试。删除已投递档案请联系 HR。</p>
        ${r.text?'<button class="subtle" id="removeResume">删除个人简历</button>':""}
        <p class="notice" role="status" id="resumeMsg"></p>
      </details>
      ${data.applications.length?"<h3>我的应聘</h3>":""}
      ${data.applications.map(a=>item(a.jobId,a.title,
        a.submitted?"投递版本 V"+a.version+" · "+new Date(a.submitted).toLocaleDateString():a.arranged?"本场使用安排面试时的简历。":"招聘方邀请你提交简历。",
        a.arranged?"已安排":a.submitted?"待 HR 安排":"受邀",a.submitted||a.arranged)).join("")}
      <h3>在招岗位</h3>
      ${jobs.map(j=>item(j.id,j.title,j.jd,j.mode==="direct"?"投递后面试":"HR 审核",false)).join("")||"<p>暂无其他开放岗位，可等待 HR 邀请。</p>"}
      <button id="reloadJobs" class="subtle">刷新岗位和面试安排</button>`;
    const text=$("#resumeBody"),file=$("#resumeUpload"),save=$("#saveResume"),msg=$("#resumeMsg"),view=$("#parsedResume");
    let ticket="",revision=0;
    function showProfile(p){
      view.textContent=p?[p.degree,p.years?p.years+" 年经验":"",(p.skills||[]).join(" · "),...(p.projects||[]).map(x=>x.name)].filter(Boolean).join("\n")||"未提取到明显技能，请核对正文。":"";
    }
    text.value=r.text;
    showProfile(r.profile);
    function dirty(){revision++;ticket="";save.hidden=true;view.textContent="";msg.textContent="修改正文后，请重新解析再保存。";}
    text.oninput=()=>{file.value="";dirty();};
    file.onchange=()=>{dirty();msg.textContent="解析所选文件将替换编辑框内容。";};
    $("#resumeAI").onchange=dirty;
    function action(button,handler,notice=msg){
      button.onclick=async()=>{
        button.disabled=true;notice.textContent="";
        try{await handler();}catch(e){notice.textContent=e.message;}
        finally{button.disabled=false;}
      };
    }
    action($("#readResume"),async()=>{
      const f=file.files[0],v=revision,input={text:text.value,ai:$("#resumeAI").checked};
      if(f){
        if(f.size>5*1024*1024)throw Error("文件不能超过 5 MB。");
        const url=await new Promise((resolve,reject)=>{
          const reader=new FileReader();
          reader.onload=()=>resolve(reader.result);
          reader.onerror=()=>reject(Error("读取文件失败。"));
          reader.readAsDataURL(f);
        });
        input.file={name:f.name,data:url.split(",")[1]};
      }
      msg.textContent="正在解析…";
      const parsed=await api("/api/candidate/preview","POST",input);
      if(v!==revision||!text.isConnected)return;
      text.value=parsed.text;file.value="";ticket=parsed.ticket;
      showProfile(parsed.profile);save.hidden=false;
      msg.textContent="请核对正文与解析结果，修改后可重新解析。";
    });
    async function persist(remove){
      await api("/api/candidate/resume","POST",{ticket,version:r.version,remove});
      await loadMe();
      $("#myResume").scrollIntoView({block:"nearest"});
    }
    action(save,()=>persist(false));
    if($("#removeResume"))action($("#removeResume"),()=>confirm("删除个人简历？已投递档案会保留。")&&persist(true));
    for(const button of hub.querySelectorAll("[data-apply]")){
      action(button,async()=>{
        if(!r.text||revision){
          $("#myResume").open=true;
          $("#myResume").scrollIntoView({block:"start"});
          msg.textContent="请先解析并确认保存简历。";return;
        }
        const title=button.closest("details").querySelector("summary").lastChild.textContent;
        if(!confirm("确认向「"+title+"」提交简历 V"+r.version+"？招聘方可查看此版本，并将其用于 AI 面试出题和评估。同一岗位不能重复投递。"))return;
        const result=await api("/api/candidate/apply","POST",{jobId:button.dataset.apply,version:r.version,consent:true});
        await loadMe();
        el.screenList.querySelector(".body").scrollTop=0;
        alert(result.pending?"投递成功，请等待 HR 安排。":"已生成面试，请在我的面试中进入。");
      },button.nextElementSibling);
    }
    $("#reloadJobs").onclick=()=>loadMe().catch(e=>alert(e.message));
  }


  // ---------- 登录 ----------
  async function login() {
    const phone = el.phone.value.replace(/\D/g, "");
    const name = el.name.value.trim();
    if (phone.length !== 11) { el.loginMsg.textContent = "请输入 11 位手机号。"; return; }
    const password=$("#accountPassword").value;
    if(password.length<8){el.loginMsg.textContent="密码至少 8 位。";return;}
    if(registering&&!invite&&!name){el.loginMsg.textContent="请填写姓名。";return;}
    el.loginBtn.disabled = true;
    el.loginBtn.textContent = "正在核对…";
    el.loginMsg.textContent = "";
    try {
      const response = await fetch(registering?"/api/candidate/register":"/api/candidate/login", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone, name, password, invite })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "登录失败。");
      invite="";
      $("#accountPassword").value="";
      mode(false);
      state.token = data.token;
      localStorage.setItem(TOKEN_KEY, data.token);
      await loadMe();
    } catch (error) {
      el.loginMsg.textContent = error.message;
    } finally {
      el.loginBtn.disabled = false;
      el.loginBtn.textContent = invite?"确认并登录":registering?"注册并登录":"登录";
    }
  }

  // keepScreen：答完最后一题时报告页刚渲染好，这里只刷新列表数据，不能顺手切回列表。
  // 之前没这个开关，finishReport 里 loadMe 一调，报告出来不到一帧就被列表盖掉，候选人还得自己去点「查看报告」。
  async function loadMe({ keepScreen = false } = {}) {
    const data = await api("/api/candidate/me");
    state.me = data;
    state.interviews = data.interviews || [];
    el.greetTitle.textContent = `${data.candidate.name}，你好`;
    el.greetSub.textContent = data.jobTitle ? `应聘岗位：${data.jobTitle}` : data.interviews.length?"请选择一场面试":"完善个人简历，查看在招岗位和投递进度";
    renderHub(data);
    renderList();
    if (!keepScreen) setTab("list");
    if (!window.Voice.status().asr?.ready) window.Voice.refresh();
  }

  // ---------- 面试列表 ----------
  // 五种状态都要有说法：过期与取消是终止态，不能点进去；中断仍可继续。
  const statusText = { assigned: "待开始", in_progress: "进行中", completed: "已完成", expired: "已过期", abandoned: "已中断", cancelled: "已取消" };
  const statusClass = { assigned: "", in_progress: "warn", completed: "gray", expired: "gray", abandoned: "warn", cancelled: "gray" };
  const deadStatus = new Set(["expired", "cancelled"]);

  function renderList() {
    el.list.innerHTML = "";
    el.listEmpty.classList.toggle("hidden", state.interviews.length > 0);
    el.tipsCard.classList.toggle("hidden", state.interviews.length === 0);
    for (const item of state.interviews) {
      const card = document.createElement("div");
      card.className = `round-card${item.status === "completed" ? " done" : ""}`;
      const done = item.status === "completed";
      const dead = deadStatus.has(item.status);
      card.innerHTML = `
        <div class="round-top">
          <div>
            <div class="round-name">${escapeHtml(item.role)} · ${escapeHtml(item.roundName)}</div>
            <div class="round-sub">${escapeHtml(item.roundSubtitle)} · 约 ${item.minutes} 分钟</div>
          </div>
          ${done ? `<div class="round-score">${item.total??(item.verdict==="待人工复核"?"待复核":"—")}${item.total==null?"":"<small>分</small>"}</div>`
                 : `<span class="tag ${statusClass[item.status] || ""}">${statusText[item.status] || item.status}</span>`}
        </div>
        <div class="round-meta">
          <span>${done ? (item.verdict || "已完成")
            : item.status === "in_progress" ? "上次没答完，可以接着答"
            : item.status === "abandoned" ? "上次中途离开，可以接着答"
            : item.status === "expired" ? "超过 72 小时未开始，请联系 HR 重新安排"
            : item.status === "cancelled" ? "这场安排已被招聘方取消"
            : "还没开始"}</span>
        </div>
        <button class="btn ${done ? "secondary" : dead ? "secondary" : "primary"}" ${dead ? "disabled" : ""}>${done ? "查看报告" : dead ? (item.status === "expired" ? "已过期" : "已取消") : item.status === "in_progress" || item.status === "abandoned" ? "继续面试" : "开始面试"}</button>
      `;
      card.querySelector("button").addEventListener("click", () => {
        if (done) return openReport(item.id);
        if (dead) return toast(item.status === "expired" ? "这场安排已过期，请联系 HR 重新安排" : "这场面试已被取消");
        askConsent(item.id);
      });
      el.list.appendChild(card);
    }
  }

  // ---------- 面试 ----------
  let entering=false;
  function askConsent(id) {
    $("#repeatCurrent").hidden=true;
    if(entering||$("#consentSheet").open)return;
    $("#autoConsent").checked=false;
    $("#liveConsent").checked=false;
    $("#liveChoice").hidden=!state.interviews.find(item=>item.id===id)?.realtime || !window.WebSocket;
    Voice.setToken(state.token);
    const item=state.interviews.find(i=>i.id===id);
    Preflight.open(()=>startInterview(id),(audio,signal)=>api("/api/candidate/speech/check","POST",{interviewId:id,audio,consent:true},signal),id,item?.status==="in_progress"&&item.consent);
  }

  // 开场说明不占题号，不创建作答记录。跳过、超时和正常播完共用一次交接。
  let opening = null;
  function stopOpening(){
    if (!opening) return;
    opening.abort();
    opening = null;
    Voice.stopSpeaking();
    el.screenLive.classList.remove("opening");
    $("#openingActions").hidden = true;
    $("#skipOpening").onclick = null;
  }

  async function welcome(data) {
    const run = opening = new AbortController();

    const actions = $("#openingActions");
    el.screenLive.classList.add("opening");
    el.liveProgress.textContent = "欢迎参加面试";
    el.liveBar.style.width = "0%";
    actions.hidden = false;
    $("#openingLabel").textContent = "面试准备";
    const enter = () => {
      if (opening !== run) return;
      stopOpening();
      presentFirstQuestion(data);
    };
    $("#skipOpening").onclick = enter;
    const timeout = setTimeout(enter, 75000);
    run.signal.addEventListener("abort", () => clearTimeout(timeout), {once:true});
    try {
      const { openingSteps } = await import("./opening.js?v=qa1");
      if (run.signal.aborted) return;
      const steps = openingSteps(data);
      if(autoMode)steps[steps.length-1]={title:"免按键对话",text:"已经开启免按键对话。听到题目后可以直接回答，停顿后会自动提交。没听清可以说，请再说一遍。需要思考可以说，请稍等。"};
      for (const [i, step] of steps.entries()){
          if (run.signal.aborted) return;
          el.liveProgress.textContent = step.title;
          $("#openingLabel").textContent = "面试介绍　" + (i+1) + " / " + steps.length;
          $("#currentPrompt").textContent = step.text;
          $("#currentPrompt").scrollTop = 0;
          addBubble(step.text, "ai");
          await Voice.speak(step.text, false, step.clip);
      }
    } catch {
      if (!run.signal.aborted) addSystem("欢迎参加面试，请根据您的实际经历作答。");
    }
    enter();
  }

  function presentFirstQuestion(data) {
    startProctoring(data.proctoring);
    renderQuestion(data.question, data.questionNumber, data.totalQuestions, Boolean(data.isFollowUp), data.note);
  }

  async function startInterview(id) {
    if(entering)return;
    entering=true;
    el.screenList.inert=true;
    const owner=state.token;
    try {
      const data = await api(`/api/candidate/interviews/${id}/start`, "POST", { consent: true, preloadSpeech: Studio.speechEnabled() },window.AbortSignal?.timeout?.(45000));
      if(owner!==state.token)return;
      if (data.completed) return finishReport(data.report);
      state.turnId = data.turnId;

      state.current = { id, round: data.round, roundName: data.roundName, totalQuestions: data.totalQuestions, hasIntro: data.hasIntro };
      state.answered = 0;
      el.chat.innerHTML = "";
      el.liveRound.textContent = `${data.roundName} · ${data.role}`;
      el.navTitle.textContent = data.roundName;
      window.Voice.setInterview(id);
      const warn=()=>toast("本机暂存不可用，请保持页面打开至提交完成。");
      let draft;
      try {
        draft=await window.VoiceDraft?.begin(owner,id,data.turnId,$("#draftConsent").checked,warn);
      } catch {warn();}
      if(owner!==state.token)return;
      setAuto(!draft && $("#autoConsent").checked);
      const {speechText}=await import("./opening.js?v=qa1").catch(()=>({}));
      if(owner!==state.token)return;
      show(el.screenLive);
      window.Voice.init({ token: state.token, speechText, continuous:true, realtime:!$("#liveChoice").hidden && $("#liveConsent").checked, autoSpeak: Studio.speechEnabled() });
      if(data.resumed && draft && Voice.restore(draft)){
        presentFirstQuestion(data);
        choose("发现本题未提交的录音，可能只保存了部分内容。","重新识别草稿",()=>Voice.retry(),"放弃并重录",restart);
      } else if (data.resumed) presentFirstQuestion(data);
      else await welcome(data);
    } catch (error) {
      Studio.release();
      // 历史场次可能没有同意留痕，服务端会拒一次；这时把须知弹回来让本人确认。
      if(owner!==state.token)return;
      if(error.code==="CONSENT_REQUIRED"){queueMicrotask(()=>askConsent(id));return;}
      if([404,409,410].includes(error.status))await loadMe().catch(()=>{});
      toast(error.message);
    }finally{
      entering=false;
      el.screenList.inert=false;
    }
  }

  function addSystem(text) {
    const node = document.createElement("div");
    node.className = "bubble sys";
    node.textContent = text;
    el.chat.appendChild(node);
    el.chat.scrollTop = el.chat.scrollHeight;
  }

  function addBubble(text, who) {
    const node = document.createElement("div");
    node.className = `bubble ${who}`;
    node.innerHTML = `${who === "ai" ? '<span class="who">AI 面试官</span>' : ""}${escapeHtml(text)}`;
    el.chat.appendChild(node);
    el.chat.scrollTop = el.chat.scrollHeight;
    return node;
  }

  // 等下一题的那 2–3 秒，如果屏幕完全不动，候选人会以为卡死了。
  // 先给一个「正在思考」的气泡，比单纯把按钮文字改成「提交中」更接近真人对话。
  function addThinking(text) {
    const node = document.createElement("div");
    node.className = "bubble ai thinking";
    node.innerHTML = `<span class="who">AI 面试官</span><span class="think-text">${escapeHtml(text)}</span><span class="dots"><i></i><i></i><i></i></span>`;
    el.chat.appendChild(node);
    el.chat.scrollTop = el.chat.scrollHeight;
    return node;
  }

  // ---------- 监考记录 ----------
  // 浏览器拦不住截图、录屏、切到别的 App，这些都没有权限也没有事件可感知；
  // 能做实的是「离开了几次、各多久、有没有试图打印」，以及给每张截图带上水印。
  // 小程序阶段可以用 wx.onUserCaptureScreen 记到截屏动作（这是 H5 拿不到的）。
  const proctor = { active: false, awayCount: 0, awayMs: 0, printAttempts: 0, events: [], awayAt: 0, awayType: "", lastFlush: 0, timer: 0 };

  function startProctoring(previous) {
    proctor.active = true;
    proctor.lastFlush = 0;
    proctor.awayCount = previous?.awayCount || 0;
    proctor.awayMs = previous?.awayMs || 0;
    proctor.printAttempts = previous?.printAttempts || 0;
    proctor.events = previous?.events || [];
    proctor.awayAt = 0;
    document.body.dataset.proctoring = "1";
    paintWatermark();
    clearInterval(proctor.timer);
    proctor.timer = setInterval(paintWatermark, 60000);
  }

  function stopProctoring(completed=false) {
    if (!proctor.active) return;
    if(!completed){markBack();flushProctor(true);}
    proctor.active = false;
    clearInterval(proctor.timer);
    proctor.timer = 0;
    delete document.body.dataset.proctoring;
    el.watermark.classList.add("hidden");
    el.watermark.innerHTML = "";
  }

  // 水印内容：姓名末两字 + 手机后四位 + 当前时间。截图流出后能反查是谁、什么时候截的。
  function paintWatermark() {
    if (!proctor.active) return;
    const name = String(state.me?.candidate?.name || "").slice(-2) || "候选人";
    const phone = String(state.me?.candidate?.phone || "").slice(-4) || "----";
    const stamp = new Date().toLocaleString("zh-CN", { hour12: false }).replace(/\//g, "-");
    const rows = Math.max(4, Math.ceil(window.innerHeight / 110));
    el.watermark.innerHTML = Array.from({ length: rows * 3 },
      () => `<span>${escapeHtml(name)} ${escapeHtml(phone)}<br>${escapeHtml(stamp)}</span>`).join("");
    const onLive = !el.screenLive.classList.contains("hidden");
    el.watermark.classList.toggle("hidden", !onLive);
  }

  function markAway(type) {
    if (!proctor.active || proctor.awayAt) return;
    proctor.awayAt = Date.now();
    proctor.awayType = type;
  }

  function markBack() {
    if (!proctor.active || !proctor.awayAt) return;
    const ms = Date.now() - proctor.awayAt;
    const type = proctor.awayType || "hidden";
    proctor.awayAt = 0;
    // 手滑点到别处又立刻回来不算离开：手机上来电、通知栏下拉都在这个量级内。
    if (ms < 800) return;
    proctor.awayCount += 1;
    proctor.awayMs += ms;
    proctor.events.push({ at: new Date().toISOString(), ms, type });
    if (proctor.events.length > 200) proctor.events.shift();
    if (proctor.awayCount >= 2) toast(`检测到离开面试页面 ${proctor.awayCount} 次（本次 ${Math.round(ms / 1000)} 秒），已记录`);
    flushProctor();
  }

  function flushProctor(force = false) {
    if (!proctor.active || !state.current || !state.token) return;
    const now = Date.now();
    if (!force && now - proctor.lastFlush < 1500) return;
    proctor.lastFlush = now;
    // keepalive：切后台或关页面时请求也必须发出去，否则最后一段记录会丢。
    fetch(`/api/candidate/interviews/${state.current.id}/proctoring`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${state.token}` },
      body: JSON.stringify({
        awayCount: proctor.awayCount, awayMs: proctor.awayMs,
        printAttempts: proctor.printAttempts, events: proctor.events.slice(-200)
      }),
      keepalive: true
    }).catch(() => {});
  }

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) markAway("hidden"); else markBack();
  });
  window.addEventListener("blur", () => { if (!document.hidden) markAway("blur"); });
  window.addEventListener("focus", () => markBack());
  window.addEventListener("pageshow", () => markBack());
  window.addEventListener("beforeprint", () => {
    if (!proctor.active) return;
    proctor.printAttempts += 1;
    toast("本场面试不支持打印，已记录");
    flushProctor(true);
  });
  window.addEventListener("pagehide", () => flushProctor(true));

  function renderQuestion(question, number, total, isFollowUp, note) {
    state.question = question;
    $("#repeatCurrent").hidden=false;
    Voice.setTurn(state.turnId);
    controls();
    $("#currentPrompt").textContent=question.question;
    $("#currentPrompt").scrollTop=0;
    resume();
    if (state.current?.hasIntro) {
      number = Math.max(0, number - 1);
      total -= 1;
    }
    state.progress = { number, total, isFollowUp };
    // 开场自我介绍不算「考题」：进度条上写「开场」，免得候选人以为自己已经在被评分了。
    el.liveProgress.textContent = question.kind === "intro"
      ? `开场 · 自我介绍`
      : `第 ${number} / ${total} 题${isFollowUp ? " · 追问" : ""}`;
    el.liveBar.style.width = `${Math.round(number / Math.max(1, total) * 100)}%`;
    addBubble(question.question, "ai");
    if (note && !isFollowUp) addSystem(note);
    window.Voice.speak(question.question);
  }

  // Blob → dataURL：音频随答案一起提交，服务端落盘留存，供 HR 复核回放。
  const blobToDataUrl = (blob) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });

  // 口述请求与正式答案分流。只有确认的回答片段才会合并上传。
  const options=$("#voiceOptions");
  let countdown, supplementTimer, recognitionTimer, submitting=false, autoMode=false;
  function cancelSupplement(){
    clearTimeout(supplementTimer);
    supplementTimer=null;
  }
  // 只有语义完整才允许自动提交。短暂缓冲只用于给正在开口的候选人让出话轮。
  function allowSupplement(){
    const id=state.current.id,turn=state.turnId;
    hint("已听到完整回答，仍可直接补充。");
    const commit=()=>{
      supplementTimer=null;
      if(state.current?.id!==id||state.turnId!==turn||document.hidden||!autoMode||Voice.isRecording()||
          Voice.hasPendingAudio()||Voice.isProcessing()||Voice.isSpeaking()||submitting)return;
      if(!Voice.listening())return resume();
      if(Voice.awaitingSpeech()){supplementTimer=setTimeout(commit,220);return;}
      submitAnswer();
    };
    supplementTimer=setTimeout(commit,1100);
  }
  function listenForMore(){
    controls();
    hint("已保留这段回答，请继续说。说完可以说“回答完毕”。");
    queueMicrotask(arm);
  }
  const autoButton=$("#autoVoice");
  function setAuto(enabled){
    autoMode=enabled;
    autoButton.setAttribute("aria-pressed",String(enabled));
    autoButton.textContent=enabled?"切回手动":"开启免按键";
    if(!enabled){cancelSupplement();Voice.disarm();}
  }
  function arm(){
    if(autoMode && !document.hidden && !opening && !submitting && !state.busy &&
        !el.screenLive.classList.contains("hidden") && !el.micBtn.hidden && !countdown &&
        !$("#questionsDialog").open && !Voice.isProcessing()) Voice.listen();
  }
  autoButton.onclick=()=>{
    if(submitting || Voice.isProcessing() || Voice.hasPendingAudio() || (!options.hidden&&el.micBtn.hidden))return;
    if(autoMode){
      setAuto(false);
      if(Voice.isRecording()) Voice.pause();
      else resume();
    }else{
      if(Voice.isRecording())return hint("请先完成当前录音，再开启免按键。");
      if(!$("#autoConsent").checked && !confirm("开启免按键后，答题时麦克风会持续监听，说话后分段上传识别，判断回答已讲完后自动提交。建议佩戴耳机。确认开启吗？"))return;
      $("#autoConsent").checked=true;
      setAuto(true);
      arm();
    }
  };
  function hint(text){el.micHint.textContent=text;}
  function cancelCountdown(){clearInterval(countdown);countdown=null;}
  let reconnect;
  function controls(){
    reconnect=null;
    cancelSupplement();
    cancelCountdown();
    options.hidden=true;
    el.micBtn.hidden=false;
    $("#micLabel").textContent=Voice.hasClip()?"继续回答":"开始回答";
    el.micBtn.setAttribute("aria-label",$("#micLabel").textContent);
  }
  function choose(message,yes,onYes,no,onNo,allowMic=false){
    Voice.disarm();
    controls();
    hint(message);
    el.micBtn.hidden=!allowMic;
    options.hidden=false;
    for(const [id,label,action] of [["voiceYes",yes,onYes],["voiceNo",no,onNo]]){
      const button=$("#"+id);
      button.textContent=label;
      button.onclick=()=>{controls();action();};
    }
  }
  let exchange=0;
  function returnToQuestion(playback){
    const q=state.question,seq=++exchange;
    Promise.resolve(playback).then(()=>{
      if(seq!==exchange||state.question!==q||!q||submitting||opening||document.hidden||
        el.screenLive.classList.contains("hidden")||Voice.isRecording()||Voice.isProcessing())return;
      $("#currentPrompt").textContent=q.question;
      $("#currentPrompt").scrollTop=0;
      hint(Voice.hasClip()?"已保留刚才的回答，可以继续补充。":autoMode?"可以继续回答本题。":"点击麦克风继续回答本题。");
      arm();
    }).catch(()=>{});
  }
  function reply(text,slow=false,returnAfter=false){
    $("#currentPrompt").textContent=text;
    $("#currentPrompt").scrollTop=0;
    addBubble(text,"ai");
    const playback=slow?Voice.slow(text):Voice.speak(text);
    if(returnAfter)returnToQuestion(playback);
    queueMicrotask(arm);
  }
  function resume(){
    controls();
    if(Voice.atLimit()){
      return choose("本题录音已接近或达到 4 分钟，已保留录音。","提交已有回答",()=>submitAnswer(),"重新录制",restart);
    }
    if(Voice.hasClip()){
      choose("已保留之前的回答，您可以继续补充。","提交已有回答",()=>submitAnswer(),"重新录制",restart,true);
    }else hint(autoMode?"正在准备麦克风…":"点击开始回答，也可以说“请再说一遍”或“换个说法”。");
    queueMicrotask(arm);
  }
  function restart(){
    window.VoiceDraft?.clear();
    Voice.clearClips();
    $("#currentPrompt").textContent=state.question.question;
    resume();
  }
  function record(){
    if(state.busy || opening || submitting || Voice.isProcessing())return;
    if(Voice.atLimit())return resume();
    controls();
    Voice.toggle();
  }
  function hold(){
    if(autoMode)controls();else resume();
    reply(autoMode?"好的，请慢慢想。准备好以后直接说就可以。":"好的，请慢慢想。准备好以后，点击麦克风继续。");
    $("#currentPrompt").textContent=state.question.question;
  }
  function failure(paused=false,error){
    if([401,403,404,409,410].includes(error?.status)||error?.code==="STALE_TURN"){
      return choose(error.status===401?"登录已过期，请重新登录。":"面试进度已变化，当前录音未提交。","刷新进度",()=>location.reload(),"重新检查",()=>Voice.retry());
    }
    choose(paused?"录音已暂停，本段尚未提交。":"没能完成识别，已保留本段录音。",paused?"识别本段":"重试识别",()=>Voice.retry(),"重录本段",()=>{
      Voice.discardFailed();resume();
    });
  }
  function schedule(){
    if(document.hidden)return resume();
    const end=Date.now()+4000;
    choose("","立即提交",()=>submitAnswer(),"继续补充",record);
    const tick=()=>{
      const left=Math.ceil((end-Date.now())/1000);
      if(left<=0){cancelCountdown();submitAnswer();}
      else hint("已暂停录音，"+left+" 秒后提交。还没说完可继续补充。");
    };
    countdown=setInterval(tick,200);
    tick();
  }
  window.addEventListener("beforeunload",event=>{
    if(Voice.isRecording()||Voice.isProcessing()||Voice.hasPendingAudio()||Voice.hasClip()||submitting){
      event.preventDefault();event.returnValue="";
    }
  });
  window.addEventListener("online",()=>{
    if(!document.hidden)reconnect?.();
  });
  window.addEventListener("pagehide",()=>{
    window.closeInterviewVoice?.();
    setAuto(false);
    Voice.pause();
  });
  document.addEventListener("visibilitychange",()=>{
    if(!document.hidden && navigator.onLine)reconnect?.();
    if(document.hidden) {
      if(countdown)resume();
      if(autoMode)setAuto(false);
      Voice.stopSpeaking();
      Voice.pause();
      window.closeInterviewVoice?.();
      if(!el.screenLive.classList.contains("hidden")&&!el.micBtn.hidden&&!Voice.hasClip()&&!Voice.hasPendingAudio())
        hint("已暂停收音，请回到页面后手动回答或重新开启免按键。");
    }
  });
  function replayQuestion(slow=false){
    controls();
    const text=state.question.question;
    $("#currentPrompt").textContent=text;
    $("#currentPrompt").scrollTop=0;
    hint("正在重听本题，已录内容会保留。");
    if(slow)Voice.slow(text);else Voice.speak(text,true);
    queueMicrotask(arm);
  }
  function spoken(text,corrections,intent,reason,partCount=1,pcm,message,complete,transcriptWarning){
    if(intent==="repeat"||intent==="slow")return replayQuestion(intent==="slow");
    if(intent==="chat"||intent==="recall"){controls();return reply(message||text,false,true);}
    if(intent==="ambient"){if(autoMode&&Voice.hasClip())listenForMore();else resume();return;}
    if(intent==="liveClarify"){
      controls();queueMicrotask(arm);
      const q=state.question;
      const showReply=message=>{
        if(state.question!==q||el.screenLive.classList.contains("hidden"))return;
        $("#currentPrompt").textContent=message||q.question;
        $("#currentPrompt").scrollTop=0;
        if(message)addBubble(message,"ai");
      };
      if(pcm)pcm.reply.then(showReply);
      else showReply(text);
      const playback=Voice.speakReply(text,pcm,q.question);
      if(message==="chat")returnToQuestion(playback);
      return;
    }
    controls();
    switch(intent){
      case "clarify": return submitAnswer("clarify",text);
      case "wait": return hold();
      case "skip":
        reply("您想跳过这道题吗？跳过后不能返回。");
        return choose("跳过会记为未作答。","确认跳过",()=>submitAnswer("skip"),"继续作答",resume);
      case "restart":
        if(!Voice.hasClip())return reply("好的，请重新开始回答。");
        return choose("重新回答会清除本题已录内容。","确认重录",restart,"保留回答",resume);
      case "finish":
        if(Voice.hasClip())return choose("要提交已录好的回答吗？","确认提交",()=>submitAnswer(),"继续补充",resume);
        return reply("还没有录到回答，您可以继续说。");
      case "confirm":
        return choose("刚才这段话需要计入回答吗？","计入回答",resume,"只是在交流",()=>{
          Voice.dropPart(partCount);controls();queueMicrotask(arm);
          hint("这段没有计入回答。可以继续说，或点击重听题目。");
        });
    }
    if(intent==="answer" && transcriptWarning && Voice.hasClip()){
      $("#currentPrompt").textContent="请核对识别结果\n"+text;
      $("#currentPrompt").scrollTop=0;
      const restore=()=>{$("#currentPrompt").textContent=state.question.question;};
      return choose(transcriptWarning+"，请核对后再提交。","确认提交",()=>{restore();submitAnswer();},"重录这段",()=>{
        restore();Voice.dropPart(partCount);resume();
      });
    }
    if(reason==="pause"||reason==="limit"||Voice.atLimit())return resume();
    if(reason==="auto" && (!autoMode || document.hidden))return resume();
    if(reason==="auto"){
      if(intent!=="answer"||complete!==true)return listenForMore();
      allowSupplement();queueMicrotask(arm);return;
    }
    if(reason==="silence"&&complete!==true)return resume();
    if(reason==="silence" || document.hidden)return schedule();
    submitAnswer();
  }

  async function submitAnswer(action,asked,retried=false){
    if(submitting || opening || state.busy || Voice.isRecording() || Voice.isProcessing())return;
    const clip=action?null:Voice.answerClip();
    if(!action && !clip)return resume();
    controls();
    Voice.disarm();
    submitting=state.busy=true;
    autoButton.disabled=true;
    Voice.stopSpeaking();
    Studio.thinking(true);
    el.micBtn.disabled=true;
    $("#micLabel").textContent="提交中";
    el.micBtn.setAttribute("aria-label","提交中");
    const last=action!=="clarify"&&state.progress?.total>0&&state.progress.number===state.progress.total;
    const label=action==="clarify"?"正在换个说法…":last?"正在处理本题…":"正在准备下一题…";
    hint(label);
    const thinking=addThinking(label);
    const owner=state.token,id=state.current.id,turn=state.turnId;
    const sameTurn=()=>owner===state.token && state.current?.id===id && state.turnId===turn;
    let phase=label;
    const started=Date.now();
    const waitNotice=setInterval(()=>{
      if(!sameTurn())return;
      const elapsed=Math.floor((Date.now()-started)/1000);
      const status=phase+" 已等待 "+elapsed+" 秒";
      thinking.querySelector(".think-text").textContent=status;
      hint(status+"，请保持页面打开。");
    },5000);
    let timer,watching=last;
    const checkReport=async()=>{
      if(!watching||!sameTurn())return;
      try{
        const progress=await api("/api/candidate/interviews/"+id+"/progress");
        if(!watching||!sameTurn())return;
        if(progress.reporting){
          stopProctoring(true);
          phase="正在生成报告…";
          thinking.querySelector(".think-text").textContent=phase;
          hint(phase);
          return;
        }
        if(progress.turnId!==turn)return;
      }catch{}
      if(watching&&sameTurn())timer=setTimeout(checkReport,1500);
    };
    try{
      const payload=action?{action,question:asked}:{parts:Voice.parts(),audio:await blobToDataUrl(clip.blob),
        durationMs:clip.durationMs,mime:clip.mime,speech:clip.speechFeatures,inputMode:"voice"};
      if(!sameTurn())return;
      payload.turnId=turn;
      if(last)timer=setTimeout(checkReport,900);
      const data=await api("/api/candidate/interviews/"+id+"/turn","POST",payload,window.AbortSignal?.timeout?.(90000));
      if(!sameTurn())return;
      // 代理有时返回状态 200 的错误页。只有拿到有效进度或报告才清除录音。
      if(data?.completed!==true && (!data?.question?.question || data.turnId!==(action==="clarify"?turn:turn+1))
        || data?.completed===true&&!data.report)throw Error("未收到有效的保存结果");
      if(action==="clarify"){
        resume();
        reply(data.clarify || data.note || state.question.question);
        return;
      }
      window.VoiceDraft?.clear(data.turnId);
      state.turnId=data.turnId;
      Voice.clearClips();
      if(!action)toast("本题回答已保存");
      if(data.completed)return closingQuestions(data.report);
      renderQuestion(data.question,data.questionNumber,data.totalQuestions,Boolean(data.isFollowUp),data.note);
    }catch(error){
      if(error.status===401||!sameTurn())return;
      if(error.code==="STALE_TURN"||[403,404,409,410].includes(error.status)){
        choose("面试进度已变化，当前作答无法覆盖其他页面的提交。","刷新进度",()=>location.reload(),"返回列表",()=>loadMe());
      }else if(error.code==="VOICE_REQUIRED"){
        choose("录音校验失败，请重新录制本题。","重录本题",restart,"返回面试列表",()=>location.reload());
      }else{
        const offline=!action&&!retried&&!navigator.onLine;
        choose(offline?"录音尚未确认保存，联网后将在当前页面重试一次。":"请求未完成，您可以重试。","重试",()=>submitAnswer(action,asked),
          action?"继续回答":"恢复已提交进度",action?resume:()=>location.reload());
        if(offline){
          reconnect=()=>{
            reconnect=null;
            if(sameTurn() && Voice.hasClip() && !el.screenLive.classList.contains("hidden"))
              submitAnswer(null,null,true);
          };
        }
      }
    }finally{
      watching=false;clearTimeout(timer);clearInterval(waitNotice);
      thinking.remove();
      Studio.thinking(false);
      submitting=state.busy=false;
      el.micBtn.disabled=false;
      autoButton.disabled=false;
    }
  }

  function closingQuestions(report) {
    window.Preflight?.forget();
    cancelCountdown(); stopProctoring(true); setAuto(false); Voice.reset(); Studio.leave();
    const dialog=$("#questionsDialog"), options=$("#faqChoices"), reply=$("#faqReply");
    const faq=[
      ["本轮考察了哪些能力？", (report.dimensions||[]).filter(d=>d.questionCount>0).map(d=>d.name).join("、") || "请查看本轮报告的逐题记录。"],
      ["面试结果怎么确定？","AI 评分供参考，最终结论由招聘方人工复核。进度和下一轮安排请以招聘方通知为准。"],
      ["在哪里查看报告？","结束后可在「我的面试」中重新打开本轮报告。"],
      ["录音会保留多久？","面试须知说明的默认留存期为 90 天。如需提前删除，请联系招聘负责人。"]
    ];
    options.replaceChildren();reply.textContent="";
    for(const [q,a] of faq) {
      const button=document.createElement("button");button.textContent=q;
      button.onclick=()=>{reply.textContent=a;};options.appendChild(button);
    }
    $("#viewResults").onclick=()=>dialog.close();
    const timer=setTimeout(()=>dialog.close(),300000);
    dialog.onclose=()=>{clearTimeout(timer);finishReport(report);};
    dialog.showModal();
    if (Studio.speechEnabled()) {
      import("./opening.js?v=qa1").then(({lines})=>{
        if (dialog.open) return Voice.speak(lines.closing, false, "closing");
      }).catch(()=>{});
    }
  }

  async function finishReport(report) {
    stopProctoring();
    window.Voice.reset();
    el.chat.innerHTML = "";
    el.navTitle.textContent = "本轮报告";
    renderReport(report, { roundName: state.current?.roundName || report.roundName });
    show(el.screenReport);
    el.tabbar.classList.remove("hidden");
    el.navBack.classList.remove("hidden");
    await loadMe({ keepScreen: true }).catch(() => {});
  }

  // ---------- 报告 ----------
  async function openReport(interviewId) {
    try {
      const data = await api(`/api/candidate/interviews/${interviewId}`);
      if (!data.report) { toast("这场还没有生成报告。"); return; }
      el.navTitle.textContent = "本轮报告";
      renderReport(data.report, { roundName: data.roundName });
      show(el.screenReport);
      el.tabbar.classList.remove("hidden");
      el.navBack.classList.remove("hidden");
    } catch (error) { toast(error.message); }
  }

  function renderReportList() {
    const done = state.interviews.filter((item) => item.status === "completed");
    if (!done.length) {
      el.reportBody.innerHTML = `<p class="empty">还没有已完成的面试。完成一轮后，报告会出现在这里。</p>`;
      return;
    }
    el.reportBody.innerHTML = done.map((item) => `
      <div class="card" style="margin-bottom:12px; cursor:pointer" data-id="${item.id}">
        <div class="round-top">
          <div>
            <div class="round-name">${escapeHtml(item.role)} · ${escapeHtml(item.roundName)}</div>
            <div class="round-sub">${escapeHtml(item.roundSubtitle)}</div>
          </div>
          <div class="round-score">${item.total??(item.verdict==="待人工复核"?"待复核":"—")}${item.total==null?"":"<small>分</small>"}</div>
        </div>
        <div class="round-meta"><span>${escapeHtml(item.verdict || "")}</span></div>
      </div>
    `).join("");
    for (const card of el.reportBody.querySelectorAll("[data-id]")) {
      card.addEventListener("click", () => openReport(card.dataset.id));
    }
  }

  function renderMe() {
    const me = state.me;
    if (!me) { el.reportBody.innerHTML = `<p class="empty">未登录</p>`; return; }
    el.reportBody.innerHTML = `
      <div class="card">
        <p class="card-title">${escapeHtml(me.candidate.name)}</p>
        <div class="round-meta"><span>岗位：${escapeHtml(me.jobTitle || me.applications.map(a=>a.title).filter(Boolean).join("、") || "未关联")}</span></div>
        ${(me.skills || []).length ? `<div class="qa-tags">${me.skills.map((skill) => `<span>${escapeHtml(skill)}</span>`).join("")}</div>` : ""}
      </div>
      <div class="card" style="margin-top:12px">
        <p class="card-title">面试进度</p>
        ${me.interviews.map((item) => `<div class="round-meta" style="justify-content:space-between">
          <span>${escapeHtml(item.role)} · ${escapeHtml(item.roundName)}</span>
          <span>${statusText[item.status] || item.status}${item.total != null ? ` · ${item.total} 分` : ""}</span>
        </div>`).join("") || `<p class="card-hint">暂无记录</p>`}
      </div>
      <div class="card" style="margin-top:12px">
        <button class="btn secondary" id="logoutBtn">退出登录</button>
      </div>
    `;
    $("#logoutBtn").addEventListener("click", signOut);
  }

  function ring(score) {
    const radius = 58;
    const circumference = 2 * Math.PI * radius;
    const offset = circumference * (1 - Math.max(0, Math.min(100, score)) / 100);
    const color = score >= 75 ? "#07c160" : score >= 60 ? "#fa9d3b" : "#fa5151";
    return `<div class="ring">
      <svg width="132" height="132">
        <circle cx="66" cy="66" r="${radius}" fill="none" stroke="#eef0f3" stroke-width="10"/>
        <circle cx="66" cy="66" r="${radius}" fill="none" stroke="${color}" stroke-width="10" stroke-linecap="round"
          stroke-dasharray="${circumference}" stroke-dashoffset="${offset}"/>
      </svg>
      <div class="val"><b style="color:${color}">${score}</b><span>综合得分</span></div>
    </div>`;
  }

  // 四项能力雷达图。候选人端要一眼看懂「哪块塌了」，所以标签直接带分值。
  // 未考察的维度按 0 画、分值写「未考察」，避免被当成考了 0 分。
  function radarSvg(dimensions) {
    const list = (dimensions || []).slice(0, 5);
    if (list.length < 3) return "";
    const cx = 160, cy = 118, R = 70;
    const n = list.length;
    const at = (index, ratio) => {
      const angle = -Math.PI / 2 + (Math.PI * 2 * index) / n;
      return [cx + Math.cos(angle) * R * ratio, cy + Math.sin(angle) * R * ratio];
    };
    const polygon = (ratio) => list.map((_, i) => at(i, ratio).map((v) => v.toFixed(1)).join(",")).join(" ");
    const area = list.map((item, i) => at(i, Math.max(0, Math.min(100, item.score ?? 0)) / 100).map((v) => v.toFixed(1)).join(",")).join(" ");
    const anchor = n===5?["middle","start","start","end","end"]:["middle", "start", "middle", "end"];
    const shift = n===5?[[0,-18],[5,1],[6,12],[-6,12],[-5,1]]:[[0, -18], [8, 4], [0, 18], [-8, 4]];
    return `<svg viewBox="0 0 320 244" class="radar" role="img" aria-label="能力雷达图">
      <g class="radar-grid">
        ${[0.25, 0.5, 0.75, 1].map((ratio) => `<polygon points="${polygon(ratio)}" />`).join("")}
        ${list.map((_, i) => { const [x, y] = at(i, 1); return `<line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" />`; }).join("")}
      </g>
      <polygon class="radar-area" points="${area}" />
      ${list.map((item, i) => { const [x, y] = at(i, Math.max(0, Math.min(100, item.score ?? 0)) / 100); return `<circle class="radar-dot" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3" />`; }).join("")}
      ${list.map((item, i) => {
        const [x, y] = at(i, 1);
        return `<text x="${(x + shift[i][0]).toFixed(1)}" y="${(y + shift[i][1]).toFixed(1)}" text-anchor="${anchor[i]}">
          <tspan>${escapeHtml(item.name)}</tspan>
          <tspan class="num" x="${(x + shift[i][0]).toFixed(1)}" dy="14">${item.score == null ? "未考察" : item.score}</tspan>
        </text>`;
      }).join("")}
    </svg>`;
  }

  function renderReport(report, meta = {}) {
    const verdictClass = report.verdict?.code === "no" ? "no" : ["hold","review"].includes(report.verdict?.code) ? "hold" : "";
    const dimensions = (report.dimensions || []).map((item) => {
      // 没抽到题的维度不给分，报告里如实写「本轮未考察」，不用平均分糊过去。
      if (item.score == null) {
        return `<div class="dim">
          <div class="dim-top"><span>${escapeHtml(item.name)}</span><span>${item.needsReview?"待复核":"本轮未考察"}</span></div>
          <div class="dim-bar"><i style="width:0%"></i></div>
        </div>`;
      }
      const cls = item.score >= 75 ? "" : item.score >= 60 ? "mid" : "low";
      return `<div class="dim">
        <div class="dim-top"><span>${escapeHtml(item.name)}</span><span>${item.score} / 100</span></div>
        <div class="dim-bar"><i class="${cls}" style="width:${item.score}%"></i></div>
      </div>`;
    }).join("");

    const questions = (report.questions || []).map((item) => {
      const cls = item.score >= 3 ? "" : item.score === 2 ? "mid" : "low";
      const tags = [
        ...(item.covered || []).slice(0, 4).map((text) => `<span class="hit">${escapeHtml(text).slice(0, 24)}</span>`),
        ...(item.missed || []).slice(0, 3).map((text) => `<span class="miss">${report.scoringRule?.assessment==="bands"?"工作影响":"可补充"} · ${escapeHtml(text)}</span>`)
      ].join("");
      const chain = report.scoringRule?.version===2 || item.firstAnswerScore == null ? "" : ` · <span class="chain">首答 ${item.firstAnswerScore} · 追问 ${item.followUpScore == null ? "未追问" : item.followUpScore}${item.supplement ? " · 补 1 档" : ""}</span>`;
      const evidence = (item.evidence || []).length
        ? `<div class="qa-detail" style="color:#666">原话：${item.evidence.map((text) => `「${escapeHtml(text).slice(0, 40)}${text.length > 40 ? "…" : ""}」`).join(" ")}</div>`
        : "";
      const followUps = (item.followUps || []).length
        ? `<div class="qa-detail" style="color:#666">追问 ${item.followUps.length} 次：${item.followUps.map((follow) => `「${escapeHtml(follow.question).slice(0, 30)}${follow.question.length > 30 ? "…" : ""}」`).join(" ")}</div>`
        : "";
      return `<div class="qa">
        <div class="qa-head">
          <span class="qa-score ${cls}">${item.score==null?"待复核":item.points!=null?item.points+" / 100"+(report.scoringRule?.assessment==="bands"?" · "+escapeHtml(item.levelText):""):item.score+" / 4"}</span>
          <div class="qa-q">${escapeHtml(item.question)}</div>
        </div>
        <p class="qa-meta">${escapeHtml(item.displayTopic || item.topic || "")}${item.dimension ? ` · ${escapeHtml(item.displayDimension || item.dimension)}` : ""}${chain}</p>
        ${item.scoreReason ? `<div class="qa-detail" style="color:#8a8f99">计分依据：${escapeHtml(item.scoreReason)}</div>` : ""}
        <div class="qa-detail">${escapeHtml(item.feedback || "")}</div>
        ${tags ? `<div class="qa-tags">${tags}</div>` : ""}
        ${evidence}${followUps}
      </div>`;
    }).join("");

    const drills = (report.drills || []).map((drill, index) => `
      <div class="drill">
        <div class="drill-head"><b>${index + 1}. ${escapeHtml(drill.topic || "本题")}</b></div>
        ${drill.gap ? `<p class="drill-line"><span class="drill-tag">缺口</span>${escapeHtml(drill.gap)}</p>` : ""}
        ${drill.action ? `<p class="drill-line"><span class="drill-tag">怎么练</span>${escapeHtml(drill.action)}</p>` : ""}
        ${drill.standard ? `<p class="drill-line"><span class="drill-tag">达标</span>${escapeHtml(drill.standard)}</p>` : ""}
      </div>`).join("");

    el.reportBody.innerHTML = `
      <div class="score-hero">
        ${report.total==null?"":ring(report.total)}
        <div class="verdict ${verdictClass}">${escapeHtml(report.verdict?.label || "已完成")}</div>
        <p class="card-hint" style="padding: 0 12px">${escapeHtml(report.verdict?.hint || "")}</p>
      </div>
      <div class="card">
        <p class="card-title">${escapeHtml(meta.roundName || report.roundName || "")} · 四项能力</p>
        <div class="radar-wrap">${report.total==null?"":radarSvg(report.dimensions)}</div>
        ${dimensions}
        <p class="rule-note"><b>评分规则 · ${escapeHtml(report.scoringRule?.name || "首答为主、追问补充")}</b>${escapeHtml(report.scoringRule?.desc || "")}</p>
      </div>
      <div class="card" style="margin-top:12px">
        <p class="card-title">整体判断</p>
        <p class="qa-detail">${escapeHtml(report.summary || "")}</p>
        ${(report.strengths || []).length ? `<p class="card-title" style="margin-top:14px">亮点</p><ul class="bullets">${report.strengths.map((text) => `<li>${escapeHtml(text)}</li>`).join("")}</ul>` : ""}
        ${(report.risks || []).length ? `<p class="card-title" style="margin-top:14px">要补的短板</p><ul class="bullets">${report.risks.map((text) => `<li>${escapeHtml(text)}</li>`).join("")}</ul>` : ""}
      </div>
      ${drills ? `<div class="card" style="margin-top:12px">
        <p class="card-title">复练建议</p>
        ${drills}
      </div>` : ""}
      <div class="card" style="margin-top:12px">
        <p class="card-title">逐题点评</p>
        ${questions}
      </div>
    `;
  }

  // ---------- 事件 ----------
  $("#accountPassword").onkeydown=e=>{if(e.key==="Enter"&&!el.loginBtn.disabled)login();};
  el.loginBtn.addEventListener("click", login);
  el.name.addEventListener("keydown", (event) => { if (event.key === "Enter") login(); });
  el.phone.addEventListener("input", () => { el.phone.value = el.phone.value.replace(/\D/g, "").slice(0, 11); });

  el.micBtn.addEventListener("click",record);
  $("#repeatCurrent").onclick=()=>{
    if(opening||submitting||state.busy||!state.question)return;
    if(Voice.isRecording()||Voice.isProcessing())return hint("正在录音或识别，结束后可以重听。");
    if(Voice.hasPendingAudio()||el.micBtn.hidden)return hint("请先处理当前录音或确认操作。");
    replayQuestion();
  };

  el.navBack.addEventListener("click", () => setTab("list"));
  for (const button of el.tabbar.querySelectorAll("button")) {
    button.addEventListener("click", () => setTab(button.dataset.tab));
  }

  // ---------- 启动 ----------
  window.Voice.init({
    token: state.token,
    onListening: echo=>{
      if(supplementTimer)return;
      hint(Voice.hasClip()?"已保留这段回答，可继续说，或说“回答完毕”。":echo?"可以直接插话，讲完后自动提交。":"听完后直接说，播报中可点麦克风打断。");
      $("#micLabel").textContent="立即回答";
      el.micBtn.setAttribute("aria-label","立即回答");
    },
    onAutoFailure: ()=>{
      setAuto(false);
      hint("免按键不可用，请点击开始回答。");
    },
    onRecording: (recording) => {
      if(recording) controls();
      el.screenLive.classList.toggle("listening",recording);
      $("#micLabel").textContent=recording?"回答完毕":Voice.hasClip()?"继续回答":"开始回答";
      el.micBtn.setAttribute("aria-label",$("#micLabel").textContent);
      el.micBtn.classList.toggle("recording", recording);
      el.wave.classList.toggle("hidden", !recording);
      if (recording) el.micTimer.firstChild.textContent = "00:00";
    },
    onTimer: (text) => { el.micTimer.firstChild.textContent = text; },
    onRecognizing: active=>{
      clearTimeout(recognitionTimer);
      el.micBtn.disabled=active||submitting;
      autoButton.disabled=active||submitting;
      const label=active?"识别中":Voice.hasClip()?"继续回答":"开始回答";
      $("#micLabel").textContent=label;
      el.micBtn.setAttribute("aria-label",label);
      if(active)recognitionTimer=setTimeout(()=>hint("录音已保留，仍在识别，请保持页面打开。"),5000);
    },
    onHint: (text) => { el.micHint.textContent = text; },
    onTranscript: spoken,
    onFailure: failure,
    onRecovered: ()=>{
      controls();
      hint("继续播报，您可以听完再回答。");
      queueMicrotask(arm);
    },
    onDiscard: resume
  });

  (async () => {
    const params=new URLSearchParams(location.search);
    if(!state.token){show(el.screenLogin);return;}
    try{await loadMe();}catch{show(el.screenLogin);return;}
    // 深链：?view=report&id=xxx 直接打开某轮报告，?view=live&id=xxx 直接进入某轮面试。
    const view = params.get("view");
    const id = params.get("id");
    if (view === "report" && id) await openReport(id);
    if (view === "live" && id) {
      const item=state.interviews.find(item=>item.id===id);
      if (item?.status==="completed") await openReport(id);
      else if(item) askConsent(id);
    }
  })();
})();
