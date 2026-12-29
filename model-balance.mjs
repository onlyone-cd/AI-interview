// 只向官方地址查询。自建兼容网关的密钥不能发给其他服务。
export function createBalanceReader(request=fetch, now=Date.now) {
  let cache;
  return async function read({apiKey,baseUrl}) {
    if (!apiKey) return {state:"unconfigured"};
    if (!/^https:\/\/api\.deepseek\.com(?:\/v1)?\/?$/i.test(baseUrl)) return {state:"unsupported"};
    if (cache?.key===apiKey && now()<cache.until) return cache.task;
    const checkedAt=new Date(now()).toISOString();
    const task=(async()=>{
      try {
        const response=await request("https://api.deepseek.com/user/balance",{
          headers:{Authorization:"Bearer "+apiKey},redirect:"error",signal:AbortSignal.timeout(4500)
        });
        if (!response.ok) throw new Error();
        const {is_available,balance_infos}=await response.json();
        if(typeof is_available!=="boolean" || !Array.isArray(balance_infos)) throw new Error();
        const balances=balance_infos.map(({currency,total_balance})=>{
          if(!["CNY","USD"].includes(currency)||!/^[-]?\d+(?:\.\d+)?$/.test(String(total_balance))||
             !Number.isFinite(Number(total_balance))) throw new Error();
          return {currency,amount:Number(total_balance),threshold:currency==="CNY"?2:0.3};
        });
        if(is_available&&!balances.length) throw new Error();
        const low=balances.every(b=>b.amount<=b.threshold);
        return {state:!is_available?"empty":low?"low":"ok",balances,checkedAt};
      } catch {
        return {state:"unknown",checkedAt};
      }
    })();
    cache={key:apiKey,until:now()+10000,task};
    return task;
  };
}
