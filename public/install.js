(() => {
  const button=document.getElementById("installApp");
  const standalone=matchMedia("(display-mode: standalone)");
  let offer;
  const update=()=>{button.hidden=standalone.matches || !!navigator.standalone;};
  update();
  standalone.addEventListener?.("change",update);
  window.addEventListener("beforeinstallprompt",event=>{
    event.preventDefault(); offer=event;
  });
  window.addEventListener("appinstalled",()=>{offer=null;button.hidden=true;});
  button.onclick=async()=>{
    if(offer) {
      const request=offer; offer=null;
      try {await request.prompt(); await request.userChoice;return;} catch {}
    }
    document.getElementById("installHelp").textContent=!window.isSecureContext
      ? "请先通过受信任的 HTTPS 地址访问面试页面。"
      : /iPhone|iPad|iPod/.test(navigator.userAgent)
        ? "用 Safari 打开面试页面，点「分享」→「添加到主屏幕」，如有「作为 Web App 打开」请开启它。面试时需联网。"
        : "使用手机系统浏览器或 Chrome 打开面试页面，在浏览器菜单选择「安装应用」或「添加到主屏幕」。如未出现，请确认站点证书有效。面试时需联网。";
    document.getElementById("installGuide").showModal();
  };
  if(window.isSecureContext && "serviceWorker" in navigator)
    navigator.serviceWorker.register("/candidate-sw.js",{scope:"/candidate"}).catch(()=>{});
})();
