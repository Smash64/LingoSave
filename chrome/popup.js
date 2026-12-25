const $ = id => document.getElementById(id);
const logic = LingoLogic;
const rpc = new LingoBridge($('bridge'));
const languages = {fr:'法语',en:'英语',zh:'中文',de:'德语',es:'西语',it:'意语',pt:'葡语'};
let tab, radio = false, prefsKey, prefs = logic.preferences({}, false), port = 8765, health = null;
let busy = false, connecting = false, pickerBusy = false, initialized = false, epoch = 0;
let jobIds = [], jobTitles = {}, hiddenIds = [], jobs = [], allJobs = [], refresh = null, polling = false, pollAgain = false;
let defaultPath = '', lastFolder = '', userEditedPath = false;
let actionLocks = new Set();

function say(text, error = false) {
  $('msg').textContent = text || ''; $('msg').hidden = !text;
  $('msg').classList.toggle('error', error);
}
function setConnection(label) { $('state').textContent = label; }
function directMode() { return !$('mode').hidden && $('mode').value === 'direct'; }
function selectedFolder() { return $('folder').value.trim(); }
function selectedRecentTarget() {
  const match = logic.pathKey(selectedFolder());
  if (!match) return null;
  for (const j of allJobs) {
    for (const file of logic.folders(j)) {
      if (logic.pathKey(file.dir) === match || logic.pathKey(j.path) === match) return { jobId:j.id, path:file.path };
    }
  }
  return null;
}
function sync() {
  const direct = directMode();
  $('engine').hidden = direct; $('direct').hidden = !direct;
  for (const [id,k] of [['v','video'],['a','audio'],['subs','subtitles']]) $(id).hidden = !prefs.parts.includes(k);
  $('alang').hidden = radio;
  const valid = logic.pathValid(selectedFolder());
  $('folder').disabled = busy || pickerBusy;
  $('default-folder').disabled = !health || busy || pickerBusy;
  $('pick-folder').disabled = !health || busy || pickerBusy;
  $('open-recent').hidden = !selectedRecentTarget();
  $('open-recent').disabled = !health || actionLocks.has('reveal:recent');
  const ready = direct ? Boolean($('links').value) : Boolean(health && prefs.parts.length && valid && (!prefs.parts.includes('subtitles') || prefs.formats.length));
  $('go').disabled = !initialized || busy || pickerBusy || !ready;
  $('langs-hint').textContent = prefs.langs.length ? '每种一条' : '未选语言时自动匹配';
  $('go').textContent = busy ? '正在提交…' : direct ? '保存原始文件' : '开始下载';
  $('refresh-jobs').disabled = !health || polling;
  $('connect').disabled = connecting || busy || pickerBusy;
  $('folder-hint').textContent = selectedFolder() && !valid ? '请输入完整的绝对路径' : '记住上次使用的目录';
}
function group(id, items) {
  const target = $(id); target.replaceChildren();
  for (const [k,name] of Object.entries(items)) {
    const l = document.createElement('label'), c = document.createElement('input');
    c.type='checkbox'; c.checked=prefs[id].includes(k); c.value=k;
    c.onchange=()=>{prefs[id]=c.checked?[...prefs[id],k]:prefs[id].filter(v=>v!==k); persistPrefs(); sync();};
    l.append(c,name); target.append(l);
  }
}
function persistPrefs() { chrome.storage.local.set({[prefsKey]:prefs}).catch(e=>say('保存偏好失败：'+e.message,true)); }
async function rememberFolder(path) {
  if (!logic.pathValid(path)) return;
  lastFolder = path;
  $('folder').value = path; $('folder').title = path; userEditedPath = false;
  await chrome.storage.local.set({lastFolder:path});
  sync();
}
function offline(reason) {
  health = null; clearTimeout(refresh);
  setConnection('本机未连接');
  $('connection-help').textContent = reason;
  $('config').hidden = false;
  // Keep the user's selected download mode; direct mode can be selected explicitly.
  renderJobs(); sync();
}
async function connect() {
  if (connecting || busy || pickerBusy) return;
  const nextPort = Number($('port').value);
  if (!Number.isInteger(nextPort) || nextPort<1024 || nextPort>65535) return say('端口范围为 1024–65535', true);
  connecting=true; epoch++; const callEpoch=epoch; port=nextPort;
  clearTimeout(refresh); health=null; setConnection('连接中'); sync(); say('');
  try {
    await chrome.storage.local.set({port});
    const result = await rpc.connect(port);
    if(callEpoch!==epoch)return;
    if(!logic.pathValid(result.defaultDownloadPath))throw Error('本机服务返回的默认目录无效');
    health = result; defaultPath = result.defaultDownloadPath;
    // The local selection, or the engine's last location (Downloads/LingoSave on first use).
    if (!userEditedPath) $('folder').value = logic.pathValid(lastFolder) ? lastFolder : defaultPath;
    $('folder').title = selectedFolder();
    setConnection('引擎已连接'); $('config').hidden=true;
    poll();
  } catch(e) { if(callEpoch===epoch)offline(e.message); }
  finally { if(callEpoch===epoch){connecting=false;sync();} }
}
$('settings').onclick=()=>$('config').hidden=!$('config').hidden;
$('connect').onclick=connect; $('mode').onchange=sync;
$('folder').oninput=()=>{userEditedPath=true;$('folder').title=selectedFolder();sync();};
$('default-folder').onclick=async()=>{
  if (!health || !defaultPath) return;
  try { await rememberFolder(defaultPath); say('已恢复本机客户端的默认保存位置。'); }
  catch(e) { say(e.message,true); }
};
$('pick-folder').onclick=async()=>{
  if(!health || busy || pickerBusy)return;
  pickerBusy=true;sync();say('');
  try {
    const key=crypto.randomUUID();
    await chrome.storage.local.set({folderPicker:{key,port,path:selectedFolder()}});
    await chrome.windows.create({url:chrome.runtime.getURL('folder.html')+'?request='+key,type:'popup',width:420,height:254,focused:true});
  } catch(e) { say('无法打开目录选择窗口：'+e.message,true); }
  finally {pickerBusy=false;sync();}
};
chrome.storage.onChanged.addListener((changes, area)=>{
  if(area==='local' && changes.lastFolder && logic.pathValid(changes.lastFolder.newValue)){
    lastFolder=changes.lastFolder.newValue;
    $('folder').value=lastFolder;$('folder').title=lastFolder;userEditedPath=false;sync();
  }
});
$('chrome-folder').onclick=()=>chrome.downloads.showDefaultFolder();
async function reveal(jobId,path,lock) {
  if(!health || actionLocks.has(lock))return;
  actionLocks.add(lock); renderJobs(); sync();
  try {
    const result=await rpc.call('/api/reveal-file',{jobId,path},20000);
    say(result.message || '已打开文件所在文件夹。');
  }catch(e){say(e.message,true);}
  finally{actionLocks.delete(lock);renderJobs();sync();}
}
$('open-recent').onclick=()=>{
  const target=selectedRecentTarget();
  if(target)reveal(target.jobId,target.path,'reveal:recent');
};
function payload() {
  const parts=Object.fromEntries(['video','audio','subtitles'].map(k=>[k,prefs.parts.includes(k)]));
  return {urls:[tab.url],parts,path:selectedFolder(),quality:prefs.quality,container:prefs.container,
    audioOutputFormats:[prefs.audio],audioLanguages:!radio&&prefs.alang?[prefs.alang]:[],
    subtitleLanguages:prefs.langs,subtitleFormats:prefs.formats.length?prefs.formats:['srt'],
    autoSimplify:false,sourceSelections:{},selectedVideos:{}};
}
function maybePlaylist(url) {
  const u = new URL(url);
  return u.searchParams.has('list') || /\/(?:playlist|medialist|list)(?:\/|$)/i.test(u.pathname) ||
    /\/podcasts\/series-[^/]+\/?$/.test(u.pathname) || /\/RC-\d+/i.test(u.pathname);
}
$('go').onclick=async()=>{
  if(busy || $('go').disabled)return;
  busy=true;sync();say('');
  try{
    if((await chrome.tabs.get(tab.id)).url!==tab.url)throw Error('网页已切换，请重新打开扩展。');
    if(directMode()){
      const url=$('links').value;
      if(!/^https?:\/\//i.test(url))throw Error('未选择有效影音文件');
      await chrome.downloads.download({url,saveAs:true,conflictAction:'uniquify'});
      say('已提交至 Chrome 下载列表。');return;
    }
    const body=payload();
    if(!logic.pathValid(body.path))throw Error('请选择本机磁盘上的绝对保存目录');
    if(maybePlaylist(tab.url) && !confirm('当前链接可能包含多集内容。是否下载整个系列或播放列表？'))return;
    const {jobs:all}=await rpc.call('/api/jobs');
    if((all||[]).some(j=>logic.active.has(j.status)&&j.urls?.includes(tab.url)&&logic.pathKey(j.path)===logic.pathKey(body.path)) &&
      !confirm('该网页在此目录已有未结束任务。是否继续添加新任务？'))return;
    const result=await rpc.call('/api/jobs',body,25000);
    const job=result?.job;
    if(!logic.validId(job?.id))throw Error('服务未返回有效任务 ID，请核对任务列表。');
    // Keep active IDs; hide only on explicit removal. Re-opening also discovers jobs for this page.
    jobIds=[job.id,...jobIds.filter(x=>x!==job.id)].slice(0,100);
    jobTitles[job.id]=String(tab.title||tab.url).slice(0,500);
    jobTitles=Object.fromEntries(jobIds.filter(id=>typeof jobTitles[id]==='string').map(id=>[id,jobTitles[id]]));
    try {
      await chrome.storage.local.set({jobIds,jobTitles});
      await rememberFolder(logic.pathValid(job.path)?job.path:body.path);
    } catch (e) { say('任务已入队，但保存本地偏好失败。',true);poll();return; }
    say(result.settingsWarning || '已加入队列。关闭弹窗后下载仍会继续。');
    poll();
  }catch(e){say(e.message,true);if(health)poll();}
  finally{busy=false;sync();}
};
function button(text, fn, disabled=false, cls='') {
  const b=document.createElement('button');b.type='button';b.textContent=text;b.onclick=fn;b.disabled=disabled;
  if(cls)b.className=cls;return b;
}
function counts(job) {
  return ['completed','failed','skipped'].map((k,i)=>['完成','失败','跳过'][i]+' '+Math.max(0,Number(job[k])||0)+' 项').join(' · ');
}
async function jobAction(id, action) {
  const lock='job:'+id;
  if(!health||actionLocks.has(lock))return;
  if(action==='cancel'&&!confirm('取消此任务？已下载的文件会保留。'))return;
  actionLocks.add(lock);renderJobs();
  try{const response=await rpc.call('/api/jobs/'+id+'/'+action,{},25000);
    // Display the acknowledged status immediately rather than waiting on the next poll.
    if(response.job){jobs=jobs.map(j=>j.id===id?response.job:j);renderJobs();}
    poll();
  }catch(e){say(e.message,true);}
  finally{actionLocks.delete(lock);renderJobs();sync();}
}
async function dismiss(id) {
  hiddenIds=[id,...hiddenIds.filter(x=>x!==id)].slice(0,200);
  jobIds=jobIds.filter(x=>x!==id);delete jobTitles[id];
  jobs=jobs.filter(j=>j.id!==id);renderJobs();sync();
  try{await chrome.storage.local.set({hiddenIds,jobIds,jobTitles});}
  catch(e){say('无法保存隐藏记录：'+e.message,true);}
}
function renderJobs() {
  const selectedFolderById=new Map(Array.from($('jobs').querySelectorAll('select[data-job-id]')).map(el=>[el.dataset.jobId,el.value]));
  $('jobs').replaceChildren(); $('jobs-section').hidden=!jobs.length;
  for (const job of jobs) {
    const state=job.status, row=document.createElement('article');
    const head=document.createElement('div');head.className='job-head';
    const status=document.createElement('strong');status.textContent=logic.states[state]||state;
    if(['failed','partial','cancelled'].includes(state))status.className='failed';
    const title=document.createElement('span');
    title.textContent=job.currentTitle||jobTitles[job.id]||(job.urls?.includes(tab?.url)&&tab?.title)||job.urls?.[0]||'下载任务';
    title.title=title.textContent;head.append(status,title);row.append(head);
    if(logic.active.has(state)){
      const value=logic.progress(job);
      // A determinate bar is shown only while there is active transfer progress.
      if(value!==null && ['running','pausing','paused'].includes(state)){
        const bar=document.createElement('progress');bar.max=100;bar.value=value;bar.setAttribute('aria-label','下载进度 '+value+'%');row.append(bar);
      }
    }
    const detail=document.createElement('p');detail.className='job-detail';
    const result=counts(job);
    detail.textContent=logic.terminal.has(state) ? result + (job.error?' · '+job.error:'') :
      (job.error||job.message||result);
    row.append(detail);
    const actions=document.createElement('div');actions.className='job-actions';
    const choices={queued:['pause','cancel'],running:['pause','cancel'],waiting_network:['pause','cancel'],pausing:['cancel'],paused:['resume','cancel'],failed:['retry'],partial:['retry'],cancelled:['retry']}[state]||[];
    for(const action of choices){
      const disabled=!health||actionLocks.has('job:'+job.id);
      actions.append(button({pause:'暂停',resume:'继续',retry:'重试',cancel:'取消'}[action],()=>jobAction(job.id,action),disabled));
    }
    const folders=logic.folders(job);
    if(folders.length){
      let select=null;
      if(folders.length>1){
        select=document.createElement('select');select.dataset.jobId=job.id;select.setAttribute('aria-label','选择要打开的保存目录');
        for(const target of folders){let label=target.dir.split(/[\\/]/).filter(Boolean).pop()||target.dir;const opt=new Option(label,target.path);opt.title=target.dir;select.add(opt);}
        const old=selectedFolderById.get(job.id);if(folders.some(f=>f.path===old))select.value=old;
        actions.append(select);
      }
      const lock='reveal:'+job.id;
      const b=button('打开文件夹',()=>reveal(job.id,select?select.value:folders[0].path,lock),!health||actionLocks.has(lock));
      b.title=folders[0].dir;actions.append(b);
    }
    if(logic.terminal.has(state))actions.append(button('收起',()=>dismiss(job.id),false,'dismiss'));
    if(actions.children.length)row.append(actions);
    $('jobs').append(row);
  }
}
async function poll() {
  clearTimeout(refresh);
  if(!health)return;
  if(polling){pollAgain=true;return;}
  polling=true;pollAgain=false;const currentEpoch=epoch;sync();
  try{
    const response=await rpc.call('/api/jobs');
    if(epoch!==currentEpoch||!health)return;
    allJobs=(Array.isArray(response.jobs)?response.jobs:[]).filter(j=>logic.validId(j?.id));
    jobs=logic.recentJobs(allJobs,jobIds,tab?.url,hiddenIds);
    renderJobs();
  }catch(e){if(epoch===currentEpoch)offline(e.message);}
  finally{
    polling=false;sync();
    if(health){
      if(pollAgain||epoch!==currentEpoch){pollAgain=false;queueMicrotask(poll);}
      else if(jobs.some(j=>['queued','running','waiting_network','pausing'].includes(j.status)))refresh=setTimeout(poll,1800);
    }
  }
}
$('refresh-jobs').onclick=poll;
async function init() {
  const [current]=await chrome.tabs.query({active:true,currentWindow:true});
  if(!/^https?:\/\//i.test(current?.url||'')){setConnection('不支持此页');return say('请在节目或视频网页打开扩展。',true);}
  tab=current;const host=new URL(tab.url).hostname;radio=/(^|\.)radiofrance(-podcast)?\.(fr|net)$/.test(host);
  $('title').textContent=tab.title||tab.url;$('title').title=$('title').textContent;$('domain').textContent=host;
  prefsKey=radio?'radio':'video';
  const saved=await chrome.storage.local.get([prefsKey,'port','ids','jobIds','jobTitles','hiddenIds','lastFolder']);
  jobIds=[...new Set([...(Array.isArray(saved.jobIds)?saved.jobIds:[]),...(Array.isArray(saved.ids)?saved.ids:[])])].filter(logic.validId).slice(0,100);
  jobTitles=saved.jobTitles&&typeof saved.jobTitles==='object'?saved.jobTitles:{};
  hiddenIds=(Array.isArray(saved.hiddenIds)?saved.hiddenIds:[]).filter(logic.validId);
  lastFolder=logic.pathValid(saved.lastFolder)?saved.lastFolder:'';
  $('folder').value=lastFolder;$('folder').title=lastFolder;
  $('port').value=Number.isInteger(saved.port)&&saved.port>=1024&&saved.port<=65535?saved.port:8765;
  prefs=logic.preferences(saved[prefsKey],radio);
  group('parts',radio?{audio:'节目音频',subtitles:'字幕'}:{video:'视频',audio:'独立音轨',subtitles:'字幕'});
  group('langs',languages);group('formats',{srt:'SRT',vtt:'VTT',txt:'TXT',docx:'Word'});
  for(const [k,v] of Object.entries(languages))$('alang').add(new Option(v,k));
  for(const k of ['quality','container','audio','alang']){$(k).value=prefs[k];$(k).onchange=()=>{prefs[k]=$(k).value;persistPrefs();sync();};}
  initialized=true;sync();connect();
  try{
    const [{result}]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:()=>[...new Set([location.href,...Array.from(document.querySelectorAll('audio,video,source,track,a[href]'),e=>e.currentSrc||e.src||e.href)].filter(u=>typeof u==='string'&&/^https?:\/\/[^?#]+\.(mp4|mov|webm|m4a|mp3|wav|flac|ogg|vtt|srt)(?:[?#]|$)/i.test(u)))].slice(0,100)});
    for(const url of result||[]){const u=new URL(url);$('links').add(new Option(u.pathname.split('/').pop()+' · '+u.hostname,url));}
    if(result?.length){$('mode').hidden=false;sync();}
  }catch{}
}
init().catch(e=>{setConnection('初始化失败');say(e.message,true);});
