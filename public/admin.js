// 管理端（HR / 面试官）。与候选人端共用后端，但走的是另一套接口：
//   /api/auth/*        登录与会话（Cookie）
//   /api/admin/jobs    岗位与知识库
//   /api/admin/candidates、/api/admin/interviews 面试安排与报告
// 候选人永远进不来这里；面试官只能看报告、写人工评价，不能改岗位与知识库。
(function () {
  const $ = (selector) => document.querySelector(selector);
  const state = {
    user: null,
    view: "overview",
    params: {},
    jobs: [],
    candidates: [],
    kb: null,
    kbRound: "r1"
  };

  const el = {
    loginView: $("#loginView"), appView: $("#appView"), content: $("#content"),
    pageTitle: $("#pageTitle"), topbarActions: $("#topbarActions"), navList: $("#navList"),
    whoName: $("#whoName"), whoRole: $("#whoRole"), avatar: $("#avatar"),
    drawer: $("#drawer"), drawerMask: $("#drawerMask"), drawerTitle: $("#drawerTitle"), drawerBody: $("#drawerBody"),
    toast: $("#toast")
  };

  // ---------- 基础 ----------
  function toast(text) {
    el.toast.textContent = text;
    el.toast.classList.add("show");
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => el.toast.classList.remove("show"), 2400);
  }

  const esc = (value) => String(value ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#039;");

  async function api(path, method = "GET", payload) {
    const response = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: payload ? JSON.stringify(payload) : undefined
    });
    const data = await response.json().catch(() => ({}));
    if (response.status === 401) { showLogin(); throw new Error("登录已过期，请重新登录。"); }
    if (!response.ok) {
      // 附带业务码：删除接口要靠 code 判断是「名下有面试」还是真的失败。
      const error = new Error(data.error || "请求失败");
      error.code = data.code || "";
      error.interviews = data.interviews ?? null;
      throw error;
    }
    return data;
  }

  const can = (permission) => (state.user?.permissions || []).includes(permission);
  const scoreClass = (value, round) => value == null ? ""
    : value >= (round === "r3" ? 70 : 75) ? "good" : value >= (round === "r3" ? 55 : 60) ? "mid" : "low";
  const roundClass = (value) => (value == null ? "" : value >= 3 ? "" : value === 2 ? "mid" : "low");

  // ---------- 文件与解析 ----------
  // 前端只把文件转成 base64，提文本与结构化都在后端做：
  // unpdf / mammoth 在 Node 侧行为一致，扫描件、加密 PDF 也能返回可读的错误提示。
  const MAX_UPLOAD_MB = 5;
  const DOC_ACCEPT = ".pdf,.docx,.txt,.md";

  function fileToPayload(file) {
    if (!file) return Promise.reject(new Error("没有选择文件。"));
    if (file.size > MAX_UPLOAD_MB * 1024 * 1024) return Promise.reject(new Error(`文件不能超过 ${MAX_UPLOAD_MB}MB。`));
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve({ name: file.name, data: String(reader.result || "") });
      reader.onerror = () => reject(new Error("读取文件失败，请重试。"));
      reader.readAsDataURL(file);
    });
  }

  function pickFile(accept) {
    return new Promise((resolve) => {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = accept;
      input.onchange = () => resolve(input.files?.[0] || null);
      input.click();
    });
  }

  // 结构化结果预览：先让人确认「拆对了」再保存，避免错误拆解固化进库。
  function profileCard(profile, { jd = false } = {}) {
    if (!profile) return "";
    const line = (label, text) => (text ? `<p class="hint" style="margin:6px 0"><b>${label}：</b>${esc(text)}</p>` : "");
    const chips = (label, items) => (items || []).length
      ? `<p class="card-title" style="margin-top:12px">${label}</p>
         <div class="chips" style="margin-top:4px">${items.map((item) => `<span>${esc(item)}</span>`).join("")}</div>`
      : "";
    if (jd) {
      return `<div class="card" style="margin-top:12px">
        <p class="card-title">JD 解析结果 <span class="muted" style="font-weight:400">硬性要求拆错的话，出题会跟着跑偏</span></p>
        ${line("岗位", profile.title)}
        ${line("职级", profile.level)}
        ${chips("硬性要求", profile.mustHave)}
        ${chips("加分项", profile.niceToHave)}
        ${chips("考察关键词", profile.keywords)}
      </div>`;
    }
    const base = [profile.years ? `${profile.years} 年经验` : "", profile.seniority, profile.degree].filter(Boolean).join(" · ");
    return `<div class="card" style="margin-top:12px">
      <p class="card-title">简历解析结果 <span class="muted" style="font-weight:400">${profile.method?.startsWith("rule") ? "规则兜底（未配置模型）" : "大模型结构化"}</span></p>
      ${line("基本判断", base)}
      ${chips("技能", (profile.skills || []).slice(0, 14))}
      ${(profile.projects || []).length ? `<p class="card-title" style="margin-top:12px">项目与工作经历</p>${profile.projects.slice(0, 4).map((project) => `
        <div class="qa-item"><div class="q"><b>${esc(project.name)}</b> ${esc(project.role || "")}</div>
          <div class="meta">${esc((project.summary || "").slice(0, 90))}</div>
          ${(project.metrics || []).length ? `<div class="chips">${project.metrics.slice(0, 4).map((metric) => `<span class="hit">${esc(metric)}</span>`).join("")}</div>` : ""}
        </div>`).join("")}` : ""}
      ${chips("待核实（会变成追问方向）", profile.gaps)}
    </div>`;
  }

  // 四项能力雷达图。纯 SVG，不引图表库：维度固定 4 个，需求就是「一眼看出哪块塌了」。
  // 未考察的维度按 0 画，但把分值写成「—」，否则会被误读成考了 0 分。
  function radarSvg(dimensions) {
    const list = (dimensions || []).slice(0, 5);
    if (list.length < 3) return "";
    const cx = 160, cy = 122, R = 74;
    const n = list.length;
    const at = (index, ratio) => {
      const angle = -Math.PI / 2 + (Math.PI * 2 * index) / n;
      return [cx + Math.cos(angle) * R * ratio, cy + Math.sin(angle) * R * ratio];
    };
    const polygon = (ratio) => list.map((_, i) => at(i, ratio).map((v) => v.toFixed(1)).join(",")).join(" ");
    const area = list.map((item, i) => at(i, Math.max(0, Math.min(100, item.score ?? 0)) / 100).map((v) => v.toFixed(1)).join(",")).join(" ");
    const anchor = n===5?["middle","start","start","end","end"]:["middle", "start", "middle", "end"];
    const shift = n===5?[[0,-18],[5,1],[6,12],[-6,12],[-5,1]]:[[0, -18], [8, 4], [0, 18], [-8, 4]];
    return `<svg viewBox="0 0 320 250" class="radar" role="img" aria-label="能力雷达图">
      <g class="radar-grid">
        ${[0.25, 0.5, 0.75, 1].map((ratio) => `<polygon points="${polygon(ratio)}" />`).join("")}
        ${list.map((_, i) => { const [x, y] = at(i, 1); return `<line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" />`; }).join("")}
      </g>
      <polygon class="radar-area" points="${area}" />
      ${list.map((item, i) => { const [x, y] = at(i, Math.max(0, Math.min(100, item.score ?? 0)) / 100); return `<circle class="radar-dot" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3" />`; }).join("")}
      ${list.map((item, i) => {
        const [x, y] = at(i, 1);
        return `<text x="${(x + shift[i][0]).toFixed(1)}" y="${(y + shift[i][1]).toFixed(1)}" text-anchor="${anchor[i]}">
          <tspan>${esc(item.name)}</tspan>
          <tspan class="num" x="${(x + shift[i][0]).toFixed(1)}" dy="14">${item.score == null ? "未考察" : item.score}</tspan>
        </text>`;
      }).join("")}
    </svg>`;
  }

  // 单题计分链路：首答 → 追问 → 计分，让「补了几档、为什么补」一眼可查。
  // 追问三型的展示名：报告里要能看出「这题是我给了方向才答出来的」。
  const FOLLOWUP_LABELS = { clarify:"疑点核实", verify:"经历核对", deepen: "深挖", hint: "降维", confirm: "确认" };

  function scoreChain(item) {
    if(item.judgedBy==="human")return "人工复核完成";
    if(item.judgedBy==="review"||item.score==null)return "等待复核";
    if(item.judgedBy==="skip")return "已跳过";
    if(item.criteria)return (item.reviewed?"已自动复评":"语义评估")+" · 置信度"+(item.confidence==="high"?"高":"中");
    const hint = item.hintFollowUps || 0;
    // 只有降维追问时，followUpScore 为空——不能显示成「未追问」，那会盖掉「给过提示」这个事实。
    const follow = item.followUpScore == null
      ? (hint ? `仅降维 ${hint} 次` : "未追问")
      : `${item.followUpScore} 档`;
    const tail = item.supplement > 0 ? `<i class="plus">+${item.supplement}</i>` : "";
    return `<span class="chain">首答 <b>${item.firstAnswerScore ?? 0}</b> 档 <i>→</i> 追问 <b>${follow}</b> <i>→</i> 计 <b>${item.score}</b> 档${tail}</span>`;
  }

  // ---------- 会话 ----------
  function showLogin() {
    state.user = null;
    hideDrawer();
    $("#profileMenu").close("cancel");
    el.loginView.classList.remove("hidden");
    el.appView.classList.add("hidden");
  }

  async function boot() {
    try {
      const data = await api("/api/auth/me");
      enter(data.user);
    } catch { showLogin(); }
  }

  function enter(user) {
    state.user = user;
    el.loginView.classList.add("hidden");
    el.appView.classList.remove("hidden");
    el.whoName.textContent = user.name;
    el.whoRole.textContent = user.role === "admin" ? "管理员" : "面试官";
    el.avatar.textContent = user.name.slice(0, 1);
    $("#navUsers").classList.toggle("hidden", !can("users:manage"));
    $("#profileUsers").classList.toggle("hidden", !can("users:manage"));
    $("#profileButton").textContent = el.avatar.textContent;
    $("#profileTitle").textContent = user.name;
    $("#profileRole").textContent = el.whoRole.textContent;
    // hash 路由：#/jobs、#/job/<id>，刷新后能停在原地。
    const hash = location.hash.replace(/^#\/?/, "");
    const [view, param] = hash.split("/");
    navigate(view || "overview", param ? { id: param } : {});
  }

  // 浏览器前进/后退与直接改 hash 都要能切视图。
  window.addEventListener("hashchange", () => {
    if (!state.user) return;
    const hash = location.hash.replace(/^#\/?/, "");
    const [view, param] = hash.split("/");
    navigate(view || "overview", param ? { id: param } : {});
  });

  function setHash(view, params) {
    const next = `#/${view}${params?.id ? `/${params.id}` : ""}`;
    if (location.hash !== next) history.replaceState(null, "", next);
  }

  async function login() {
    const username = $("#username").value.trim();
    const password = $("#password").value;
    if (!username || !password) { $("#loginMsg").textContent = "请输入账号与密码。"; return; }
    const button = $("#loginBtn");
    button.disabled = true;
    button.textContent = "登录中…";
    try {
      const data = await api("/api/auth/login", "POST", { username, password });
      $("#loginMsg").textContent = "";
      enter(data.user);
    } catch (error) {
      $("#loginMsg").textContent = error.message;
    } finally {
      button.disabled = false;
      button.textContent = "登录";
    }
  }

  // ---------- 路由 ----------
  const TITLES = {
    overview: "总览", jobs: "岗位与知识库", job: "技能知识库",
    candidates: "候选人", assignments: "面试安排", reports: "面试报告",
    users: "账号与审计"
  };

  function navigate(view, params = {}) {
    if (el.drawer.classList.contains("show")) hideDrawer();
    window.scrollTo(0, 0);
    el.content.scrollTop = 0;
    el.topbarActions.replaceChildren();
    state.view = view;
    state.params = params;
    setHash(view, params);
    el.pageTitle.textContent = TITLES[view] || "总览";
    for (const button of el.navList.querySelectorAll(".nav-item")) {
      const active = button.dataset.view === (view === "job" ? "jobs" : view);
      button.classList.toggle("active", active);
      if (active) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    }
    el.content.innerHTML = `<div class="empty"><span class="spinner"></span></div>`;
    const render = {
      overview: renderOverview, jobs: renderJobs, job: renderJobDetail,
      candidates: renderCandidates, assignments: renderAssignments,
      reports: renderReports, users: renderUsers
    }[view] || renderOverview;
    const task = render().catch((error) => {
      el.content.innerHTML = `<div class="card"><p class="muted">加载失败：${esc(error.message)}</p></div>`;
    });
    // #/reports/<id> 直接打开某场报告：面试官之间可以直接发链接，不必让对方再翻列表。
    if (view === "reports" && params.id) task.then(() => openReport(params.id));
  }

  // ---------- 总览 ----------
  async function refreshBalance() {
    const box=$("#modelBalance");
    if(!box||box.hidden||!can("settings:manage")||box.dataset.busy)return;
    box.dataset.busy="1";
    const button=box.querySelector("button");
    button.disabled=true;
    try {
      const info=await api("/api/admin/settings/balance").catch(()=>({state:"unknown"}));
      if(!box.isConnected||!can("settings:manage"))return;
      if(info.state==="unsupported"){box.remove();return;}
      const messages={
        ok:["green","余额充足"],low:["warn","余额偏低，请及时充值"],
        empty:["red","余额不足，自动评分受影响。请充值后刷新"],
        unknown:["warn","暂时无法查询余额，请稍后重试"],
        unconfigured:["warn","未配置评分模型"]
      };
      const [color,label]=messages[info.state]||messages.unknown;
      const badge=box.querySelector(".badge");
      badge.className="badge "+color;
      badge.textContent=label;
      const balances=(info.balances||[]).map(b=>b.currency+" "+b.amount.toFixed(2)+"（预警线 "+b.threshold+"）");
      if(info.checkedAt)balances.push("查询于 "+new Date(info.checkedAt).toLocaleTimeString());
      box.querySelector(".muted").textContent=balances.join(" · ");
    } finally {
      button.disabled=false;
      delete box.dataset.busy;
    }
  }
  setInterval(()=>{if(!document.hidden)refreshBalance();},60000);
  document.addEventListener("visibilitychange",()=>{if(!document.hidden)refreshBalance();});
  async function renderOverview() {
    el.topbarActions.innerHTML = "";
    const data = await api("/api/overview");
    if(state.view!=="overview"||!state.user)return;
    const stats = [
      { label: "岗位", value: data.counts.jobs, unit: "个" },
      { label: "知识库知识点", value: data.counts.kbTopics, unit: "条" },
      { label: "候选人", value: data.counts.candidates, unit: "人" },
      { label: "面试场次", value: data.counts.interviews, unit: `已完成 ${data.counts.completed}` }
    ];
    el.content.innerHTML = `
      ${can("settings:manage")?`<div id="modelBalance" class="card" style="display:flex;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:16px">
        <strong>评分账户</strong><span class="badge" role="status">查询中</span><span class="muted"></span>
        <button type="button" class="btn small" style="margin-left:auto">刷新余额</button>
      </div>`:""}
      <div class="grid-4">${stats.map((item) => `
        <div class="stat"><div class="label">${item.label}</div>
          <div class="value">${item.value}<small>${item.unit}</small></div></div>`).join("")}
      </div>
      <div class="grid-2" style="margin-top:16px">
        <div class="card">
          <p class="card-title">各轮次表现</p>
          <table class="table">
            <thead><tr><th>轮次</th><th>场次</th><th>平均分</th><th>达标率</th></tr></thead>
            <tbody>${data.byRound.map((item) => `
              <tr><td>${esc(item.name)}</td><td>${item.count}</td>
                <td class="score ${scoreClass(item.average, item.round)}">${item.average ?? "-"}</td>
                <td>${item.passRate == null ? "-" : `${item.passRate}%`}</td></tr>`).join("")}
            </tbody>
          </table>
        </div>
        <div class="card">
          <p class="card-title">最近面试</p>
          ${data.recent.length ? `<table class="table records recent"><tbody>${data.recent.map((item) => `
            <tr><td data-label="候选人" class="name">${esc(item.candidateName)}</td>
              <td data-label="岗位" class="muted">${esc(item.jobTitle)}</td>
              <td data-label="轮次">${esc(item.roundName)}</td>
              <td data-label="得分" class="score ${scoreClass(item.total, item.round)}">${item.total ?? "-"}</td>
              <td data-label="状态"><span class="badge ${item.status === "completed" ? "green" : "warn"}">${item.status === "completed" ? "已完成" : item.status === "in_progress" ? "进行中" : "待开始"}</span></td>
            </tr>`).join("")}</tbody></table>` : `<p class="empty">还没有面试记录</p>`}
        </div>
      </div>`;
    $("#modelBalance button")?.addEventListener("click",refreshBalance);
    refreshBalance();
  }

  // ---------- 岗位 ----------
  async function browseLibrary(){
    let groups;
    try { groups=await api("/api/kb/library"); }
    catch(error){toast(error.message);return;}
    const levels=["全部难度","基础","进阶","专家"];
    const rows=groups.flatMap(g=>g.questions.map(q=>({...q,group:g})));
    el.drawerTitle.textContent="技术题库 · "+rows.length+" 题";
    el.drawerBody.innerHTML=`
      <a class="btn" href="/api/kb/library.xlsx" download>导出全部技术题 · Excel</a>
      <p class="hint">根据公开面经和技术面试指南整理的原创场景题。参考资料仅对应方向，不代表企业官方题目。</p>
      <div class="field"><label for="libGroup">岗位方向</label><select id="libGroup"><option value="">全部方向</option>
        ${groups.map(g=>`<option value="${esc(g.key)}">${esc(g.title)} · ${g.questions.length}</option>`).join("")}</select></div>
      <div class="field"><label for="libLevel">难度</label><select id="libLevel">${levels.map((x,i)=>`<option value="${i}">${x}</option>`).join("")}</select></div>
      <div class="field"><label for="libSearch">搜索考点、题干或关键词</label><input id="libSearch" type="search" placeholder="例如 线程池、RAG、渲染"></div>
      <div id="libResults"></div>`;
    const draw=(limit=30)=>{
      const key=$("#libGroup").value,level=Number($("#libLevel").value),term=$("#libSearch").value.trim().toLowerCase();
      const matches=rows.filter(q=>(!key||key===q.group.key)&&(!level||q.level===level)&&
        [q.group.title,q.topic,q.question,q.followUp,q.oral?.question,q.oral?.followUp,q.guide,...q.keywords].join(" ").toLowerCase().includes(term));
      const refs=groups.find(g=>g.key===key)?.refs||[];
      $("#libResults").innerHTML=`
        ${refs.length?`<p class="hint">方向参考 · ${refs.map(([title,url])=>`<a href="${esc(url)}" target="_blank" rel="noreferrer">${esc(title)}</a>`).join(" / ")}</p>`:""}
        <p class="muted">匹配 ${matches.length} 题</p>
        ${matches.slice(0,limit).map(q=>`<article class="card">
          <span class="badge">${esc(q.group.title)} · ${levels[q.level]}</span> <strong>${esc(q.topic)}</strong>
          <p>${esc(q.oral?.question||q.question)}</p>
          <details><summary>查看原题、追问与评分要点</summary>
          ${q.oral?`<p>原题 · ${esc(q.question)}</p><p>口语备用追问 · ${esc(q.oral.followUp)}</p>`:""}<p>追问 · ${esc(q.followUp)}</p><p>要点 · ${esc(q.guide)}</p>
          ${q.reference?`<p>通俗示例 · ${esc(q.reference.plain)}</p><p>等价解释 · ${esc(q.reference.alternate)}</p>
          <p>错误示例 · ${esc(q.reference.wrong)}</p><p>补充依据 · ${esc(q.reference.bonus)}</p><p>示例仅供参考，术语不计分。</p>`:""}</details>
        </article>`).join("")}
        ${matches.length>limit?'<button class="btn" id="moreQuestions">继续显示 30 题</button>':""}`;
      $("#moreQuestions")?.addEventListener("click",()=>draw(limit+30));
    };
    for(const id of ["libGroup","libLevel","libSearch"])$("#"+id).addEventListener("input",()=>draw());
    draw();
    showDrawer();
  }

  el.drawerBody.addEventListener("input",event=>{
    if(event.target.id!=="memoryFilter")return;
    const query=event.target.value.trim().toLowerCase();
    let count=0;
    for(const row of el.drawerBody.querySelectorAll("[data-memory-row]")){
      row.hidden=!row.textContent.toLowerCase().includes(query);
      if(!row.hidden)count++;
    }
    el.drawerBody.querySelector("#noMemoryMatch").hidden=count>0;
  });
  el.drawerBody.addEventListener("click", event=>{
    const button=event.target.closest("[data-verify-audio]");
    if(!button)return;
    const record=document.getElementById("recording-"+button.dataset.verifyAudio);
    if(record){record.focus({preventScroll:true});record.scrollIntoView({block:"center"});}
  });

  async function renderJobs() {
    state.jobs = await api("/api/jobs");
    el.topbarActions.innerHTML = can("jobs:manage")
      ? `<button class="btn primary" id="newJobBtn">新建岗位</button>`
      : "";
    if(can("kb:manage")){
      el.topbarActions.insertAdjacentHTML("afterbegin",'<button class="btn" id="browseLibrary">技术题库</button>');
      $("#browseLibrary").addEventListener("click",browseLibrary);
    }
    $("#newJobBtn")?.addEventListener("click", () => openJobForm());

    el.content.innerHTML = `
      <div class="card">
        <p class="card-title">岗位列表 <span class="muted" style="font-weight:400">知识库由 JD 生成，同一岗位所有候选人共用同一套考察标准</span></p>
        <div class="table-wrap">
          <table class="table records jobs">
            <thead><tr><th>岗位</th><th>职级</th><th>JD 字数</th><th>知识库</th><th style="width:260px">操作</th></tr></thead>
            <tbody>${state.jobs.map((job) => `
              <tr>
                <td data-label="岗位" class="name">${esc(job.title)}<div class="muted">${job.publication==="direct"?"公开 · 直接一面":job.publication==="review"?"公开 · HR 审核":"仅限邀请"}</div></td>
                <td data-label="职级" class="muted">${esc(job.level || "-")}</td>
                <td data-label="JD 字数" class="muted">${job.characters}</td>
                <td data-label="知识库">${job.kb.stale ? '<span class="badge warn">旧题库待重建</span>' : job.kb.generated
                  ? `<span class="badge green">${job.kb.topics} 个知识点</span>`
                  : `<span class="badge warn">未生成</span>`}</td>
                <td data-label="操作">
                  <div class="row">
                    <button class="btn small" data-kb="${job.id}">岗位设置与题库</button>
                    ${can("jobs:manage") ? `<button class="btn small danger" data-del="${job.id}">删除</button>` : ""}
                  </div>
                </td>
              </tr>`).join("") || `<tr><td colspan="5" class="empty">还没有岗位，先新建一个并粘贴 JD</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>`;

    for (const button of el.content.querySelectorAll("[data-kb]")) {
      button.addEventListener("click", () => navigate("job", { id: button.dataset.kb }));
    }
    for (const button of el.content.querySelectorAll("[data-del]")) {
      button.addEventListener("click", async () => {
        if (!confirm("删除岗位会同时删除它的知识库与关联的面试安排，确定吗？")) return;
        try { await api(`/api/jobs/${button.dataset.del}`, "DELETE"); toast("已删除"); navigate("jobs"); }
        catch (error) { toast(error.message); }
      });
    }
  }

  // 新建 / 修改岗位。三条输入路径并行支持：粘贴、上传文件、让 AI 按要点帮写。
  // 之所以把「解析预览」也放进来：JD 的硬性要求一旦拆错，后面整轮出题都会跑偏。
  function planEditor(existing) {
    const plan=existing?.profile?.roundPlan;
    const fields=[
      ["track","考察方向",[["hr","HR 初筛（仅一面）"],["job","岗位实务（软件岗用技术题）"],["tech","技术研发"],["executive","高阶管理"]]],
      ["level","难度",[[1,"基础 · 核实经历"],[2,"进阶 · 比较方案"],[3,"专家 · 决策与风险"]]],
      ["count","主问题数",[4,5,6].map(n=>[n,n+" 题"])],
      ["followUps","每题最多追问",[0,1,2].map(n=>[n,n+" 次"])]
    ];
    const container=$("#planEditor");
    const size=$("#planSize");
    size.value=String(plan?.length || (existing?0:3));
    for(let i=0;i<4;i++){
      const initial=plan?.[i] || {track:i?"job":"hr",level:[1,1,2,3][i],count:i?Math.max(4,6-i):6,followUps:i?2:1,minutes:[20,45,30,30][i]};
      const block=document.createElement("fieldset");
      block.className="plan-step";
      block.innerHTML="<legend>第 "+(i+1)+" 轮</legend>"+fields.map(([key,label,values])=>
        '<label>'+label+'<select class="select" name="'+key+'">'+values.filter(([v])=>!i||v!=='hr').map(([v,text])=>
          '<option value="'+v+'" '+(v===initial[key]?"selected":"")+'>'+text+'</option>').join("")+'</select></label>'
      ).join("")+'<label>预计分钟数<input class="input" type="number" inputmode="numeric" min="5" max="90" name="minutes" value="'+Number(initial.minutes)+'"></label>';
      container.append(block);
    }
    const refresh=()=>Array.from(container.children).forEach((el,i)=>el.hidden=i>=Number(size.value));
    size.onchange=refresh;
    refresh();
    return ()=> !Number(size.value)?null:Array.from(container.children).slice(0,Number(size.value)).map(block=>{
      const value=name=>block.querySelector('[name="'+name+'"]').value;
      return {track:value("track"),level:+value("level"),count:+value("count"),minutes:+value("minutes"),followUps:+value("followUps")};
    });
  }

  function bindTemplates(readPlan){
    const root=$("#templates");
    if(!root)return;
    const select=$("#templateSelect"),name=$("#templateName"),url="/api/kb/templates";
    let data=[];
    const selected=()=>data.find(t=>t.id===select.value);
    function refresh(){
      const t=selected();
      name.value=t?.name||"";
      for(const id of ["applyTemplate","updateTemplate","deleteTemplate"])$("#"+id).disabled=!t;
      $("#templateInfo").textContent=t?t.plan.map((r,i)=>(i+1)+"轮 · "+({hr:"HR 初筛",job:"岗位",tech:"技术",executive:"管理"})[r.track]+" / "+["","基础","进阶","专家"][r.level]+" / "+r.count+" 题 / "+r.minutes+" 分钟 / 追问 "+r.followUps+" 次").join(" ｜ "):"选择模板后点击套用，或配置自定义轮次后另存。修改模板不改变已保存岗位。";
    }
    async function reload(id){
      data=await api(url);
      if(!root.isConnected)return;
      select.innerHTML='<option value="">选择已有模板</option>'+data.map(t=>'<option value="'+esc(t.id)+'">'+esc(t.name)+'</option>').join("");
      select.value=id||"";refresh();
    }
    select.onchange=refresh;
    $("#applyTemplate").onclick=()=>{
      const t=selected();if(!t)return;
      $("#planSize").value=String(t.plan.length);
      $("#planSize").dispatchEvent(new Event("change"));
      t.plan.forEach((r,i)=>{
        for(const field of $("#planEditor").children[i].querySelectorAll("[name]"))field.value=r[field.name];
      });
      toast("已套用，保存岗位后生效");
    };
    for(const [id,method] of [["createTemplate","POST"],["updateTemplate","PATCH"],["deleteTemplate","DELETE"]]){
      const button=$("#"+id);
      button.onclick=async()=>{
        const t=selected(),plan=readPlan();
        if(method!=="DELETE"&&(!plan||!name.value.trim()))return toast("请填写模板名称并选择自定义轮次");
        if(method!=="POST"&&(!t||!confirm((method==="DELETE"?"删除模板":"用当前面试方案覆盖模板")+"「"+t.name+"」？")))return;
        button.disabled=true;
        try{
          const result=await api(url+(method==="POST"?"":"/"+t.id),method,{name:name.value.trim(),plan,version:t?.version});
          await reload(method==="DELETE"?"":result.id);
          toast(method==="DELETE"?"模板已删除":"模板已保存");
        }catch(error){toast(error.message);}
        finally{button.disabled=method!=="POST"&&!selected();}
      };
    }
    reload().catch(e=>toast(e.message));
  }

  function openJobForm(existing) {
    const editing = Boolean(existing?.id);
    el.drawerTitle.textContent = editing ? `修改岗位 · ${existing.title}` : "新建岗位";
    el.drawerBody.innerHTML = `
      <div class="card">
        <div class="field"><label>岗位名称</label>
          <input class="input" id="jobTitle" value="${editing ? esc(existing.title) : ""}" placeholder="例如：大客户销售经理" /></div>
        <div class="field"><label>给 AI 的要点（可选，一行一条；只用于 AI 帮写）</label>
          <textarea class="textarea" id="jobHints" rows="4" style="min-height:92px" placeholder="有门店管理经验&#10;独立负责员工排班&#10;能处理高峰期客诉"></textarea></div>
        <div class="field"><label>JD 原文</label>
          <textarea class="textarea" id="jobJd" rows="12" placeholder="粘贴岗位职责与任职要求。也可以点下面的「上传 JD 文件」让系统自动提取文字，或点「AI 帮写」按上面几条要点生成一版再改。">${editing ? esc(existing.jdText || "") : ""}</textarea></div>
        <div class="row" style="flex-wrap:wrap; gap:8px">
          <button class="btn" id="uploadJd">上传 JD 文件</button>
          <button class="btn" id="aiDraft">AI 帮写 / 补充</button>
          <button class="btn" id="parseJd">解析预览</button>
          <span class="hint" id="jobFormMsg"></span>
        </div>
        <p class="hint">支持 PDF / DOCX / TXT / MD，单份不超过 ${MAX_UPLOAD_MB}MB；旧版 .doc 请先另存为 .docx。</p>
        <div id="jdPreview"></div>
        ${can("kb:manage")?`<div id="templates" class="card">
          <div class="field"><label for="templateSelect">面试模板</label><select id="templateSelect" class="select"></select></div>
          <p class="hint" id="templateInfo"></p>
          <div class="row"><button id="applyTemplate" class="btn" disabled>套用模板</button><button id="deleteTemplate" class="btn danger" disabled>删除模板</button></div>
          <div class="field"><label for="templateName">模板名称</label><input class="input" maxlength="50" id="templateName" placeholder="例如 Java 社招 · 技术和管理两轮"></div>
          <div class="row"><button class="btn" id="createTemplate">另存为新模板</button><button class="btn" id="updateTemplate" disabled>更新所选模板</button></div>
        </div>`:""}
        <div class="field"><label for="planSize">面试方案</label>
          <select class="select" id="planSize"><option value="0">沿用原三轮（岗位实务起面）</option>
          <option value="1">自定义 1 轮</option><option value="2">自定义 2 轮</option><option value="3">自定义 3 轮</option><option value="4">自定义 4 轮（一面、二面、三面、终面）</option></select>
        </div>
        <div id="planEditor"></div>
        <p class="hint">建议一面选择 HR 初筛，后续轮次考察岗位实务。初筛另含自我介绍、薪资沟通、到岗时间和候选人提问，均不计分。预计时长仅供参考，不强制结束。保存后自动匹配题库并补齐缺项。面试方案变更只影响新排期。</p>
        <div class="row" style="margin-top:14px">
          <button class="btn primary" id="saveJobBtn">${editing ? "保存修改" : "保存并匹配题库"}</button>
          <button class="btn ghost" id="cancelJob">取消</button>
        </div>
      </div>`;
    showDrawer();

    const readPlan=planEditor(existing);
    bindTemplates(readPlan);
    // 解析结果与它对应对的原文：文本被改过就重新解析，避免保存的是旧档案。
    let parsed = { profile: null, text: "" };
    const setPreview = (profile, sourceText) => {
      parsed = { profile, text: sourceText };
      $("#jdPreview").innerHTML = profileCard(profile, { jd: true });
    };

    $("#uploadJd").addEventListener("click", async () => {
      const file = await pickFile(DOC_ACCEPT).catch(() => null);
      if (!file) return;
      const button = $("#uploadJd");
      button.disabled = true;
      button.textContent = "读取中…";
      $("#jobFormMsg").textContent = "";
      try {
        const payload = await fileToPayload(file);
        const data = await api("/api/jobs/parse", "POST", { file: payload, title: $("#jobTitle").value.trim() });
        if (data.text) $("#jobJd").value = data.text;
        setPreview(data.profile, $("#jobJd").value.trim());
        $("#jobFormMsg").textContent = `已从「${file.name}」提取 ${data.characters} 字`;
      } catch (error) {
        $("#jobFormMsg").textContent = error.message;
      } finally {
        button.disabled = false;
        button.textContent = "上传 JD 文件";
      }
    });

    $("#aiDraft").addEventListener("click", async () => {
      const title = $("#jobTitle").value.trim();
      const hints = $("#jobHints").value.split(/[\n,，、;；]/).map((item) => item.trim()).filter(Boolean);
      const current = $("#jobJd").value.trim();
      if (title.length < 2) { $("#jobFormMsg").textContent = "先填岗位名称，AI 才知道写哪个岗位。"; return; }
      if (!hints.length && current.length < 20) { $("#jobFormMsg").textContent = "至少写一条要点（例如「有客户开发经验」），否则生成的是通用模板。"; return; }
      const button = $("#aiDraft");
      button.disabled = true;
      button.innerHTML = `<span class="spinner"></span> 生成中…`;
      $("#jobFormMsg").textContent = "约 10–20 秒…";
      try {
        const data = await api("/api/jobs/draft", "POST", { title, hints, current });
        $("#jobJd").value = data.jdText;
        $("#jobFormMsg").textContent = data.note || (data.method === "llm" ? "AI 已生成，通读一遍再保存。" : "");
        if (data.method !== "llm") $("#jdPreview").innerHTML = "";
      } catch (error) {
        $("#jobFormMsg").textContent = error.message;
      } finally {
        button.disabled = false;
        button.textContent = "AI 帮写 / 补充";
      }
    });

    $("#parseJd").addEventListener("click", async () => {
      const jdText = $("#jobJd").value.trim();
      if (jdText.length < 20) { $("#jobFormMsg").textContent = "JD 内容太短，至少 20 个字。"; return; }
      const button = $("#parseJd");
      button.disabled = true;
      button.textContent = "解析中…";
      $("#jobFormMsg").textContent = "";
      try {
        const data = await api("/api/jobs/parse", "POST", { jdText, title: $("#jobTitle").value.trim() });
        setPreview(data.profile, jdText);
        $("#jobFormMsg").textContent = `解析完成，共 ${data.characters} 字`;
      } catch (error) {
        $("#jobFormMsg").textContent = error.message;
      } finally {
        button.disabled = false;
        button.textContent = "解析预览";
      }
    });

    $("#cancelJob").addEventListener("click", () => {
      hideDrawer();
      if (editing) navigate("job", { id: existing.id });
    });

    $("#saveJobBtn").addEventListener("click", async () => {
      const title = $("#jobTitle").value.trim();
      const jdText = $("#jobJd").value.trim();
      if (!title) { $("#jobFormMsg").textContent = "请填写岗位名称。"; return; }
      if (jdText.length < 20) { $("#jobFormMsg").textContent = "JD 内容太短，至少 20 个字。"; return; }
      const roundPlan=readPlan();
      if(roundPlan?.some(r=>!Number.isInteger(r.minutes)||r.minutes<5||r.minutes>90)){
        $("#jobFormMsg").textContent="每轮时长请填写 5 到 90 的整数。";return;
      }
      const button = $("#saveJobBtn");
      button.disabled = true;
      button.textContent = editing?"保存中…":"匹配题库并补齐评分标准…";
      try {
        // 预览过且原文没改就复用这份档案，省一次模型调用，也保证入库与预览一致。
        const profile = parsed.profile && parsed.text === jdText ? parsed.profile : undefined;
        if (editing) {
          const data = await api(`/api/jobs/${existing.id}`, "PATCH", { title, jdText, roundPlan, ...(profile ? { profile } : {}) });
          hideDrawer();
          state.jobs=[];
          toast(data.kbStale ? "已保存，原题库已停用，建议重建" : "已保存");
          navigate("job", { id: existing.id });
        } else {
          const job = await api("/api/jobs", "POST", { title, jdText, roundPlan, ...(profile ? { profile } : {}) });
          hideDrawer();
          toast(`岗位已保存，已准备 ${job.bank.topics} 个知识点`);
          navigate("job", { id: job.id });
        }
      } catch (error) {
        $("#jobFormMsg").textContent = error.message;
        button.disabled = false;
        button.textContent = editing ? "保存修改" : "保存并匹配题库";
      }
    });
  }

  // ---------- 知识库 ----------
  function openSheet(jobId,kb){
    const url="/api/kb/sheet/"+jobId;
    el.drawerTitle.textContent="岗位题库 · Excel";
    el.drawerBody.innerHTML=`<div class="card"><div class="row">
      <a class="btn" href="${url}/sample" download>下载导入模板</a>
      ${kb.generated?`<a class="btn" href="${url}" download>导出岗位题库</a>`:""}</div>
      <p class="hint">模板已列出本岗位的轮次和评分维度。每行一道题，可复制行。必填知识点、权重、主问题、关键词和四档评分标准。多个关键词用顿号分隔。${kb.automatic?"4档列填写满分参考答案，评分点列必填且总分须为100。":""}</p>
      <p class="hint">技术题库导出的文件供查阅，导入请使用本岗位模板。只新增题目。已有主问题、同轮已有知识点会跳过。要改旧题，请用岗位题库中的编辑按钮。</p>
      ${kb.stale?"<p>岗位已调整，请重建后再导入。</p>":`<div class="field"><label for="sheetFile">单工作表 xlsx · 最多 2000 行，4 MB</label><input class="input" id="sheetFile" type="file" accept=".xlsx"></div>
      <button class="btn" id="sheetPreview">预览导入</button><div id="sheetResult" aria-live="polite"></div>`}</div>`;
    showDrawer();
    if(kb.stale)return;
    const file=$("#sheetFile"),preview=$("#sheetPreview"),result=$("#sheetResult");
    file.onchange=()=>result.replaceChildren();
    preview.onclick=async()=>{
      const f=file.files[0];
      if(!f||!f.name.toLowerCase().endsWith(".xlsx")||f.size>4*1024*1024){result.textContent="请选择 4 MB 以内的 xlsx 文件";return;}
      file.disabled=preview.disabled=true;
      result.textContent="检查中…";
      try{
        const payload=await fileToPayload(f);
        const batch=await api(url+"/import","POST",payload);
        if(!result.isConnected)return;
        result.innerHTML=`<p>新增 ${batch.count} 题 · 跳过 ${batch.skipped.length} 行</p>
          ${batch.skipped.length?`<p class="hint">重复行号 · ${batch.skipped.slice(0,30).join("、")}${batch.skipped.length>30?"…":""}</p>`:""}
          ${batch.preview.length?"<p class='hint'>预览前 8 个知识点</p>":""}
          ${batch.preview.map(row=>"<p>"+row.map(esc).join(" · ")+"</p>").join("")}
          ${batch.count?'<button class="btn primary" id="sheetCommit">确认导入</button>':""}`;
        const commit=$("#sheetCommit");
        if(commit)commit.onclick=async()=>{
          commit.disabled=preview.disabled=file.disabled=true;
          try{
            const done=await api(url+"/import","POST",{...payload,confirm:batch.digest});
            toast("已导入 "+done.count+" 题");
            if(result.isConnected){hideDrawer();await renderJobDetail();}
          }catch(e){result.textContent=e.message;}
          finally{file.disabled=preview.disabled=false;}
        };
      }catch(e){result.textContent=e.message;}
      finally{file.disabled=preview.disabled=false;}
    };
  }

  async function renderJobDetail() {
    const jobId = state.params.id;
    const job = state.jobs.find((item) => item.id === jobId) || (await api("/api/jobs")).find((item) => item.id === jobId);
    if (!job) { el.content.innerHTML = `<div class="card"><p class="muted">岗位不存在</p></div>`; return; }
    const kb = await api(`/api/jobs/${jobId}/kb`);
    state.kb = kb;
    state.currentJobId = jobId;
    el.pageTitle.textContent = job.title;

    el.topbarActions.innerHTML = `
      <button class="btn" id="backJobs">返回岗位列表</button>
      ${can("jobs:manage")?`<select class="select" id="publishJob" aria-label="候选人投递方式" style="width:auto"><option value="closed">仅限邀请</option><option value="review">公开 · HR 审核</option><option value="direct">公开 · 直接一面</option></select>`:""}
      ${can("jobs:manage") ? `<button class="btn" id="editJob">修改岗位</button>` : ""}
      ${can("kb:manage")?'<button class="btn" id="sheetTools">导入 / 导出</button>':""}
      ${can("kb:manage")&&kb.rounds.some(r=>r.canFill)?'<button class="btn" id="fillKb">补生成岗位题</button>':""}
      ${can("kb:manage") && kb.hasLibrary&&!kb.automatic ? '<button class="btn" id="useLibrary">使用内置题库</button>' : ""}
      ${can("kb:manage") ? `<button class="btn primary" id="genKb">${kb.automatic?"重新匹配题库":kb.generated ? "重建知识库" : "生成知识库"}</button>` : ""}`;
    $("#backJobs").addEventListener("click", () => navigate("jobs"));
    const publication=$("#publishJob");
    if(publication){
      publication.value=job.publication||"closed";
      publication.onchange=async()=>{
        const mode=publication.value;
        if(mode!=="closed"&&!confirm("将向所有登录候选人展示岗位名称和完整 JD。"+(mode==="direct"?"投递后会自动出题并安排一面，可能产生模型费用。":"HR 审核后手动安排面试。")+"确认开放？")){
          publication.value=job.publication||"closed";return;
        }
        publication.disabled=true;
        try{
          await api("/api/jobs/"+jobId+"/publication","POST",{mode});
          job.publication=mode;toast("投递方式已更新");
        }catch(e){publication.value=job.publication||"closed";toast(e.message);}
        finally{publication.disabled=false;}
      };
    }
    $("#editJob")?.addEventListener("click", () => openJobForm(job));
    $("#sheetTools")?.addEventListener("click",()=>openSheet(jobId,kb));
    $("#fillKb")?.addEventListener("click",()=>generateKb(jobId,true,false,true));
    $("#useLibrary")?.addEventListener("click",()=>generateKb(jobId,kb.generated,true));
    $("#genKb")?.addEventListener("click", () => generateKb(jobId, kb.generated,false,false,kb.automatic));

    const planLine=kb.rounds.map(r=>esc(r.name)+" · "+esc(r.subtitle)+" / "+r.planned+" 题 / "+r.minutes+" 分钟").join("<br>");
    const profileLine = [kb.industry, kb.family, kb.seniority].filter(Boolean).map(esc).join(" · ");
    if (!kb.generated) {
      el.content.innerHTML = `<div class="card">
        <p class="card-title">这个岗位还没有知识库</p><p class="hint">岗位识别 · ${profileLine}</p><p>${planLine}</p>
        ${kb.hasLibrary?"<p>已匹配技术题库。直接安排面试可自动选题，点击「使用内置题库」可保存并编辑，无需调用模型。</p>":""}
        <p class="muted">点右上角「生成知识库」，模型会按 JD 拆出已设置轮次的考察知识点、探针题与评分要点。</p>
        <p class="hint">系统逐轮生成，缺失的维度会自动重试。生成后所有面试都从这套知识库里选题，标准统一、可复用、可人工编辑。</p>
      </div>`;
      return;
    }

    const rounds = kb.rounds;
    const active = rounds.find((item) => item.id === state.kbRound) || rounds[0];
    el.content.innerHTML = `
      <div class="card" style="margin-bottom:14px">
        <p class="card-title">知识库概况 · ${profileLine} <span class="muted" style="font-weight:400">生成方式：${kb.automatic?"JD 自动匹配":kb.method === "import" ? "含 Excel 导入" : kb.method === "library" ? "内置题库" : kb.method==="rule-fallback" ? "模型未完成，已采用基础题" : kb.method === "llm" ? (rounds.some(r=>r.sources?.["内置题库"])?"AI 与内置题库":"AI 生成") : "规则模板"} · ${kb.generatedAt ? new Date(kb.generatedAt).toLocaleString("zh-CN") : ""}</span></p>
        ${rounds[0]?.subtitle==="HR 初筛"?'<p class="hint">一面先做自我介绍，再按下方题目了解经历。最后沟通薪资预期、到岗时间和候选人的问题，这三项只记录，不计分。资质、工作年限和出勤条件按岗位要求单独核实。</p>':kb.automatic?'<p class="hint">如需 HR 初筛，请在「修改岗位」中选择自定义轮次，将第一轮考察方向设为「HR 初筛」并保存。</p>':""}
        ${kb.note ? `<p class="hint" style="color:#b45309">${esc(kb.note)}</p>` : ""}
        ${kb.automatic?`<p class="hint">排期仅抽取已保存的题目，人工题优先。HR 初筛按经历、核心要求、困难、协作和动机展开，业务面优先使用岗位情境，技术面按整套轮次分配题量。重新匹配保留人工编辑和导入题。</p>
        <details><summary>查看生成时的 JD 覆盖情况</summary>
        ${[["matched","已有题匹配"],["generated","AI 按缺口补齐"],["fallback","尚未匹配，建议人工补题"]].map(([k,label])=>'<p><b>'+label+'</b>　'+esc(kb.coverage[k].join("、")||"无")+'</p>').join("")}</details>`:`
        ${kb.hasLibrary?'<p class="hint">技术岗位生成时会合并匹配的内置题。使用内置题库会替换现有题库，不调用模型。补生成只给尚无岗位专属题的轮次追加问题。</p>':""}
        <p class="hint">同一岗位使用相同的评分维度。系统结合简历选择问题，缺少的维度用岗位基础题补齐。</p>
        <p class="hint">改单条用知识点右上的「编辑」，加一条用下方「补充知识点」；<b>「重建知识库」会覆盖全部人工改动</b>，JD 没变就别重建。</p>`}
        <div class="grid-3" style="margin-top:8px">
          ${rounds.map((round) => `<div class="stat">
            <div class="label">${esc(round.name)} · ${esc(round.subtitle)}</div>
            <div class="hint">${Object.entries(round.sources||{}).map(([key,n])=>esc(key)+" "+n).join(" · ")}</div>
            <div class="value">${round.total}<small>个知识点 / 每场取 ${round.planned}</small></div>${round.quota?`<div class="hint">目标配额　标准 ${round.quota.standard} · 岗位 ${round.quota.jd} · 项目 ${round.quota.project}</div>`:""}
          </div>`).join("")}
        </div>
      </div>
      <div class="kb-tabs">
        ${rounds.map((round) => `<button class="kb-tab ${round.id === active.id ? "active" : ""}" data-round="${round.id}">${esc(round.name)} · ${round.total}</button>`).join("")}
      </div>
      <div class="card">
        <p class="card-title">${esc(active.name)}考察维度
          <span class="muted" style="font-weight:400">${active.dimensions.map((d) => `${d.name} ${Math.round(d.weight * 100)}%(题 ${d.topics})`).join(" · ")}</span></p>
        <p class="hint">${esc(active.goal)} · 约 ${active.minutes} 分钟 · 每场 ${active.planned} 题</p>
      </div>
      <div style="margin-top:12px">
        ${active.opening?`<div class="topic"><b>自我介绍</b> <span class="badge">开场 · 不计分</span><p class="topic-q">${esc(active.opening)}</p><p class="hint">开场会根据候选人的经历调整。首题优先承接自我介绍或简历中的具体内容。</p></div>`:""}
        ${active.topics.map((topic) => `
          <div class="topic">
            <div class="topic-head">
              <b>${esc(topic.topic)}</b>
              <span class="badge blue">${esc(topic.dimension)}</span>
              <span class="badge">权重 ${topic.weight}</span>
              <span class="badge">${topic.probes.some(p=>p.pausedInHr)?"旧题 · 初筛停用":topic.source === "edited" ? "人工编辑" : topic.source === "import" ? "Excel 导入" : topic.source === "library" ? "内置题库" : topic.source === "project"?"项目核验":topic.source === "duty"?"岗位情境":topic.source === "jd"&&kb.automatic?"AI 补题":topic.source === "resume" ? "简历相关" : topic.source === "template" ? (active.opening?"HR 初筛":"岗位基础题") : "JD 要求"}</span>
              ${can("kb:manage") ? `<span class="topic-ops">
                <button class="btn ghost small" data-edit-topic="${topic.id}">编辑</button>
                <button class="btn ghost small danger" data-del-topic="${topic.id}">删除</button>
              </span>` : ""}
            </div>
            ${topic.probes.map((probe) => `
              <p class="topic-q">${esc(probe.question)}</p>
              ${active.opening&&probe.followUps?.[0]?`<p class="hint">可选追问　${esc(probe.followUps[0])}</p>`:""}
              ${probe.referenceAnswer?`<p><b>参考答案</b>　${esc(probe.referenceAnswer)}</p>`:""}
              <p class="hint">考察点：${esc(probe.intent || "")}</p>
              ${probe.pointRule ? '<details><summary>按评分点计分 · '+probe.pointRule.points.length+' 项 · 100 分 · '+esc(probe.pointRule.revision||'')+'</summary>'+probe.pointRule.points.map(p=>'<p><b>'+p.weight+' 分</b>　'+esc(p.criterion)+(p.alternative?'<br>等效表达　'+esc(p.alternative):'')+'</p>').join("")+(probe.pointRule.fatal?'<p>关键错误　'+esc(probe.pointRule.fatal)+'</p>':'')+'</details>':'<p class="hint">按原有档位评分</p>'}
              <div class="rubric">
                ${[4, 3, 2, 1].map((level) => `<div><span>${level} 档</span><span>${esc(probe.rubric?.[level] || "")}</span></div>`).join("")}
              </div>
              ${(probe.keywords || []).length ? `<div class="chips">${probe.keywords.map((word) => `<span>${esc(word)}</span>`).join("")}</div>` : ""}
            `).join("")}
          </div>`).join("") || `<div class="card"><p class="empty">这一轮还没有知识点，点「重建知识库」补齐</p></div>`}
        ${(active.closing||[]).map(q=>`<div class="topic"><b>${esc(q.topic)}</b> <span class="badge">收尾 · 不计分</span><p class="topic-q">${esc(q.question)}</p></div>`).join("")}
      </div>
      ${can("kb:manage") ? `<div class="row" style="margin-top:4px">
        <button class="btn" id="addTopic">+ 补充知识点</button>
        <span class="hint">AI 生成或手写，只加不删，不影响已改过的条目</span>
      </div>` : ""}`;

    for (const button of el.content.querySelectorAll("[data-round]")) {
      button.addEventListener("click", () => { state.kbRound = button.dataset.round; renderJobDetail(); });
    }
    for (const button of el.content.querySelectorAll("[data-edit-topic]")) {
      button.addEventListener("click", () => openTopicForm(jobId, active, active.topics.find((item) => item.id === button.dataset.editTopic)));
    }
    for (const button of el.content.querySelectorAll("[data-del-topic]")) {
      const topic = active.topics.find((item) => item.id === button.dataset.delTopic);
      button.addEventListener("click", async () => {
        if (!confirm(`删除知识点「${topic?.topic || ""}」？这一轮已生成的面试不会变，但之后不再考它。`)) return;
        try {
          await api(`/api/kb/items/${button.dataset.delTopic}`, "DELETE");
          toast("已删除");
          renderJobDetail();
        } catch (error) { toast(error.message); }
      });
    }
    $("#addTopic")?.addEventListener("click", () => openTopicForm(jobId, active, null));
  }

  async function generateKb(jobId, exists, library=false,fill=false,automatic=false) {
    if (exists && !fill && !confirm(automatic?"重新匹配会更新系统题目，保留人工编辑和导入题，已排期的面试不变。继续吗？":"重建会覆盖当前知识库（含人工修改过的题目），确定继续吗？")) return;
    const button = $(fill?"#fillKb":library?"#useLibrary":"#genKb");
    const actions=[$("#fillKb"),$("#useLibrary"),$("#genKb")].filter(Boolean);
    actions.forEach(b=>b.disabled=true);
    button.innerHTML = `<span class="spinner"></span> 生成中…`;
    try {
      const kb = await api(`/api/jobs/${jobId}/kb`, "POST", library?{llmConsent:false}:fill?{fillMissing:true}:{});
      toast(kb.method==="rule-fallback"?kb.note:`知识库已更新，共 ${kb.totalTopics} 个知识点`);
      if(state.view!=="job"||state.currentJobId!==jobId)return;
      state.kbRound = "r1";
      navigate("job", { id: jobId });
    } catch (error) {
      toast(error.message);
      actions.forEach(b=>b.disabled=false);
      button.textContent = fill?"补生成岗位题":library?"使用内置题库":"重试生成";
    }
  }

  // 知识点编辑 / 补充：AI 与手工共用一个表单。
  // AI 生成的结果直接入库再回到编辑态——人能看到生成物立刻改，不满意就删，不用再点一次保存。
  function openTopicForm(jobId, round, topic) {
    const editing = Boolean(topic?.id);
    const dimensions = round.dimensions.map((item) => item.name);
    const probes = editing ? (topic.probes || []) : [{ question: "", intent: "", rubric: {}, keywords: [], followUps: [] }];
    const msg = (text) => { $("#topicMsg").textContent = text; };
    el.drawerTitle.textContent = editing ? `编辑知识点 · ${topic.topic}` : `补充知识点 · ${round.name}`;
    el.drawerBody.innerHTML = `
      <div class="card">
        <div class="grid-2">
          <div class="field"><label>维度（决定它算进哪项能力分）</label>
            <select class="select" id="tDimension">
              ${dimensions.map((name) => `<option value="${esc(name)}" ${editing && name === topic.dimension ? "selected" : ""}>${esc(name)}</option>`).join("")}
            </select></div>
          <div class="field"><label>权重 1-5（越大越优先被抽到）</label>
            <select class="select" id="tWeight">
              ${[5, 4, 3, 2, 1].map((level) => `<option value="${level}" ${(editing ? topic.weight : 2) === level ? "selected" : ""}>${level}</option>`).join("")}
            </select></div>
        </div>
        <div class="field"><label>知识点名</label>
          <input class="input" id="tTopic" value="${editing ? esc(topic.topic) : ""}" placeholder="例如：幂等键设计与重复请求处理" /></div>
        ${editing ? "" : `<div class="field"><label>AI 补充方向（可选，写清想考什么更容易一次到位）</label>
          <input class="input" id="tHint" placeholder="例如：想考分布式事务，候选人普遍只答到本地事务" /></div>`}
        ${probes.map((probe, index) => `
          <div class="card" style="background:#fafbfc;margin-top:10px;padding:12px">
            <p class="card-title">探针题 ${index + 1}</p>
            <div class="field"><label>题面（8–200 字，带业务场景）</label>
              <textarea class="textarea" data-q="${index}" rows="3">${esc(probe.question || "")}</textarea></div>
            <div class="field"><label>考察点</label>
              <input class="input" data-intent="${index}" value="${esc(probe.intent || "")}" /></div>
            <div class="grid-2">
              ${[4, 3, 2, 1].map((level) => `<div class="field"><label>${level===4?"满分参考答案":level+" 档表现"}</label>
                <textarea class="textarea" data-rubric="${index}-${level}" rows="2" style="min-height:56px">${esc(probe.rubric?.[level] || "")}</textarea></div>`).join("")}
            </div>
            <div class="field">
              <label>逐点评分 · 每行填写 分值|要求|等效表达</label>
              <textarea class="textarea" data-points="${index}" rows="5" placeholder="40|解释原因|接受等效案例&#10;60|给出可行方案">${esc((probe.pointRule?.points||[]).map(p=>[p.weight,p.criterion,p.alternative].join("|")).join("\n"))}</textarea>
              <label>关键错误 · 明确说反且未更正时最高 39 分</label>
              <input class="input" data-fatal="${index}" maxlength="200" value="${esc(probe.pointRule?.fatal||"")}">
              <p class="hint">合计须为 100 分。独立补答可得满分，部分回答得一半，仅复述提示不得分。${round.quota?"新岗位必须填写评分点。":"清空两栏沿用原评分。"}修改后仅影响新排期。</p>
              <button type="button" class="btn small" data-draft="${index}">AI 起草评分点</button>
              <div data-preview="${index}" aria-live="polite"></div>
            </div>
            <div class="field"><label>关键词（1–6 个，逗号或顿号分隔）</label>
              <input class="input" data-keywords="${index}" value="${esc((probe.keywords || []).join("、"))}" /></div>
            <div class="field" style="margin-bottom:0"><label>追问方向（一行一条，最多 2 条）</label>
              <textarea class="textarea" data-followups="${index}" rows="2" style="min-height:56px">${esc((probe.followUps || []).join("\n"))}</textarea></div>
          </div>`).join("")}
        <div class="row" style="margin-top:12px; flex-wrap:wrap; gap:8px">
          <button class="btn primary" id="saveTopic">${editing ? "保存修改" : "手工加入"}</button>
          ${editing ? "" : `<button class="btn" id="aiTopic">AI 生成这道题</button>`}
          <button class="btn ghost" id="cancelTopic">取消</button>
          <span class="hint" id="topicMsg"></span>
        </div>
      </div>`;
    showDrawer();

    const field=(key,i)=>el.drawerBody.querySelector('[data-'+key+'="'+i+'"]');
    function readPoints(i){
      const raw=field("points",i).value.trim(),fatal=field("fatal",i).value.trim();
      if(!raw&&!fatal){if(round.quota)throw Error("请填写评分点并确保合计 100 分");return null;}
      const points=raw.split(/\r?\n/).map(line=>{
        const [w,c,a="",...rest]=line.split("|");
        if(!c?.trim()||rest.length||!Number.isInteger(+w)||+w<=0)throw Error("请按 分值|要求|等效表达 填写，分值为正整数");
        return {weight:+w,criterion:c.trim(),alternative:a.trim()};
      });
      const total=points.reduce((n,p)=>n+p.weight,0);
      if(total!==100)throw Error("当前合计 "+total+" 分，请调整为 100 分");
      return {points,fatal};
    }
    for(const button of el.drawerBody.querySelectorAll("[data-draft]")){
      const i=button.dataset.draft,preview=field("preview",i),area=field("points",i),fatal=field("fatal",i);
      function refresh(){
        let rule;
        try{rule=readPoints(i);}catch(e){preview.textContent=e.message;return;}
        if(!rule){preview.textContent="未启用逐点评分";return;}
        preview.innerHTML='<details><summary>合计 100 分 · 模拟试算</summary>'+rule.points.map(p=>'<p><select class="select"><option value="1">完整</option><option value="0.5">部分</option><option value="0">遗漏、错误或照搬提示</option></select> '+p.weight+' 分 · '+esc(p.criterion)+'</p>').join("")+
          (rule.fatal?'<label><input type="checkbox"> 触发关键错误</label>':'')+'<p><b></b></p></details>';
        preview.onchange=()=>{
          const sum=Array.from(preview.querySelectorAll("select")).reduce((n,s,j)=>n+Number(s.value)*rule.points[j].weight,0);
          preview.querySelector("b").textContent="试算 "+Math.min(preview.querySelector("input")?.checked?39:sum<100?99:100,Math.round(sum))+" 分";
        };
        preview.onchange();
      }
      area.oninput=fatal.oninput=refresh;refresh();
      button.onclick=async()=>{
        if(area.value.trim()&&!confirm("用新草稿替换当前编辑框内容？保存后生效。"))return;
        button.disabled=true;
        const question=field("q",i).value.trim();
        try{
          const data=await api("/api/jobs/"+jobId+"/kb/items","POST",{round:round.id,pointDraft:true,question,reference:field("rubric",i+"-4").value});
          if(!button.isConnected||field("q",i).value.trim()!==question)return;
          area.value=data.points.map(p=>[p.weight,p.criterion,p.alternative].join("|")).join("\n");
          fatal.value=data.fatal;refresh();msg("请审核草稿后保存。");
        }catch(e){if(button.isConnected)msg(e.message);}finally{button.disabled=false;}
      };
    }
    const collect = () => {
      const list = [];
      for (const node of el.drawerBody.querySelectorAll("[data-q]")) {
        const index = node.dataset.q;
        const rubric = {};
        for (const level of [4, 3, 2, 1]) {
          rubric[level] = el.drawerBody.querySelector(`[data-rubric="${index}-${level}"]`)?.value.trim() || "";
        }
        list.push({
          question: node.value.trim(),pointRule:readPoints(index),
          intent: el.drawerBody.querySelector(`[data-intent="${index}"]`)?.value.trim() || "",
          rubric,
          keywords: (el.drawerBody.querySelector(`[data-keywords="${index}"]`)?.value || "").split(/[,，、\n]+/).map((word) => word.trim()).filter(Boolean),
          followUps: (el.drawerBody.querySelector(`[data-followups="${index}"]`)?.value || "").split("\n").map((line) => line.trim()).filter(Boolean)
        });
      }
      return list;
    };

    $("#cancelTopic").addEventListener("click", () => hideDrawer());

    $("#aiTopic")?.addEventListener("click", async () => {
      const button = $("#aiTopic");
      button.disabled = true;
      button.innerHTML = `<span class="spinner"></span> 生成中…`;
      msg("约 10–20 秒…");
      try {
        const data = await api(`/api/jobs/${jobId}/kb/items`, "POST", {
          round: round.id, dimension: $("#tDimension").value, hint: $("#tHint").value.trim(), ai: true
        });
        toast(`已加入「${data.topic}」`);
        renderJobDetail();
        openTopicForm(jobId, round, { id: data.id, topic: data.topic, dimension: data.dimension, weight: data.weight, probes: data.probes });
        $("#topicMsg").textContent = "AI 已生成并入库，可直接在上面改；不满意点删除即可。";
      } catch (error) {
        msg(error.message);
        button.disabled = false;
        button.textContent = "AI 生成这道题";
      }
    });

    $("#saveTopic").addEventListener("click", async () => {
      let list;try{list=collect();}catch(e){msg(e.message);return;}
      if (!list.filter((probe) => probe.question.length >= 8).length) {
        msg("题面至少 8 个字——没有可判定的题目，评分只能靠猜。");
        return;
      }
      const payload = {
        topic: $("#tTopic").value.trim(),
        weight: Number($("#tWeight").value),
        dimension: $("#tDimension").value,
        round: round.id,
        probes: list
      };
      const button = $("#saveTopic");
      button.disabled = true;
      button.textContent = "保存中…";
      try {
        if (editing) {
          await api(`/api/kb/items/${topic.id}`, "PATCH", { ...payload, updatedAt:topic.updatedAt });
          toast("已保存");
        } else {
          await api(`/api/jobs/${jobId}/kb/items`, "POST", { ...payload, ai: false });
          toast("已加入知识库");
        }
        hideDrawer();
        renderJobDetail();
      } catch (error) {
        msg(error.message);
        button.disabled = false;
        button.textContent = editing ? "保存修改" : "手工加入";
      }
    });
  }

  // ---------- 候选人 ----------
  // ---------- 候选人 ----------
  // 删除候选人：第一次只确认「删这个人」；名下有面试时后端会拦一次，
  // 再把「报告一起没」摊开说清楚，避免连点两下把评估证据删没了。
  async function deleteCandidate(id, name) {
    if (!confirm(`删除候选人「${name}」？本岗位的投递与面试记录会一并删除，个人账号不受影响。`)) return false;
    let result;
    try {
      result = await api(`/api/candidates/${encodeURIComponent(id)}`, "DELETE");
    } catch (error) {
      if (error.code !== "HAS_INTERVIEWS") { toast(error.message); return false; }
      if (!confirm(`${error.message}\n\n答卷、报告与人工评价会一起清除，无法恢复。仍要删除吗？`)) return false;
      try {
        result = await api(`/api/candidates/${encodeURIComponent(id)}?force=1`, "DELETE");
      } catch (second) { toast(second.message); return false; }
    }
    toast(result.cleanup?.pending ? `候选人已删除，${result.cleanup.pending} 个文件等待重试清理` : "候选人已删除");
    return true;
  }

  async function renderCandidates() {
    [state.candidates,state.jobs] = await Promise.all([api("/api/candidates"),api("/api/jobs")]);
    el.topbarActions.innerHTML = can("candidates:manage") ? `<button class="btn primary" id="newCandidate">新增候选人</button>` : "";
    $("#newCandidate")?.addEventListener("click", openCandidateForm);

    el.content.innerHTML = `
      <div class="card">
        <p class="card-title">候选人 <span class="muted" style="font-weight:400">各轮进度一眼可见，点姓名看完整档案与报告</span></p>
        <div class="table-wrap">
          <table class="table records candidates">
            <thead><tr><th>姓名</th><th>应聘岗位</th><th>各轮进度</th><th>当前阶段</th><th>最近得分</th><th style="width:240px">操作</th></tr></thead>
            <tbody>${state.candidates.map((candidate) => `
              <tr>
                <td data-label="姓名"><a href="javascript:void 0" class="name" data-open="${candidate.id}">${esc(candidate.name)}</a>${candidate.submitted?' <span class="badge green">已投递</span>':""}</td>
                <td data-label="应聘岗位" class="muted">${esc(candidate.jobTitle)}</td>
                <td data-label="各轮进度"><div class="round-pills">${candidate.rounds.map((round) => `
                  <span class="pill ${round.done ? "done" : ""}" title="${round.total != null ? round.total + " 分" : "未完成"}">
                    <i class="dot"></i>${esc(round.name)}${round.total != null ? ` ${round.total}` : ""}
                  </span>`).join("")}</div></td>
                <td data-label="当前阶段"><span class="badge ${scoreClass(candidate.latestTotal, candidate.latestRoundId) === "good" ? "green" : "warn"}">${esc(candidate.stage)}</span></td>
                <td data-label="最近得分" class="score ${scoreClass(candidate.latestTotal, candidate.latestRoundId)}">${candidate.latestTotal ?? "-"}</td>
                <td data-label="操作"><div class="row">
                  <button class="btn small" data-open="${candidate.id}">档案</button>
                  ${can("assignments:manage") ? `<button class="btn small primary" data-assign="${candidate.id}">安排面试</button>` : ""}
                  ${can("candidates:manage") ? `<button class="btn small danger" data-delete="${candidate.id}">删除</button>` : ""}
                </div></td>
              </tr>`).join("") || `<tr><td colspan="6" class="empty">还没有候选人</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>`;

    for (const node of el.content.querySelectorAll("[data-open]")) {
      node.addEventListener("click", () => openCandidate(node.dataset.open));
    }
    for (const node of el.content.querySelectorAll("[data-assign]")) {
      node.addEventListener("click", () => openAssignForm(node.dataset.assign));
    }
    for (const node of el.content.querySelectorAll("[data-delete]")) {
      node.addEventListener("click", async () => {
        const candidate = state.candidates.find((item) => item.id === node.dataset.delete);
        if (await deleteCandidate(node.dataset.delete, candidate?.name || "该候选人")) renderCandidates();
      });
    }
  }

  // 新增 / 更换简历。三条路径都行：粘贴、上传文件、先保存后补。
  // 解析结果必须先给人看一眼：技能与项目拆错，后面出题就会问到他没做过的东西。
  function openCandidateForm(candidate) {
    const editing = Boolean(candidate?.id);
    el.drawerTitle.textContent = editing ? `更新简历 · ${candidate.name}` : "新增候选人";
    el.drawerBody.innerHTML = `
      <div class="card">
        <div class="grid-2">
          <div class="field"><label>姓名</label><input class="input" id="cName" value="${editing ? esc(candidate.name) : ""}" placeholder="候选人姓名" /></div>
          <div class="field"><label>手机号</label><input class="input" id="cPhone" maxlength="11" value="${editing ? esc(candidate.phone || "") : ""}" placeholder="候选人用它登录候选人端" /></div>
        </div>
        <div class="field"><label>应聘岗位</label>
          <select class="select" id="cJob"><option value="">未指定</option>
            ${state.jobs.map((job) => `<option value="${job.id}" ${editing && candidate.jobId === job.id ? "selected" : ""}>${esc(job.title)}</option>`).join("")}
          </select></div>
        <div class="field"><label>简历文本</label>
          <textarea class="textarea" id="cResume" rows="10" placeholder="粘贴简历正文，或点下面的「上传简历文件」自动提取文字。">${editing ? esc(candidate.resumeText || "") : ""}</textarea></div>
        <div class="row" style="flex-wrap:wrap; gap:8px">
          <button class="btn" id="uploadResume">上传简历文件</button>
          <button class="btn" id="parseResume">解析简历</button>
          <span class="hint" id="cMsg"></span>
        </div>
        <p class="hint">支持 PDF / DOCX / TXT / MD，不超过 ${MAX_UPLOAD_MB}MB；扫描件没有文字层读不出来，请改粘贴。</p>
        <div id="cPreview"></div>
        <div class="row" style="margin-top:14px">
          <button class="btn primary" id="saveCandidate">${editing ? "保存简历" : "保存"}</button>
          <button class="btn ghost" id="cancelCandidate">取消</button>
        </div>
      </div>`;
    showDrawer();

    let parsed = { profile: null, text: "" };
    const setPreview = (profile, sourceText) => {
      parsed = { profile, text: sourceText };
      $("#cPreview").innerHTML = profileCard(profile);
    };

    $("#uploadResume").addEventListener("click", async () => {
      const file = await pickFile(DOC_ACCEPT).catch(() => null);
      if (!file) return;
      const button = $("#uploadResume");
      button.disabled = true;
      button.textContent = "读取中…";
      $("#cMsg").textContent = "";
      try {
        const payload = await fileToPayload(file);
        const data = await api("/api/resume/parse", "POST", { file: payload });
        if (data.text) $("#cResume").value = data.text;
        setPreview(data.profile, $("#cResume").value.trim());
        $("#cMsg").textContent = `已从「${file.name}」提取 ${data.characters} 字`;
      } catch (error) {
        $("#cMsg").textContent = error.message;
      } finally {
        button.disabled = false;
        button.textContent = "上传简历文件";
      }
    });

    $("#parseResume").addEventListener("click", async () => {
      const resume = $("#cResume").value.trim();
      if (resume.length < 20) { $("#cMsg").textContent = "简历内容太短，至少 20 个字。"; return; }
      const button = $("#parseResume");
      button.disabled = true;
      button.textContent = "解析中…";
      $("#cMsg").textContent = "约 8–15 秒…";
      try {
        const data = await api("/api/resume/parse", "POST", { text: resume });
        setPreview(data.profile, resume);
        $("#cMsg").textContent = "解析完成，确认无误再保存";
      } catch (error) {
        $("#cMsg").textContent = error.message;
      } finally {
        button.disabled = false;
        button.textContent = "解析简历";
      }
    });

    $("#cancelCandidate").addEventListener("click", () => {
      hideDrawer();
      if (editing) openCandidate(candidate.id);
    });

    $("#saveCandidate").addEventListener("click", async () => {
      const name = $("#cName").value.trim();
      const phone = $("#cPhone").value.replace(/\D/g, "");
      const resume = $("#cResume").value.trim();
      if (!name) { $("#cMsg").textContent = "请填写姓名。"; return; }
      if (phone && phone.length !== 11) { $("#cMsg").textContent = "手机号需 11 位。"; return; }
      const button = $("#saveCandidate");
      button.disabled = true;
      button.textContent = "保存中…";
      try {
        const profile = parsed.profile && parsed.text === resume ? parsed.profile : undefined;
        if (editing) {
          await api(`/api/candidates/${candidate.id}`, "PATCH", {
            name, phone, jobId: $("#cJob").value || null, ...(resume ? { resume, ...(profile ? { profile } : {}) } : {})
          });
          toast("已保存");
          hideDrawer();
          openCandidate(candidate.id);
        } else {
          const created = await api("/api/candidates", "POST", {
            name, phone, jobId: $("#cJob").value || null, resume, ...(profile ? { profile } : {})
          });
          toast("候选人已创建");
          hideDrawer();
          navigate("candidates");
          if (created.id) setTimeout(() => openAssignForm(created.id), 300);
        }
      } catch (error) {
        $("#cMsg").textContent = error.message;
        button.disabled = false;
        button.textContent = editing ? "保存简历" : "保存";
      }
    });
  }

  // 候选人详情抽屉：档案 + 三轮报告
  async function openCandidate(id) {
    el.drawerTitle.textContent = "候选人档案";
    el.drawerBody.innerHTML = `<div class="empty"><span class="spinner"></span></div>`;
    showDrawer();
    try {
      const data = await api(`/api/candidates/${id}`);
      const profile = data.profile || {};
      el.drawerTitle.textContent = data.name;
      el.drawerBody.innerHTML = `
        <div class="card">
          <p class="card-title">基本信息</p>
          <div class="row" style="gap:18px">
            <span><b>${esc(data.name)}</b></span>
            <span class="muted">${esc(data.jobTitle || "未关联岗位")}</span>
            <span class="muted">${profile.years ? `${profile.years} 年经验` : ""} ${esc(profile.seniority || "")} ${esc(profile.degree || "")}</span>
          </div>
          <div class="row" style="gap:10px; margin-top:10px">
            ${can("candidates:manage")&&data.phone?`<button class="btn small" id="inviteCandidate">${data.linked?"重设密码链接":"生成激活邀请"}</button>`:""}
            ${can("candidates:manage") ? `<button class="btn small" id="editCandidateResume">${data.resumeCharacters ? "更新简历" : "上传简历"}</button>` : ""}
            <span class="hint">${data.resumeCharacters ? `简历 ${data.resumeCharacters} 字` : "还没有简历，出题只能按 JD 走"}</span>
          </div>
          ${(profile.skills || []).length ? `<div class="chips">${profile.skills.map((skill) => `<span>${esc(skill)}</span>`).join("")}</div>` : ""}
          ${(profile.projects || []).length ? `<p class="card-title" style="margin-top:14px">项目</p>${profile.projects.map((project) => `
            <div class="qa-item"><div class="q"><b>${esc(project.name)}</b> ${esc(project.role || "")}</div>
              <div class="meta">${esc(project.summary || "")}</div>
              ${(project.metrics || []).length ? `<div class="chips">${project.metrics.map((metric) => `<span class="hit">${esc(metric)}</span>`).join("")}</div>` : ""}
            </div>`).join("")}` : ""}
          ${(profile.gaps || []).length ? `<p class="card-title" style="margin-top:14px">待核实</p><ul style="margin:0;padding-left:18px;font-size:13px;color:#444">${profile.gaps.map((gap) => `<li>${esc(gap)}</li>`).join("")}</ul>` : ""}
        </div>
        <div class="card" style="margin-top:12px">
          <p class="card-title">各轮结果</p>
          ${data.rounds.length ? data.rounds.map((round) => `
            <div class="qa-item">
              <div class="q"><b>${esc(round.roundName)}</b>
                <span class="badge ${statusBadge[round.status] || ""}">${statusLabel[round.status] || "待开始"}</span></div>
              <div class="meta">${round.startedAt ? new Date(round.startedAt).toLocaleString("zh-CN") : ""}</div>
              ${round.status==="completed" || round.total != null ? `<div class="row" style="margin-top:8px">
                <span class="score ${scoreClass(round.total, round.round)}" style="font-size:20px">${round.total??"—"}</span>
                <span class="badge ${round.verdict?.code === "no" ? "red" : ["hold","review"].includes(round.verdict?.code) ? "warn" : "green"}">${esc(round.verdict?.label || "")}</span>
                <button class="btn small" data-report="${round.interviewId}">查看报告</button>
              </div>` : `<div class="row" style="margin-top:8px"><button class="btn small" data-assign-round="${round.round}" data-candidate="${data.id}">安排这一轮</button></div>`}
            </div>`).join("") : `<p class="empty">还没有安排面试</p>`}
        </div>
        ${can("candidates:manage") ? `
        <div class="card" style="margin-top:12px">
          <div class="row" style="justify-content:space-between; align-items:flex-start; flex-wrap:nowrap">
            <div>
              <b style="font-size:13px">删除候选人</b>
              <p class="hint" style="margin:4px 0 0">档案、简历与名下所有面试报告会一起清除，无法恢复。个人账号和其他岗位的投递会保留。</p>
            </div>
            <button class="btn small danger" id="deleteCandidate" style="flex:none">删除</button>
          </div>
        </div>` : ""}`;
      for (const button of el.drawerBody.querySelectorAll("[data-report]")) {
        button.addEventListener("click", () => openReport(button.dataset.report));
      }
      $("#inviteCandidate")?.addEventListener("click",async()=>{
        if(!confirm("请先核实候选人身份。链接可设置账号密码，24 小时内一次有效。仅私发给本人，新链接将替代旧链接。"))return;
        try{
          const {invite,existing}=await api("/api/candidates/"+id+"/invite","POST",{});
          const link=location.origin+"/candidate#invite="+encodeURIComponent(invite)+(existing?"&existing=1":"");
          try{await navigator.clipboard.writeText(link);toast("专属链接已复制，请私发给候选人本人");}
          catch{prompt("请复制并私发给本人",link);}
        }catch(e){toast(e.message);}
      });
      $("#editCandidateResume")?.addEventListener("click", () => openCandidateForm(data));
      $("#deleteCandidate")?.addEventListener("click", async () => {
        if (await deleteCandidate(data.id, data.name)) { hideDrawer(); renderCandidates(); }
      });
      for (const button of el.drawerBody.querySelectorAll("[data-assign-round]")) {
        button.addEventListener("click", () => openAssignForm(button.dataset.candidate, button.dataset.assignRound));
      }
    } catch (error) {
      el.drawerBody.innerHTML = `<div class="card"><p class="muted">加载失败：${esc(error.message)}</p></div>`;
    }
  }

  // 安排面试：选轮次 → 生成题单（知识库选题）
  async function openAssignForm(candidateId, presetRound) {
    const candidate = state.candidates.find((item) => item.id === candidateId)
      || (await api("/api/candidates")).find((item) => item.id === candidateId);
    if (!candidate) { toast("候选人不存在"); return; }
    if (!candidate.jobId) { toast("请先给候选人关联岗位"); return; }
    const job = (await api("/api/jobs")).find(item=>item.id===candidate.jobId);
    if(!job?.rounds?.length)return toast("未找到岗位面试方案，请刷新。");
    if(presetRound && !job.rounds.some(r=>r.id===presetRound))return toast("岗位已取消该轮次，请从候选人列表重新安排。");

    el.drawerTitle.textContent = `安排面试 · ${candidate.name}`;
    el.drawerBody.innerHTML = `
      <div class="card">
        <p class="muted">岗位：<b>${esc(job?.title || "")}</b> · 知识库 ${job?.kb?.stale ? '<span class="badge warn">旧题已停用，按新方案出题</span>' : job?.kb?.generated ? `<span class="badge green">${job.kb.topics} 个知识点</span>` : `<span class="badge warn">未生成，将按 JD 现生成题单</span>`}</p>
        <div class="field" style="margin-top:14px"><label>面试轮次</label>
          <select class="select" id="assignRound" aria-label="面试轮次">
            ${job.rounds.map(r=>`<option value="${r.id}" ${presetRound===r.id?"selected":""}>${esc(r.name)} · ${esc(r.subtitle)}（${r.count} 题 / 约 ${r.minutes} 分钟 / 最多追问 ${r.followUps??2} 次）</option>`).join("")}
          </select></div>
        <div id="overrideBox" hidden><label for="overrideReason" id="overrideLabel"></label>
          <textarea id="overrideReason" class="input" maxlength="300" rows="2" placeholder="说明继续安排的依据，将写入操作日志"></textarea></div>
        <div class="row"><button class="btn primary" id="doAssign">生成题单并安排</button><span class="hint" id="assignMsg"></span></div>
        <p class="hint">优先使用有效的岗位题库，缺题时按面试方案补充。已考过的知识点会降低选用优先级。</p>
      </div>`;
    showDrawer();
    // 桌面和手机共享轮次选项，旋转屏幕后保留当前选择。
    const select = $("#assignRound");
    const choices = document.createElement("div");
    choices.className = "round-options";
    choices.setAttribute("role","radiogroup");
    choices.setAttribute("aria-label","面试轮次");
    for (const option of select.options) {
      const label = document.createElement("label");
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = "mobileRound";
      radio.value = option.value;
      radio.checked = option.selected;
      radio.addEventListener("change", () => { select.value = radio.value; select.dispatchEvent(new Event("change")); });
      const [title, detail] = option.text.split("（");
      const copy = document.createElement("span");
      copy.textContent = title;
      const caption = document.createElement("small");
      caption.textContent = (detail || "").replace("）", "");
      copy.append(caption);
      label.append(radio,copy);
      choices.append(label);
    }
    select.after(choices);
    select.addEventListener("change", () => {
      for (const radio of choices.querySelectorAll("input")) radio.checked = radio.value === select.value;
    });
    const override=$("#overrideReason");
    function refreshOverride(){
      const warning=candidate.rounds?.find(r=>r.round===select.value)?.progressionWarning;
      $("#overrideBox").hidden=!warning;
      $("#overrideLabel").textContent=warning?warning+"，请填写继续安排的理由":"";
      override.value="";
      $("#assignMsg").textContent="";
    }
    select.addEventListener("change",refreshOverride);
    refreshOverride();
    $("#doAssign").addEventListener("click", async () => {
      const round = $("#assignRound").value;
      const overrideReason=override.value.trim();
      if(!$("#overrideBox").hidden&&overrideReason.length<2){
        $("#assignMsg").textContent="请填写继续安排的理由。";
        override.focus();
        return;
      }
      const button = $("#doAssign");
      button.disabled = true;
      button.innerHTML = `<span class="spinner"></span> 选题中…`;
      try {
        const data = await api("/api/interviews", "POST", { candidateId: candidate.id, jobId: candidate.jobId, round, overrideReason, llmConsent: true });
        if (!button.isConnected || !el.drawer.classList.contains("show")) {
          toast("已安排面试");
          return;
        }
        el.drawerBody.scrollTop = 0;
        renderAssignPreview(data, candidate);
        toast("已安排，候选人登录后即可看到");
      } catch (error) {
        $("#assignMsg").textContent = error.message;
        button.disabled = false;
        button.textContent = "生成题单并安排";
      }
    });
  }

  function renderAssignPreview(data, candidate) {
    el.drawerBody.innerHTML = `
      <div class="card">
        <p class="card-title">已安排：${esc(candidate.name)} · ${esc(data.roundName)}</p>
        <p class="muted">状态：待候选人开始 · 共 ${data.preview.length} 题 · 选题来源：${data.kbSource === "library" ? "内置技术题库" : data.kbSource === "knowledge-base" ? "岗位知识库" : data.kbSource === "role-template" ? "岗位基础题" : "按 JD 现生成"}</p>
        <div class="chips" style="margin-top:10px">${(data.jd?.mustHave || []).slice(0, 6).map((item) => `<span>${esc(item).slice(0, 20)}</span>`).join("")}</div>
      </div>
      <div class="card" style="margin-top:12px">
        <p class="card-title">题单预览</p>
        ${data.preview.map((item, index) => `
          <div class="qa-item"><div class="q"><b>${index + 1}.</b> ${esc(item.question)}</div>
            <div class="meta">${esc(item.topic)} · ${esc(item.dimension)}</div></div>`).join("")}
      </div>`;
  }

  // ---------- 面试安排 ----------
  // 状态文案与徽章分开：已过期/已取消用中性徽章，避免和「异常告警」混淆。
  const statusLabel = { assigned: "待开始", in_progress: "进行中", completed: "已完成", expired: "已过期", abandoned: "已中断", cancelled: "已取消" };
  const statusBadge = { assigned: "", in_progress: "warn", completed: "green", abandoned: "warn", expired: "", cancelled: "" };
  // 已过期 / 已取消是终止态，取消没有意义，给「重新安排」；已中断还能接着答，也可取消。
  const cancellable = new Set(["assigned", "in_progress", "abandoned"]);
  const reassignable = new Set(["expired", "cancelled", "abandoned"]);

  async function renderAssignments() {
    // 直接用「全部场次」接口：按候选人 × 轮次聚合只能看到最新一条，取消与过期的历史安排会消失。
    const [jobs, rows, candidates] = await Promise.all([api("/api/jobs"), api("/api/interviews?all=1"), api("/api/candidates")]);
    state.jobs = jobs;
    state.candidates = candidates;
    const all = rows.map((row) => ({
      interviewId: row.id,
      candidateName: row.candidateName,
      jobTitle: row.role || "—",
      name: row.roundName,
      round: row.round || "r1",
      candidateId: row.candidateId || null,
      status: row.status,
      startedAt: row.startedAt,
      total: row.total,
      verdict: row.verdict,
      done: row.status === "completed"
    }));
    all.sort((a, b) => String(b.startedAt || "").localeCompare(String(a.startedAt || "")));

    el.topbarActions.innerHTML = `<button class="btn primary" id="quickAssign">安排面试</button>`;
    $("#quickAssign").addEventListener("click", () => navigate("candidates"));

    el.content.innerHTML = `
      <div class="card">
        <p class="card-title">全部面试场次 <span class="muted" style="font-weight:400">首次登录请在候选人档案生成激活邀请，已注册用户用手机号和密码登录；安排后 72 小时未开始自动过期</span></p>
        <div class="table-wrap">
          <table class="table records assignments">
            <thead><tr><th>候选人</th><th>岗位</th><th>轮次</th><th>状态</th><th>得分</th><th>结论</th><th>创建时间</th><th style="width:170px">操作</th></tr></thead>
            <tbody>${all.map((item) => `
              <tr>
                <td data-label="候选人" class="name">${esc(item.candidateName)}</td>
                <td data-label="岗位" class="muted">${esc(item.jobTitle)}</td>
                <td data-label="轮次">${esc(item.name)}</td>
                <td data-label="状态"><span class="badge ${statusBadge[item.status] || ""}">${statusLabel[item.status] || item.status}</span></td>
                <td data-label="得分" class="score ${scoreClass(item.total, item.round)}">${item.total ?? "-"}</td>
                <td data-label="结论" class="muted">${esc(item.verdict || "-")}</td>
                <td data-label="创建时间" class="muted">${item.startedAt ? new Date(item.startedAt).toLocaleString("zh-CN") : "-"}</td>
                <td data-label="操作"><div class="row">
                  ${item.done ? `<button class="btn small" data-report="${item.interviewId}">报告</button>` : ""}
                  ${reassignable.has(item.status) && item.candidateId && can("assignments:manage")
                    ? `<button class="btn small primary" data-reassign="${item.candidateId}" data-round="${item.round}">重新安排</button>` : ""}
                  ${cancellable.has(item.status) && can("assignments:manage")
                    ? `<button class="btn small danger" data-cancel="${item.interviewId}">取消安排</button>` : ""}
                </div></td>
              </tr>`).join("") || `<tr><td colspan="8" class="empty">还没有安排</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>`;
    for (const button of el.content.querySelectorAll("[data-report]")) {
      button.addEventListener("click", () => openReport(button.dataset.report));
    }
    for (const button of el.content.querySelectorAll("[data-reassign]")) {
      button.addEventListener("click", () => openAssignForm(button.dataset.reassign, button.dataset.round));
    }
    for (const button of el.content.querySelectorAll("[data-cancel]")) {
      button.addEventListener("click", async () => {
        if (!confirm("取消这场安排？候选人那边会显示「已取消」，之后需要重新安排才能作答。")) return;
        button.disabled = true;
        try {
          await api(`/api/interviews/${button.dataset.cancel}`, "PATCH", { status: "cancelled" });
          toast("已取消这场安排");
          renderAssignments();
        } catch (error) {
          toast(error.message);
          button.disabled = false;
        }
      });
    }
  }

  // ---------- 报告 ----------
  let reviewPage=null;
  async function renderReports() {
    const pending=reviewPage!==null;
    const data=await api("/api/interviews"+(pending?"?review=1&page="+reviewPage:""));
    if(pending&&reviewPage>0&&!data.length){reviewPage--;return renderReports();}
    const more=pending&&data.length>50;
    if(more)data.pop();
    el.topbarActions.innerHTML = can("exports:run")
      ? `<a class="btn" href="/api/export/reports.csv" download>导出 CSV</a>` : "";
    el.content.innerHTML = `
      <div class="card">
        <div class="actions" style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px">
          <button class="btn ${pending?"":"primary"}" data-reports="all">最近完成</button>
          <button class="btn ${pending?"primary":""}" data-reports="pending">待复核队列</button>
          ${pending&&reviewPage>0?'<button class="btn" data-reports="prev">上一页</button>':""}
          ${more?'<button class="btn" data-reports="next">下一页</button>':""}
        </div>
        <div class="table-wrap">
          <table class="table records reports">
            <thead><tr><th>候选人</th><th>岗位</th><th>轮次</th><th>总分</th><th>结束时间</th><th></th></tr></thead>
            <tbody>${data.map((row) => `
              <tr><td data-label="候选人" class="name">${esc(row.candidateName || "-")}</td>
                <td data-label="岗位" class="muted">${esc(row.role)}</td>
                <td data-label="轮次"><span class="badge">${esc(row.roundName || "一面")}</span></td>
                <td data-label="总分" class="score ${scoreClass(row.total, row.round)}">${row.total ?? (row.provisionalTotal!=null?"暂估 "+esc(row.provisionalTotal):"待复核")}</td>
                <td data-label="结束时间" class="muted">${row.endedAt ? new Date(row.endedAt).toLocaleString("zh-CN") : "-"}</td>
                <td data-label=""><button class="btn small" data-report="${row.id}">${row.pendingCount?"复核 "+esc(row.pendingCount)+" 题":"查看报告"}</button></td></tr>`).join("")
              || `<tr><td colspan="6" class="empty">${pending?"没有待复核的报告":"还没有已完成的面试"}</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>`;
    for(const button of el.content.querySelectorAll("[data-reports]")){
      button.onclick=()=>{
        const action=button.dataset.reports;
        reviewPage=action==="all"?null:action==="pending"?0:reviewPage+(action==="next"?1:-1);
        renderReports().catch(error=>toast(error.message));
      };
    }
    for (const button of el.content.querySelectorAll("[data-report]")) {
      button.addEventListener("click", () => openReport(button.dataset.report));
    }
  }

  // 报告详情：分数、维度、逐题判定（含覆盖要点与原话证据）
  async function openReport(interviewId) {
    setHash("reports", { id: interviewId });
    el.drawerTitle.textContent = "面试报告";
    el.drawerBody.innerHTML = `<div class="empty"><span class="spinner"></span></div>`;
    showDrawer();
    try {
      const data = await api(`/api/interviews/${interviewId}`);
      const report = data.report;
      if (!report) { el.drawerBody.innerHTML = `<div class="card"><p class="muted">这场还没有报告。</p></div>`; return; }
      const verdictClass = report.verdict?.code === "no" ? "red" : ["hold","review"].includes(report.verdict?.code) ? "warn" : "green";
      el.drawerTitle.textContent = `${data.candidateName || data.role} · ${report.roundName}报告`;
      const fit=data.coverage;
      const dims = report.dimensions || [];
      // 作答方式与粘贴拦截：前端已禁止复制粘贴，这里统计的是「尝试过被拦下」的次数。
      // 拦截次数集中在某一道题，往往意味着候选人在找外部答案，值得面谈时追问。
      const answerRows = data.answers || [];
      const memory=data.memory||[];
      const sourceLink=id=>{
        const n=answerRows.findIndex(a=>a.id===id);
        if(n<0)return "";
        return `<button type="button" class="btn small" data-verify-audio="${Number(id)}">作答 ${n+1} · ${answerRows[n].audio?"原文和录音":"原文"}</button>`;
      };
      const pasteTotal = answerRows.reduce((sum, item) => sum + (item.pasteBlocked || 0), 0);
      // 澄清流水：候选人主动说「没听懂」的记录。它不代表能力，只说明题目表述是否有歧义。
      const clarifications = data.clarifications || [];
      // 监考：离开页面次数与时长最能说明问题，60 秒或 4 次以上直接标红。
      const proctoring = data.proctoring || null;
      const awayCount = proctoring?.awayCount || 0;
      const awaySeconds = Math.round((proctoring?.awayMs || 0) / 1000);
      const printAttempts = proctoring?.printAttempts || 0;
      const awayEvents = (proctoring?.events || []).slice(-8).reverse();
      const proctorLevel = awayCount >= 4 || awaySeconds >= 60 ? "red" : awayCount >= 2 ? "warn" : "";
      el.drawerBody.innerHTML = `
        <div class="card">
          <div class="report-head">
            <div>
              ${report.total==null&&report.provisionalTotal!=null?
                `<div class="big-score">暂估 ${esc(report.provisionalTotal)}</div>
                 <p class="hint">只统计已判分的题目，跳过计零分。待复核题暂不计入，按已覆盖维度加权。仅供参考，不参与排名或通过判断。</p>`:
                `<div class="big-score ${scoreClass(report.total, report.round)}">${report.total??"—"}</div>`}
              <div class="muted" style="margin-top:6px">${esc(report.roundName)}综合得分 <span class="muted" style="font-size:11px">（满分 100）</span></div>
            </div>
            <div style="flex:1; min-width:220px">
              <span class="badge ${verdictClass}" style="font-size:13px; height:26px">${esc(report.verdict?.label || "")}</span>
              <p class="hint" style="margin-top:8px">${esc(report.verdict?.hint || "")}</p>
              ${report.participation?`<p class="hint">主问题作答 ${esc(report.participation.answered)} / ${esc(report.participation.total)}（${esc(report.participation.percent)}%） · 主动跳过 ${esc(report.participation.skipped)} · 待复核 ${esc(report.participation.pending)}</p>`:""}
            </div>
          </div>
          ${report.screening?`<section class="card" style="margin:14px 0;overflow-wrap:anywhere">
            <p class="card-title">岗位要求与实际经历核对</p>
            <p class="hint">简历仅提供线索。支持表示有作答证据，资质和履历真实性仍需 HR 核验。未问到的项目不判为不符合。</p>
            ${report.screening.checks.map(x=>`<div style="padding:10px 0;border-top:1px solid #e7ebf0">
             <span class="badge">${esc(x.required?"必备":"职责")} · ${esc(x.kind)}</span> <b>${esc(x.label)}</b>
             <span class="badge ${x.status==="支持"?"green":"warn"}">${esc(x.status)}</span>
             <p>简历线索　${esc(x.resume||"未找到直接描述")}</p>
             <p>面试原话　${esc(x.quote||"暂无可核实的原话")} ${x.answerId?sourceLink(x.answerId):""}</p>
             ${x.reason?"<p>"+esc(x.reason)+"</p>":""}
            </div>`).join("")||"未设置具体岗位要求，请结合简历复核。"}</section>`:`<section class="card" style="margin:14px 0;overflow-wrap:anywhere">
            <p class="card-title">本轮 JD 要求覆盖率 · ${fit?.percent==null?"暂无可统计要求":fit.percent+"%（"+fit.covered+" / "+fit.total+"）"}</p>
            <p class="hint">按面试安排时的岗位要求统计。主问题直接考察且已作答即计入覆盖，待复核也计入。仅在追问中提到的要求不单独计入。跳过和未提问留在分母，资历另核项不计入分母。覆盖率不代表达标率。</p>
            ${(fit?.rows||[]).map(r=>`<div style="padding:9px 0;border-top:1px solid #e7ebf0">
              <span class="badge">${esc(r.kind)}</span> ${esc(r.label)}
              <span class="badge ${r.status==="有达标证据"?"green":r.status==="需加强"?"red":"warn"}">${esc(r.status)}</span>
              ${r.items.map(t=>t.answerId&&t.status!=="已跳过"?`<button class="btn small" data-verify-audio="${Number(t.answerId)}">第 ${t.number} 题 · ${esc(t.status)}</button>`:"").join(" ")}
            </div>`).join("")}
            <p class="hint">单项关联题低于 3 档标为需加强，多项共用一题请分项核实。自动关联可能遗漏近义表述，请结合原话确认。</p>
          </section>`}
          <div class="report-grid">
            <div class="radar-wrap">${report.total==null?"复核后显示能力图":radarSvg(dims)}</div>
            <div class="dim-list">
              ${dims.map((item) => item.score == null
                ? `<div class="dim-row"><span>${esc(item.name)}</span><div class="bar"></div><span class="num">${item.needsReview?"待复核":"未考察"}</span></div>`
                : `<div class="dim-row">
                  <span>${esc(item.name)} <span class="muted" style="font-size:11px">${Math.round(item.weight * 100)}%</span></span>
                  <div class="bar"><i class="${item.score >= 75 ? "" : item.score >= 60 ? "mid" : "low"}" style="width:${item.score}%"></i></div>
                  <span class="num">${item.score}</span>
                </div>`).join("")}
            </div>
          </div>
          <p class="rule-note"><b>评分规则 · ${esc(report.scoringRule?.name || "首答为主、追问补充")}</b>${esc(report.scoringRule?.desc || "")}</p>
        </div>
        ${report.logistics?.length ? '<div class="card"><p class="card-title">HR 沟通记录 · 不计分</p>'+report.logistics.map(x=>'<p><b>'+esc(x.topic)+'</b>　'+esc(x.answer)+'</p>').join("")+'</div>' : ""}
        ${report.opening ? `<div class="card" style="margin-top:12px">
          <p class="card-title">开场 · 自我介绍 <span class="muted" style="font-weight:400">不计分 · 后续承接题的线索来源</span></p>
          <p style="margin:0 0 8px;font-size:12px;color:#666">${esc(report.opening.question || "")}</p>
          <div class="q" style="font-size:13px;line-height:1.7;color:#333">${esc(report.opening.answer || "")}</div>
          <p class="rule-note">${esc(report.opening.note || "")}${report.opening.words ? ` 约 ${report.opening.words} 字。` : ""}</p>
        </div>` : ""}
        <div class="card" style="margin-top:12px">
          <p class="card-title">整体判断</p>
          <p style="margin:0;font-size:13px;line-height:1.7;color:#333">${esc(report.summary || "")}</p>
          ${(report.strengths || []).length ? `<p class="card-title" style="margin-top:14px">亮点</p><ul style="margin:0;padding-left:18px;font-size:13px;color:#333">${report.strengths.map((text) => `<li>${esc(text)}</li>`).join("")}</ul>` : ""}
          ${memory.length?`<details class="memory-panel">
            <summary>本场作答摘录 · ${memory.length} 条</summary>
            <p class="hint">以下为候选人转写原文。主题和更正标记由系统整理，供人工核对，不参与评分。</p>
            <input type="search" id="memoryFilter" aria-label="搜索本场作答摘录" placeholder="搜索原话、主题或题目" style="width:100%">
            <div style="max-height:360px;overflow:auto;overflow-wrap:anywhere">
              ${memory.map(r=>`<div data-memory-row style="padding:12px 0;border-bottom:1px solid var(--line)">
                <div class="hint">${esc(r.question)}</div>
                ${r.tags.map(t=>`<span class="badge">${esc(t)}</span>`).join(" ")}
                ${r.correction?'<span class="badge warn">可能的更正</span>':""}
                ${r.facts.filter(f=>f.replacedBy).map(f=>`<span class="badge warn">${esc(f.label)}有后续更正</span> ${sourceLink(f.replacedBy)}`).join("")}
                <p style="white-space:pre-wrap;margin:6px 0">${esc(r.quote)}</p>
                ${sourceLink(r.answerId)}
                ${r.facts.filter(f=>f.corrects).map(f=>` 更正前 ${sourceLink(f.corrects)}`).join("")}
              </div>`).join("")}
              <p class="hint" id="noMemoryMatch" hidden>没有找到匹配的摘录</p>
            </div>
          </details>`:""}
          ${(data.resumeChecks||[]).length ? `<p class="card-title">经历核对 · 不计分</p>
            <p class="hint">不同项目、统计周期或语音转写都可能造成差异，请结合录音确认。</p>
            ${data.resumeChecks.map(x=>`<div class="card"><strong>${esc(x.label)}</strong>
              <p>${x.source==="history"?"此前作答":"简历原文"} · ${esc(x.claim)} ${sourceLink(x.sourceId)}</p><p>作答原文 · ${esc(x.spoken)}</p>
              <p>候选人说明 · ${esc(x.reply||"未补充说明")}</p>
              <button type="button" class="btn small" data-verify-audio="${Number(x.answerId)}">查看这段作答</button></div>`).join("")}` : ""}
          ${(report.risks || []).length ? `<p class="card-title" style="margin-top:14px">待核实</p><ul style="margin:0;padding-left:18px;font-size:13px;color:#333">${report.risks.map((text) => `<li>${esc(text)}</li>`).join("")}</ul>` : ""}
          ${(report.nextRound || []).length ? `<p class="card-title" style="margin-top:14px">${report.finalRound?"建议核实事项":"下一轮重点"}</p><ul style="margin:0;padding-left:18px;font-size:13px;color:#333">${report.nextRound.map((text) => `<li>${esc(text)}</li>`).join("")}</ul>` : ""}
        </div>
        <div class="card" style="margin-top:12px">
          <p class="card-title">复练建议 <span class="muted" style="font-weight:400">按缺口给动作，不写「多练习」这种空话</span></p>
          ${(report.drills || []).length ? (report.drills || []).map((drill, index) => `
            <div class="drill">
              <div class="drill-head"><b>${index + 1}. ${esc(drill.topic || "本题")}</b>${drill.gap ? `<span class="miss">缺 ${esc(drill.gap)}</span>` : ""}</div>
              ${drill.action ? `<p class="drill-line"><span class="drill-tag">怎么练</span>${esc(drill.action)}</p>` : ""}
              ${drill.standard ? `<p class="drill-line"><span class="drill-tag">达标</span>${esc(drill.standard)}</p>` : ""}
            </div>`).join("") : `<p class="muted" style="font-size:13px">${report.total==null?"待复核后再确定练习方向。":"暂无专项练习建议。"}</p>`}
        </div>
        <div class="card" style="margin-top:12px">
          <p class="card-title">逐题点评 <span class="muted" style="font-weight:400">按整题独立作答评定，原话与录音可供核对</span></p>
          ${(report.questions || []).map((item, index) => `
            <div class="qa-item">
              <div class="q"><b>${index + 1}.</b> ${esc(item.question)}</div>
              <div class="meta">${esc(item.displayTopic || item.topic || "")} · ${esc(item.displayDimension || item.dimension || "")} ·
                <span class="score ${item.score >= 3 ? "good" : item.score === 2 ? "mid" : "low"}">${item.score==null?"待复核":item.points!=null?item.points+" / 100"+(report.scoringRule?.assessment==="bands"?" · "+esc(item.levelText):""):item.score+" / 4"}</span>
                ${scoreChain(item)}
                ${item.adjusted ? `<span class="badge warn" style="margin-left:6px">评分已调整</span>` : ""}
                <span class="badge" style="margin-left:6px">${({llm:"模型",review:"待核实",human:"人工",skip:"跳过"})[item.judgedBy]||"规则"}</span>
              </div>
              ${item.criteria?`<p class="hint">${Object.entries(item.criteria).map(([k,v])=>({core:"岗位核心",practice:"解决问题",knowledge:"专业知识",risk:"风险意识",correctness:"核心",reasoning:"逻辑",application:"实践",limits:"边界",validation:"验证"})[k]+" "+v+(item.points!=null?"/100（权重 "+Number(report.scoringRule.weights[k])+"）":"/4")).join(" · ")}</p>`:""}
              ${item.score===null && item.answerId && can("reports:view_all")?`<div class="card" data-review="${Number(item.answerId)}">
                <p>首答 · ${esc(answerRows.find(a=>a.id===item.answerId)?.answer||"")}</p>
                ${item.followUps.map(f=>"<p>"+esc(f.question)+"<br>"+esc(f.answer)+"</p>").join("")}
                <button class="btn small" data-verify-audio="${Number(item.answerId)}">定位录音</button>
                ${item.canRescore?`<button class="btn small primary" data-rescore="${esc(interviewId)}">重新评分</button>
                  <p class="hint">上次自动评分因服务故障中断。服务恢复后可按原始作答补评，或在下方人工评分。</p>`:""}
                <div class="field"><label>整题评分</label>${report.scoringRule.scale===100?'<input class="select" type="number" min="0" max="100" step="1" name="reviewPoints" placeholder="0 至 100 分">':`<select class="select" name="reviewLevel"><option value="">选择档位</option>${["未作答或偏题","核心错误","部分正确","合格","优秀"].map((x,i)=>'<option value="'+i+'">'+i+" · "+x+'</option>').join("")}</select>`}</div>
                <div class="field"><label>复核依据（候选人可见）</label><textarea class="textarea" maxlength="300" placeholder="引用回答中的具体信息说明判断"></textarea></div>
                <button class="btn primary" data-submit-review="${esc(interviewId)}">确认复核</button>
              </div>`:""}
              ${item.pointBreakdown?'<details class="fb"><summary>逐点计分 · 首答 '+item.pointBreakdown.first+' 分 · 补答 '+item.pointBreakdown.supplement+' 分 · 提示复述涉及 '+item.pointBreakdown.copiedWeight+' 分</summary><small>评分版本 '+esc(item.pointBreakdown.revision||'')+'</small>'+item.pointBreakdown.rows.map(p=>'<p><b>'+p.earned+' / '+p.weight+'</b>　'+esc(p.criterion)+'<br>'+esc(p.reason)+(p.quote?'<br>原话　'+esc(p.quote):'')+(p.copied?' · 提示复述不计分':'')+'</p>').join("")+(item.pointBreakdown.fatal?'<p>关键错误，最高 39 分　'+esc(item.pointBreakdown.fatalRule)+'</p>':'')+'</details>':""}
              ${item.taskChecks?.length ? '<details class="fb"><summary>查看题目要求与作答对照</summary>'+item.taskChecks.map(t=>
                '<p><strong>'+esc(({correct:"已满足",wrong:"有误",missing:"遗漏"})[t.status]||"待核")+'</strong> · '+esc(t.expected)+'<br>作答概括　'+esc(t.actual||"未提及")+'</p>').join("")+'</details>' : ""}
              ${item.scoreReason ? `<div class="fb" style="color:#5b6472">计分依据：${esc(item.scoreReason)}</div>` : ""}
              ${item.feedback && item.feedback!==item.scoreReason ? `<div class="fb">${esc(item.feedback)}</div>` : ""}
              ${item.consensus ? '<p class="hint">三次评分一致，证据已定位，置信度中等</p>' : ""}
              <div class="chips">
                ${(item.covered || []).slice(0, 5).map((text) => `<span class="hit">✓ ${esc(text).slice(0, 24)}</span>`).join("")}
                ${(item.missed || []).slice(0, 3).map((text) => `<span class="miss">${report.scoringRule?.assessment==="bands"?"工作影响":"可补充"} · ${esc(text)}</span>`).join("")}
              </div>
              ${item.reviewReason ? '<p class="badge warn">建议人工复核 · '+esc(item.reviewReason)+'</p>' : ""}
              ${(item.evidence || []).map((text,i)=>`<p class="hint">原话证据 · 「${esc(text)}」 ${(item.evidenceSources?.[i]||[]).map(sourceLink).join(" ")}</p>`).join("")}
              ${(item.followUps||[]).filter(f=>f.clarification).map(f=>`<p class="hint"><b>疑点核实 · ${esc(({condition:"关键条件",evidence:"依据",conflict:"说法不一致",speech:"转写确认"})[f.clarification.kind]||"补充说明")}</b><br>原话「${esc(f.clarification.quote)}」<br>核实问题　${esc(f.question)}<br>补充回答　${esc(f.answer==="[已跳过]"?"已跳过，保留先前作答":f.answer)}</p>`).join("")}
              ${(item.followUps || []).length ? `<p class="hint">追问 ${item.followUps.length} 次：${item.followUps.map((follow) => `[${FOLLOWUP_LABELS[follow.followUpType] || "追问"}]「${esc(follow.question).slice(0, 40)}${follow.question.length > 40 ? "…" : ""}」`).join(" ")}${item.hintFollowUps ? `　其中降维 ${item.hintFollowUps} 次已给方向，不计补分。` : ""}</p>` : ""}
            </div>`).join("")}
        </div>
        <div class="card" style="margin-top:12px">
          <p class="card-title">监考记录 <span class="muted" style="font-weight:400">离开页面与打印尝试由候选人端上报，仅作参考</span>${proctorLevel ? `<span class="badge ${proctorLevel}" style="margin-left:8px">离开 ${awayCount} 次 · 累计 ${awaySeconds} 秒</span>` : ""}</p>
          ${proctoring
            ? `<div class="monitor-stats">
                <div><div class="muted" style="font-size:11px">离开面试页</div><div style="font-size:20px;font-weight:650">${awayCount} 次</div></div>
                <div><div class="muted" style="font-size:11px">累计离开时长</div><div style="font-size:20px;font-weight:650">${awaySeconds} 秒</div></div>
                <div><div class="muted" style="font-size:11px">打印尝试</div><div style="font-size:20px;font-weight:650">${printAttempts} 次</div></div>
              </div>
              ${awayEvents.length ? `<p class="card-title" style="margin-top:14px">离开明细 <span class="muted" style="font-weight:400">最近 ${awayEvents.length} 条</span></p>
                <ul style="margin:0;padding-left:18px;font-size:12px;color:#333;line-height:1.8">
                  ${awayEvents.map((item) => `<li>${new Date(item.at).toLocaleString("zh-CN")} · ${item.type === "blur" ? "切到其他窗口" : "切到其他页面/App"} · ${Math.round((item.ms || 0) / 1000)} 秒</li>`).join("")}
                </ul>` : `<p class="hint" style="margin:8px 0 0">没有离开记录。</p>`}`
            : `<p class="muted" style="font-size:13px">这场没有监考记录（老数据，或候选人全程未离开页面）。</p>`}
          ${clarifications.length ? `<p class="card-title" style="margin-top:14px">面试交流记录 <span class="muted" style="font-weight:400">以下请求不计分，不计入正式回答</span></p>
            <ul style="margin:0;padding-left:18px;font-size:12px;color:#333;line-height:1.8">
              ${clarifications.slice(-6).map((item) => `<li>${new Date(item.at).toLocaleString("zh-CN")}${item.asked ? ` · 候选人「${esc(item.asked)}」${item.reply ? " · 面试官「"+esc(item.reply)+"」" : ""}` : " · 未写明疑问，要求解释题意"}</li>`).join("")}
            </ul>` : ""}
          <p class="hint" style="margin-top:10px">浏览器无法阻止、也感知不到系统截图与录屏。候选人面试页已铺「姓名末两字 + 手机后四位 + 时间」水印，截图流出可反查到人。</p>
        </div>
        <div class="card" style="margin-top:12px">
          <p class="card-title">录音回放 <span class="muted" style="font-weight:400">共 ${data.audio?.count || 0} 段，留存 ${data.audio?.retentionDays || 90} 天，到期自动删除</span>${pasteTotal ? `<span class="badge warn" style="margin-left:8px">本场拦截粘贴 ${pasteTotal} 次</span>` : ""}${clarifications.length ? `<span class="badge" style="margin-left:8px">交流记录 ${clarifications.length} 条</span>` : ""}</p>
          ${answerRows.length ? answerRows.map((item, index) => {
            const modeLabel = { voice: "语音作答", typed: "手动打字", mixed: "语音 + 打字", skipped: "跳过" }[item.inputMode] || "未记录";
            // 语音表达画像：客观参考项，不进总分。语速 + 有效时长 + 停顿 + 填词 + 音量均值。
            const sp = item.speech;
            const speechLine = sp
              ? `语速 ${sp.wpm} 字/分 · 有效语音 ${(sp.activeMs / 1000).toFixed(1)} 秒 · 停顿 ${(sp.silenceMs / 1000).toFixed(1)} 秒${sp.maxSilenceMs >= 3000 ? `（最长 ${(sp.maxSilenceMs / 1000).toFixed(1)} 秒）` : ""} · 填词 ${sp.fillers} 次`
              : "";
            return `
            <div class="qa-item" id="recording-${Number(item.id)}" tabindex="-1">
              <div class="q"><b>${index + 1}.</b> ${esc(item.question_text)}${item.is_follow_up ? ` <span class="badge warn">追问</span>` : ""}</div>
              <div class="meta">${item.audio
                ? `${Math.round((item.audio.durationMs || 0) / 1000)} 秒 · ${Math.round((item.audio.bytes || 0) / 1024)} KB`
                : "未留存录音（文字作答，或已被删除 / 超过留存期）"} · ${modeLabel}${item.pasteBlocked ? ` <span class="badge warn">粘贴被拦 ${item.pasteBlocked} 次</span>` : ""}</div>
              ${sp ? `<div class="meta" style="color:var(--text-2);margin-top:4px">${esc(speechLine)}</div>` : ""}
              <p style="white-space:pre-wrap;overflow-wrap:anywhere">${esc(item.answer||"未作答")}</p>
              ${item.audio ? `<audio controls preload="none" src="${esc(item.audio.url)}" style="width:100%;margin-top:8px;height:34px"></audio>` : ""}
            </div>`;
          }).join("") : `<p class="empty">这场没有作答记录</p>`}
          ${can("reports:view_all") && (data.audio?.count || 0) > 0
            ? `<div class="row" style="margin-top:12px"><button class="btn small danger" id="purgeAudio" data-interview="${esc(interviewId)}">删除本场录音</button><span class="hint">只删音频，报告与转写文本保留</span></div>`
            : ""}
        </div>`;
    } catch (error) {
      el.drawerBody.innerHTML = `<div class="card"><p class="muted">加载失败：${esc(error.message)}</p></div>`;
    }
  }

  // 删录音是不可逆动作，而且是「删证据」而不是「删数据」：必须说清保留什么、删掉什么。
  document.addEventListener("click", async (event) => {
    const retry=event.target.closest("[data-rescore]");
    if(retry){
      const root=retry.closest("[data-review]");
      if(!confirm("重新调用评分模型核对本题原始作答和追问？将产生模型调用费用，成功后更新报告。"))return;
      const manual=root.querySelector("[data-submit-review]");
      retry.disabled=manual.disabled=true;
      retry.textContent="评分中…";
      try{
        const id=retry.dataset.rescore;
        const result=await api("/api/interviews/"+id+"/rescore","POST",{answerId:Number(root.dataset.review)});
        if(root.isConnected&&el.content.querySelector(".records.reports"))await renderReports();
        if(root.isConnected&&el.drawer.classList.contains("show"))await openReport(id);
        toast(result.needsReview?"补评仍有疑点，请人工核实":"补评完成，剩余 "+result.remaining+" 题待复核");
      }catch(e){toast(e.message);}
      finally{retry.disabled=manual.disabled=false;retry.textContent="重新评分";}
      return;
    }
    const submit=event.target.closest("[data-submit-review]");
    if(submit){
      const root=submit.closest("[data-review]");
      const field=root.querySelector("[name=reviewPoints],[name=reviewLevel]");
      const score=field.value,reason=root.querySelector("textarea").value.trim();
      if(!score||reason.length<5)return toast("请选择评分并填写至少 5 字依据");
      if(!confirm("确认提交本题复核？完成最后一题后将重新计算总分。"))return;
      submit.disabled=true;
      try{
        await api("/api/interviews/"+submit.dataset.submitReview+"/review","POST",{[field.name==="reviewPoints"?"points":"level"]:Number(score),reason,answerId:Number(root.dataset.review)});
        if(root.isConnected){
          if(el.content.querySelector(".records.reports"))await renderReports();
          if(root.isConnected)await openReport(submit.dataset.submitReview);
        }
        toast("已保存复核结果");
      }catch(e){toast(e.message);submit.disabled=false;}
      return;
    }
    const button = event.target.closest("#purgeAudio");
    if (!button) return;
    if (!confirm("删除这场面试的全部录音？报告与转写文本保留，但录音无法恢复。")) return;
    button.disabled = true;
    try {
      const interviewId = button.dataset.interview;
      const result = await api(`/api/interviews/${interviewId}/audio`, "DELETE");
      toast(`已删除 ${result.deleted} 段录音` + (result.pending ? `，${result.pending} 段等待重试清理` : ""));
      openReport(interviewId);
    } catch (error) {
      toast(error.message);
      button.disabled = false;
    }
  });

  // ---------- 账号与审计 ----------
  async function renderUsers() {
    const [users, logs] = await Promise.all([api("/api/users"), api("/api/audit")]);
    state.users = users;
    el.topbarActions.innerHTML = `<button class="btn primary" id="newUser">新增账号</button>`;
    $("#newUser")?.addEventListener("click", openUserForm);
    el.content.innerHTML = `
      <div class="grid-2">
        <div class="card">
          <p class="card-title">账号</p>
          <table class="table records users">
            <thead><tr><th>账号</th><th>姓名</th><th>角色</th><th>状态</th><th>最近登录</th><th></th></tr></thead>
            <tbody>${users.map((user) => `
              <tr><td data-label="账号" class="name">${esc(user.username)}</td>
                <td data-label="姓名">${esc(user.name)}</td>
                <td data-label="角色"><span class="badge ${user.role === "admin" ? "blue" : ""}">${user.role === "admin" ? "管理员" : "面试官"}</span></td>
                <td data-label="状态"><span class="badge ${user.active ? "green" : "red"}">${user.active ? "启用" : "停用"}</span></td>
                <td data-label="最近登录" class="muted">${user.last_login_at ? new Date(user.last_login_at).toLocaleString("zh-CN") : "-"}</td>
                <td data-label="" class="row"><button class="btn small" data-edit="${user.id}">改密码</button>
                  <button class="btn small" data-toggle="${user.id}">${user.active ? "停用" : "启用"}</button></td></tr>`).join("")}
            </tbody>
          </table>
        </div>
        <div class="card">
          <p class="card-title">操作审计 <span class="muted" style="font-weight:400">最近 100 条</span></p>
          <div class="audit-scroll">
            <table class="table records audit"><tbody>${logs.map((log) => `
              <tr><td data-label="操作人" class="name">${esc(log.user_name || "-")}</td>
                <td data-label="操作">${esc(log.action)}</td>
                <td data-label="内容" class="muted">${esc(log.detail || "").slice(0, 40)}</td>
                <td data-label="时间" class="muted">${new Date(log.created_at).toLocaleString("zh-CN")}</td></tr>`).join("") || `<tr><td class="empty">暂无记录</td></tr>`}
            </tbody></table>
          </div>
        </div>
      </div>`;
    for (const button of el.content.querySelectorAll("[data-edit]")) {
      button.addEventListener("click", () => openUserEdit(users.find((item) => item.id === button.dataset.edit)));
    }
    for (const button of el.content.querySelectorAll("[data-toggle]")) {
      button.addEventListener("click", async () => {
        const user = users.find((item) => item.id === button.dataset.toggle);
        if (!user) return;
        // 停用自己是低级错误，直接挡住，否则没人能再进管理端
        if (user.id === state.user?.id && user.active) return toast("不能停用当前登录的账号");
        try {
          await api(`/api/users/${user.id}`, "PATCH", { active: !user.active });
          toast(user.active ? "已停用" : "已启用");
          navigate("users");
        } catch (error) { toast(error.message); }
      });
    }
  }

  // 改密码：管理员不必知道原密码（scrypt 不可逆），直接重置成新的
  function openUserEdit(user) {
    if (!user) return;
    el.drawerTitle.textContent = `改密码 · ${user.username}`;
    el.drawerBody.innerHTML = `
      <div class="card">
        <div class="field"><label>新密码（至少 8 位）</label>
          <input class="input" id="uNewPassword" type="password" placeholder="重置后请通知本人登录改掉" /></div>
        <div class="field"><label>角色</label><select class="select" id="uEditRole">
          <option value="interviewer" ${user.role === "interviewer" ? "selected" : ""}>面试官（看报告、写评价）</option>
          <option value="admin" ${user.role === "admin" ? "selected" : ""}>管理员（全部权限）</option>
        </select></div>
        <div class="row"><button class="btn primary" id="saveUserEdit">保存</button><span class="hint" id="uEditMsg"></span></div>
      </div>`;
    showDrawer();
    $("#saveUserEdit").addEventListener("click", async () => {
      const password = $("#uNewPassword").value;
      const role = $("#uEditRole").value;
      if (password && password.length < 8) { $("#uEditMsg").textContent = "密码至少 8 位。"; return; }
      try {
        await api(`/api/users/${user.id}`, "PATCH", { ...(password ? { password } : {}), role });
        toast("已保存");
        hideDrawer();
        navigate("users");
      } catch (error) { $("#uEditMsg").textContent = error.message; }
    });
  }

  function openUserForm() {
    el.drawerTitle.textContent = "新增账号";
    el.drawerBody.innerHTML = `
      <div class="card">
        <div class="grid-2">
          <div class="field"><label>账号</label><input class="input" id="uUsername" placeholder="登录用账号" /></div>
          <div class="field"><label>姓名</label><input class="input" id="uName" placeholder="显示名称" /></div>
        </div>
        <div class="grid-2">
          <div class="field"><label>密码（至少 8 位）</label><input class="input" id="uPassword" type="password" /></div>
          <div class="field"><label>角色</label><select class="select" id="uRole">
            <option value="interviewer">面试官（看报告、写评价）</option>
            <option value="admin">管理员（全部权限）</option>
          </select></div>
        </div>
        <div class="row"><button class="btn primary" id="saveUser">创建</button><span class="hint" id="uMsg"></span></div>
      </div>`;
    showDrawer();
    $("#saveUser").addEventListener("click", async () => {
      try {
        await api("/api/users", "POST", {
          username: $("#uUsername").value.trim(), name: $("#uName").value.trim(),
          password: $("#uPassword").value, role: $("#uRole").value
        });
        toast("已创建");
        hideDrawer();
        navigate("users");
      } catch (error) { $("#uMsg").textContent = error.message; }
    });
  }

  // ---------- 抽屉 ----------
  let drawerTrigger;
  function showDrawer() {
    el.toast.classList.remove("show");
    if (!el.drawer.classList.contains("show")) drawerTrigger = document.activeElement;
    el.drawerBody.scrollTop = 0;
    el.appView.inert = true;
    el.drawer.inert = false;
    document.body.classList.add("drawer-open");
    $("#drawerClose").focus({preventScroll:true});
    el.drawer.classList.add("show");
    el.drawerMask.classList.add("show");
  }
  function hideDrawer() {
    document.body.classList.remove("drawer-open");
    el.appView.inert = false;
    el.drawer.inert = true;
    drawerTrigger?.focus({preventScroll:true});
    drawerTrigger = null;
    el.drawer.classList.remove("show");
    el.drawerMask.classList.remove("show");
  }

  // ---------- 事件 ----------
  $("#loginBtn").addEventListener("click", login);
  $("#password").addEventListener("keydown", (event) => { if (event.key === "Enter") login(); });
  $("#logoutBtn").addEventListener("click", async () => {
    await api("/api/auth/logout", "POST", {}).catch(() => {});
    state.user = null;
    showLogin();
  });
  const menu = $("#profileMenu");
  $("#profileButton").addEventListener("click", () => {
    menu.returnValue = "cancel";
    menu.showModal();
  });
  menu.addEventListener("click", event => {
    if (event.target === menu) menu.close("cancel");
  });
  menu.addEventListener("close", () => {
    if (menu.returnValue === "users" && can("users:manage")) navigate("users");
    if (menu.returnValue === "logout") $("#logoutBtn").click();
  });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && el.drawer.classList.contains("show")) hideDrawer();
  });
  $("#drawerClose").addEventListener("click", hideDrawer);
  el.drawerMask.addEventListener("click", hideDrawer);
  for (const button of el.navList.querySelectorAll(".nav-item")) {
    button.addEventListener("click", () => navigate(button.dataset.view));
  }

  boot();
})();
