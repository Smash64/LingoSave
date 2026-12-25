if(window!==parent && location.pathname==='/api/health'){
 const origin=chrome.runtime.getURL('').replace(/\/$/, '');
 window.addEventListener('message',async e=>{
  if(e.source!==parent||e.origin!==origin)return;
  const {id,path,body}=e.data||{};
  if(!/^\/api\/(jobs(\/[a-f0-9]{32}\/(pause|resume|cancel|retry))?|health)$/.test(path))return;
  try{
   const res=await fetch(path,{cache:'no-store',redirect:'error',...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
   const data=await res.json();
   if(!res.ok)throw Error(data.error||'请求失败 '+res.status);
   parent.postMessage({id,data},origin)
  }catch(err){parent.postMessage({id,error:err.message},origin)}
 });
 parent.postMessage({ready:true},origin)
}
