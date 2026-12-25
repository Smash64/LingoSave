const $=id=>document.getElementById(id),frame=$('bridge'),say=m=>$('msg').textContent=m;
const languages={fr:'法语',en:'英语',zh:'中文',de:'德语',es:'西语',it:'意语',pt:'葡语'};
let tab,radio,p={},base,health,timer,refresh,busy=false,ids=[],pending=new Map(),key;
function sync(){
 const direct=$('mode').value==='direct';
 $('engine').hidden=direct;$('direct').hidden=!direct;
 for(const [id,k] of [['v','video'],['a','audio'],['subs','subtitles']])$(id).hidden=!p.parts.includes(k);
 $('alang').hidden=radio;
 $('go').disabled=busy||!tab||(!direct&&(!health||!p.parts.length||p.parts.includes('subtitles')&&!p.formats.length));
 $('go').textContent=busy?'正在提交…':direct?'保存原始文件':'开始下载';
}
function group(id,items){
 for(const [k,name] of Object.entries(items)){
 const l=document.createElement('label'),c=document.createElement('input');c.type='checkbox';c.checked=p[id].includes(k);
 c.onchange=()=>{p[id]=c.checked?[...p[id],k]:p[id].filter(v=>v!==k);save();sync()};l.append(c,name);$(id).append(l)
 }
}
function save(){chrome.storage.local.set({[key]:p})}
function api(path,body){
 return new Promise((resolve,reject)=>{
 const id=crypto.randomUUID();
 const timeout=setTimeout(()=>{pending.delete(id);reject(Error('请求超时，请核对任务后再试'))},10000);
 pending.set(id,x=>{clearTimeout(timeout);x.error?reject(Error(x.error)):resolve(x.data)});
 frame.contentWindow.postMessage({id,path,body},base)
 })
}
function offline(reason){
 health=null;$('state').textContent='本机未连接';$('folder').textContent=reason;
 if(!$('mode').hidden)$('mode').value='direct';
 sync()
}
window.onmessage=async e=>{
 if(e.source!==frame.contentWindow||e.origin!==base)return;
 const x=e.data;
 if(x?.id){pending.get(x.id)?.(x);pending.delete(x.id);return}
 if(!x?.ready)return;
 clearTimeout(timer);
 try{
 const h=await api('/api/health');
 if(!h.ready||!h.defaultDownloadPath||!('ytDlpVersion' in h))throw Error(h.error||'服务未就绪');
 health=h;$('state').textContent='引擎已连接';$('folder').textContent='保存至 '+h.defaultDownloadPath;$('config').hidden=true;sync();poll()
 }catch(err){offline(err.message)}
};
function connect(){
 const port=+$('port').value;if(!Number.isInteger(port)||port<1024||port>65535)return say('端口范围 1024–65535');
 clearTimeout(timer);clearTimeout(refresh);health=null;sync();say('');$('state').textContent='连接中';
 chrome.storage.local.set({port});base='http://127.0.0.1:'+port;
 timer=setTimeout(()=>offline('请启动本机 LingoSave，在设置中重新连接。'),3500);
 frame.src=base+'/api/health?popup='+Date.now()
}
$('settings').onclick=()=>$('config').hidden=!$('config').hidden;$('connect').onclick=connect;$('mode').onchange=sync;
function payload(){
 const parts=Object.fromEntries(['video','audio','subtitles'].map(k=>[k,p.parts.includes(k)]));
 return {urls:[tab.url],parts,path:health.defaultDownloadPath,quality:p.quality,container:p.container,audioOutputFormats:[p.audio],audioLanguages:!radio&&p.alang?[p.alang]:[],subtitleLanguages:p.langs,subtitleFormats:p.formats.length?p.formats:['srt'],autoSimplify:false,sourceSelections:{},selectedVideos:{}}
}
$('go').onclick=async()=>{
 busy=true;sync();say('');
 try{
 if((await chrome.tabs.get(tab.id)).url!==tab.url)throw Error('页面已变化，请重新打开扩展');
 if($('mode').value==='direct'){await chrome.downloads.download({url:$('links').value,conflictAction:'uniquify'});say('已提交至 Chrome 下载列表');return}
 if(!confirm('下载当前链接？若链接为系列或播放列表，可能下载全部分集。'))return;
 const {job}=await api('/api/jobs',payload());ids=[job.id,...ids].slice(0,5);await chrome.storage.local.set({ids});say('已加入队列，关闭弹窗后仍会继续。');poll()
 }catch(e){say(e.message)}finally{busy=false;sync()}
};
async function poll(){
 clearTimeout(refresh);if(!ids.length||!health)return;
 try{
 const {jobs}=await api('/api/jobs');$('jobs').replaceChildren();
 for(const id of ids){
 const j=jobs.find(j=>j.id===id);if(!j)continue;
 const row=document.createElement('article'),bar=document.createElement('progress'),desc=document.createElement('p');
 const states={running:'下载中',paused:'已暂停',queued:'排队中',completed:'已完成',partial:'部分完成',failed:'失败',cancelled:'已取消',waiting_network:'等待网络',pausing:'正在暂停'};
 row.append((states[j.status]||j.status)+' · '+(j.currentTitle||j.urls?.[0]?.split('?')[0]||'下载任务'));
 bar.max=100;if(j.progress!=null)bar.value=j.status==='completed'?100:Math.round(j.progress*100);
 desc.textContent=j.error||j.message||'';row.append(bar,desc);
 const actions={running:['pause','cancel'],paused:['resume','cancel'],queued:['cancel'],failed:['retry'],partial:['retry']}[j.status]||[];
 for(const a of actions){
 const b=document.createElement('button');b.textContent={pause:'暂停',resume:'继续',retry:'重试',cancel:'取消'}[a];
 b.onclick=async()=>{if(a==='cancel'&&!confirm('取消此任务？'))return;b.disabled=true;try{await api('/api/jobs/'+id+'/'+a,{});poll()}catch(e){say(e.message);b.disabled=false}};row.append(b)
 }
 $('jobs').append(row)
 }
 clearTimeout(refresh);refresh=setTimeout(poll,1800)
 }catch(e){offline(e.message)}
}
async function init(){
 const [t]=await chrome.tabs.query({active:true,currentWindow:true});
 if(!/^https?:\/\//i.test(t?.url||''))return say('请在节目或视频网页打开扩展');
 tab=t;const host=new URL(t.url).hostname;radio=/(^|\.)radiofrance(-podcast)?\.(fr|net)$/.test(host);
 $('title').textContent=t.title;$('domain').textContent=host;
 key=radio?'radio':'video';const saved=await chrome.storage.local.get([key,'port','ids']);ids=saved.ids||[];$('port').value=saved.port||8765;
 p=saved[key]||{parts:[radio?'audio':'video','subtitles'],langs:['fr'],formats:['srt'],quality:'1080p',container:'mp4',audio:radio?'mp3':'original',alang:'fr'};
 group('parts',radio?{audio:'节目音频',subtitles:'字幕'}:{video:'视频',audio:'独立音轨',subtitles:'字幕'});group('langs',languages);group('formats',{srt:'SRT',vtt:'VTT',txt:'TXT',docx:'Word'});
 for(const [k,v] of Object.entries(languages))$('alang').add(new Option(v,k));
 for(const k of ['quality','container','audio','alang']){$(k).value=p[k];$(k).onchange=()=>{p[k]=$(k).value;save()}}
 connect();
 try{
 const [{result}]=await chrome.scripting.executeScript({target:{tabId:t.id},func:()=>[...new Set([location.href,...Array.from(document.querySelectorAll('audio,video,source,track,a[href]'),e=>e.currentSrc||e.src||e.href)].filter(u=>/^https?:\/\/[^?#]+\.(mp4|mov|webm|m4a|mp3|wav|flac|ogg|vtt|srt)(?:[?#]|$)/i.test(u)))].slice(0,100)});
 for(const u of result){const a=new URL(u);$('links').add(new Option(a.pathname.split('/').pop()+' · '+a.hostname,u))}
 if(result.length){$('mode').hidden=false;if(!health&&$('state').textContent==='本机未连接')$('mode').value='direct';sync()}
 }catch{}
}
init().catch(e=>say(e.message));
