// 只处理候选人页面导航。面试内容、登录响应、录音和个人信息均不写入离线缓存。
self.addEventListener("fetch", event=>{
  const req=event.request;
  if(req.mode!=="navigate" || new URL(req.url).pathname!=="/candidate") return;
  event.respondWith(fetch(req,{cache:"no-store"}).catch(()=>new Response(
    '<!DOCTYPE html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>AI 面试</title><body style="font:16px system-ui;text-align:center;margin:22vh 22px;color:#253356"><h2>当前没有网络连接</h2><p>联网后重新进入面试，继续已提交的进度。</p><a href="/candidate">重新连接</a></body></html>',
    {headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store"}}
  )));
});
