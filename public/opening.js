// 固定台词与预录音频共用。改动台词后运行 node tools/build-opening.mjs。
export const lines = {
  welcome: "您好，我是今天的 AI 面试官林知夏，很高兴见到您。",
  rules: "请放松，按照自己的实际经历独立作答。面试期间请保持页面打开，切换窗口可能会被记录。",
  voice: "点击开始回答，说完点击回答完毕。没听清，可以直接说，请再说一遍。没理解题意，也可以说，能换个说法吗？好，我们开始吧。",
  closing: "今天的面试到这里就结束了，感谢您的时间和分享。祝您接下来一切顺利！"
};

export function openingSteps(data) {
  const topic = ({hr:"先聊聊您的经历和团队协作，再沟通薪资预期和到岗时间，最后留时间给您提问",tech:"讨论技术问题和方案选择",executive:"讨论管理经历、组织与经营决策",job:"结合岗位实际工作展开交流"})[data.roundTrack] || {
    r1:"聊聊您的过往经历和专业技能",
    r2:"深入聊聊您遇到的实际难题和做过的选择",
    r3:"聊聊您的职业规划、协作经历和对岗位的期待"
  }[data.round] || "聊聊您的经历和对岗位的理解";
  const role = data.role && data.role !== "未指定岗位" ? data.role : "";
  const round = {r1:"第一轮面试",r2:"第二轮面试",third:"第三轮面试",r3:"终面"}[data.round] || "面试";
  const time = data.minutes > 0 ? "预计需要" + data.minutes + "分钟。" : "";
  const step = (title, clip) => ({title, text:lines[clip], clip});
  return [
    step("欢迎参加面试", "welcome"),
    {title:"本轮安排", text:`欢迎参加${data.company || ""}${role ? role + "岗位的" : ""}${round}。我们会${topic}。${time}`},
    step("面试提醒", "rules"),
    step("语音作答","voice")
  ];
}

export function speechText(text){
    // 仅调整朗读输入。界面、原题、评分和转写热词继续使用原拼写。
    const terms={mysql:"My S Q L",postgresql:"Postgres Q L",sql:"S Q L",jvm:"J V M",jdk:"J D K",
      api:"A P I",http:"H T T P",https:"H T T P S",tcp:"T C P",udp:"U D P",gpu:"G P U",cpu:"C P U",
      rag:"R A G",llm:"L L M",qps:"Q P S",k8s:"Kubernetes","c++":"C plus plus","c#":"C sharp","node.js":"Node J S",
      redis:"Redis",java:"Java",kubernetes:"Kubernetes",javascript:"JavaScript"};
    const spoken=String(text||"").replace(/\b(?:C\+\+|C#|Node\.js|[a-z][a-z0-9]*)(?!\w)/gi,
      word=>Object.hasOwn(terms,word.toLowerCase())?" "+terms[word.toLowerCase()]+" ":word);
    return spoken.replace(/ +([，。？！、；：])/g,"$1").replace(/\s+/g," ").trim().replace(/([。！？；!?;]) +/g,"$1");
}
