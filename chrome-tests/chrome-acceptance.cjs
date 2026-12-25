const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto').webcrypto;
const dir = process.argv[2] || path.join(__dirname, '..', 'chrome');
const file = name => fs.readFileSync(path.join(dir,name),'utf8');
const logic = require(path.resolve(dir,'logic.js'));
const url='https://www.radiofrance.fr/franceculture/podcasts/serie-lecture';
const origin='chrome-extension://testextension';
const base='http://127.0.0.1:8765';
const defaultPath='/Users/Test/Downloads/LingoSave';
const id='a'.repeat(32);
const tick=()=>new Promise(r=>setImmediate(r));
async function flush(n=12){for(let i=0;i<n;i++)await tick()}
function makeStorage(initial={}){
  const values=structuredClone(initial), listeners=[];
  return {values,listeners,local:{
    async get(keys){return Object.fromEntries((Array.isArray(keys)?keys:[keys]).map(k=>[k,structuredClone(values[k])]));},
    async set(entries){const changes={};for(const [k,v] of Object.entries(entries)){changes[k]={oldValue:values[k],newValue:structuredClone(v)};values[k]=structuredClone(v)}for(const l of [...listeners])l(changes,'local')},
    async remove(key){delete values[key]}
  }};
}
class Element {
  constructor(tag='div',id=''){
    this.tagName=tag.toUpperCase();this.id=id;this.children=[];this.value='';this.textContent='';this.hidden=false;this.disabled=false;this.dataset={};this.attributes={};this.style={};
    this.classList={toggle(){}};
  }
  append(...children){this.children.push(...children)}
  replaceChildren(...children){this.children=[...children]}
  add(opt){this.children.push(opt);if(!this.value)this.value=opt.value}
  setAttribute(k,v){this.attributes[k]=v}
  querySelectorAll(selector){
    const hits=[];for(const child of this.children){if(!(child instanceof Element))continue;if(selector==='select[data-job-id]'&&child.tagName==='SELECT'&&child.dataset.jobId)hits.push(child);hits.push(...child.querySelectorAll(selector))}return hits;
  }
}
class Option {constructor(text,value){this.textContent=text;this.value=value}}
const allElements=(el,tag)=>[...el.children.filter(c=>c instanceof Element&&c.tagName===tag),...el.children.filter(c=>c instanceof Element).flatMap(c=>allElements(c,tag))];
const button=(node,name)=>allElements(node,'BUTTON').find(b=>b.textContent===name);
function makeServer(){
 let selection={cancelled:false,path:'/Volumes/Media/新'};
 const requests=[], jobs=[];
 const server={requests,jobs,ready:true,selection:()=>selection,setSelection(x){selection=x},submitCount:0};
 server.fetch=async (route,opts)=>{
   const body=opts?.body?JSON.parse(opts.body):undefined;
   requests.push({route,body});
   if(route==='/api/health')return response({ready:server.ready,error:server.ready?null:'离线',ytDlpVersion:'2026.1',defaultDownloadPath:defaultPath});
   if(route==='/api/jobs'&&!body)return response({jobs:structuredClone(jobs)});
   if(route==='/api/jobs'&&body){
     server.submitCount++;
     const j={id,urls:body.urls,status:'queued',path:body.path,progress:0,completed:0,failed:0,skipped:0,items:[]};
     jobs.unshift(j);return response({job:structuredClone(j),defaultDownloadPath:body.path})
   }
   if(route==='/api/select-folder')return response(selection);
   if(route==='/api/reveal-file')return response({opened:true,message:'已在文件夹中选中文件。'});
   const m=route.match(/\/api\/jobs\/([a-f0-9]{32})\/(pause|resume|cancel|retry)$/);
   if(m){const j=jobs.find(x=>x.id===m[1]);j.status={pause:'paused',resume:'running',cancel:'cancelled',retry:'queued'}[m[2]];return response({job:structuredClone(j)})}
   return response({error:'not allowed'},false);
 };
 return server;
 function response(data,ok=true){return {ok,status:ok?200:400,json:async()=>structuredClone(data)}}
}
function makePage({server,storage,kind='popup',requestKey,tabUrl=url,directUrls=[],confirmValue=true}){
  const nodes={}, events={}, childListeners={}, downloads=[], windows=[], confirms=[], timers=new Map();
  let nextTimer=1, closed=false, frameUrl, frameContext, lastOrigin;
  const html=file(kind+'.html');
  for(const match of html.matchAll(/<([a-z0-9]+)\b([^>]*?)\bid="([^"]+)"([^>]*?)>/gi)){
    const el=nodes[match[3]]=new Element(match[1],match[3]);
    const attrs=match[2]+match[4];el.hidden=/\bhidden\b/.test(attrs);el.disabled=/\bdisabled\b/.test(attrs);
    const v=attrs.match(/\bvalue="([^"]*)"/);if(v)el.value=v[1];
  }
  if(kind==='popup'){nodes.mode.value='engine';nodes.alang.value='';}
  const document={getElementById:key=>nodes[key]||(nodes[key]=new Element('div',key)),createElement:tag=>new Element(tag)};
  const chrome={
    runtime:{getURL:relative=>origin+'/'+relative},
    storage:{local:storage.local,onChanged:{addListener:fn=>storage.listeners.push(fn)}},
    tabs:{query:async()=>[{id:1,url:tabUrl,title:'Lecture de Tonio Kröger'}],get:async()=>({url:tabUrl})},
    windows:{create:async opts=>{windows.push(opts);return {id:19}}},
    downloads:{download:async opts=>{downloads.push(opts);return 123},showDefaultFolder:()=>downloads.push('opened')},
    scripting:{executeScript:async()=>[{result:directUrls}]},
  };
  const window={addEventListener:(type,fn)=>(events[type]||=[]).push(fn),close:()=>{closed=true}};
  const parent={postMessage:(data,target)=>{if(target!==origin)return;(events.message||[]).forEach(fn=>fn({source:child,origin:lastOrigin,data}));}};
  const child={postMessage:(data,target)=>{if(target!==lastOrigin)return;(childListeners.message||[]).forEach(fn=>fn({source:parent,origin,data}));}};
  Object.defineProperty(nodes.bridge,'src',{get:()=>frameUrl,set:v=>{
    frameUrl=v;lastOrigin=new URL(v).origin;childListeners.message=[];
    setImmediate(()=>{
      frameContext={window:{addEventListener:(type,fn)=>(childListeners[type]||=[]).push(fn)},parent,chrome,
        location:{href:v,pathname:new URL(v).pathname},URL,fetch:server.fetch};
      vm.runInNewContext(file('bridge.js'),frameContext);
    });
  }});
  nodes.bridge.contentWindow=child;
  const ctx=vm.createContext({window,document,chrome,URL,Option,crypto,console,structuredClone,queueMicrotask,
    location:{href:origin+'/'+kind+'.html'+(requestKey?'?request='+requestKey:'')},
    confirm:msg=>{confirms.push(msg);return confirmValue;},
    setTimeout:(fn,delay)=>{const id=nextTimer++;timers.set(id,{fn,delay});return id;},clearTimeout:id=>timers.delete(id)});
  for(const source of ['logic.js','rpc.js',kind+'.js'])vm.runInContext(file(source),ctx,{filename:source});
  return {nodes,ctx,downloads,windows,confirms,timers,closed:()=>closed,
    attacker(data,attackerOrigin=origin,source=parent){(childListeners.message||[]).forEach(fn=>fn({source,origin:attackerOrigin,data}))},
    session:()=>new URL(frameUrl).searchParams.get('session')};
}
(async()=>{
  let passed=0;
  function check(name,fn){fn();passed++;console.log('PASS',name)}
  check('absolute POSIX/Windows folder paths',()=>{assert(logic.pathValid('/Volumes/Media/新'));assert(logic.pathValid('D:\\视频\\'));assert(!logic.pathValid('../relative'));assert.equal(logic.dirname('D:\\视频\\a.mp3'),'D:\\视频');});
  check('terminal progress omitted and fraction clamped',()=>{assert.equal(logic.progress({status:'completed',progress:1}),null);assert.equal(logic.progress({status:'failed',progress:.5}),null);assert.equal(logic.progress({status:'running',progress:.55}),55);assert.equal(logic.progress({status:'running',progress:2}),100)});
  check('deduplicated completed asset folders',()=>{const j={items:[{status:'failed',path:'/bad.mp3',assets:[{status:'completed',path:'/good/a.mp3'},{status:'completed',path:'/good/b.srt'},{status:'failed',path:'/bad/b.srt'},{status:'completed',path:'/other/a.mp3'}]}]};assert.deepEqual(logic.folders(j).map(x=>x.dir),['/good','/other'])});
  check('radio profile sanitized',()=>{assert.deepEqual(logic.preferences({parts:['video','audio','audio','alien'],langs:['fr','fr','fake']},true).parts,['audio']);assert.deepEqual(logic.preferences({langs:[]},true).langs,[])});
  const server=makeServer(),storage=makeStorage(),page=makePage({server,storage});
  await flush();const n=page.nodes;
  check('fresh installation uses the engine Downloads default',()=>{assert.equal(n.folder.value,defaultPath);assert.equal(n.state.textContent,'引擎已连接');assert(!n.go.disabled)});
  check('no general webpage scanning UI',()=>{assert(!file('popup.html').includes('网页资料'));assert.equal(n.mode.hidden,true)});
  n.folder.value='relative';n.folder.oninput();
  check('relative path blocks submission',()=>assert(n.go.disabled));
  n.folder.value='/Volumes/Media/New';n.folder.oninput();
  await n.go.onclick();await flush();
  const post=server.requests.find(x=>x.route==='/api/jobs'&&x.body);
  check('submit custom directory with original radio defaults',()=>{assert.equal(post.body.path,'/Volumes/Media/New');assert.deepEqual(post.body.parts,{video:false,audio:true,subtitles:true});assert.deepEqual(post.body.subtitleLanguages,['fr']);assert.deepEqual(post.body.audioOutputFormats,['mp3']);assert.equal(storage.values.lastFolder,'/Volumes/Media/New');assert.equal(server.submitCount,1)});
  const current=server.jobs[0];current.status='running';current.progress=.55;
  await n['refresh-jobs'].onclick();await flush();
  check('progress rendered for running task',()=>assert.equal(allElements(n.jobs,'PROGRESS')[0].value,55));
  await button(n.jobs,'暂停').onclick();await flush();
  check('pause calls local job endpoint',()=>assert(server.requests.some(x=>x.route.endsWith('/pause'))));
  await button(n.jobs,'继续').onclick();await flush();
  check('resume calls local job endpoint',()=>assert(server.requests.some(x=>x.route.endsWith('/resume'))));
  current.status='completed';current.progress=null;current.completed=5;current.items=[{status:'completed',assets:[{status:'completed',path:'/Volumes/Media/New/series/a.mp3'},{status:'completed',path:'/Volumes/Media/New/series/a.srt'}]}];
  await n['refresh-jobs'].onclick();await flush();
  check('completed job shows results without any progress elements',()=>{assert.equal(allElements(n.jobs,'PROGRESS').length,0);assert(button(n.jobs,'打开文件夹'));assert.equal([...page.timers.values()].filter(t=>t.delay===1800).length,0)});
  await button(n.jobs,'打开文件夹').onclick();await flush();
  check('reveal uses an actual completed file, including nested playlist directory',()=>{const call=server.requests.findLast(x=>x.route==='/api/reveal-file');assert.deepEqual(call.body,{jobId:id,path:'/Volumes/Media/New/series/a.mp3'})});
  check('recent folder shortcut available after completion',()=>assert.equal(n['open-recent'].hidden,false));
  const second=makePage({server,storage});await flush();
  check('reopening remembers folder and restores compact job result',()=>{assert.equal(second.nodes.folder.value,'/Volumes/Media/New');assert.equal(allElements(second.nodes.jobs,'PROGRESS').length,0);assert(button(second.nodes.jobs,'打开文件夹'))});
  await second.nodes['pick-folder'].onclick();await flush();
  check('native folder picker opens a persistent extension window',()=>{assert(second.windows[0].url.startsWith(origin+'/folder.html?request='));assert.equal(storage.values.folderPicker.path,'/Volumes/Media/New')});
  const folder=makePage({server,storage,kind:'folder',requestKey:storage.values.folderPicker.key});await flush();
  check('native folder pick persists and updates the popup path',()=>{assert.equal(storage.values.lastFolder,'/Volumes/Media/新');assert.equal(second.nodes.folder.value,'/Volumes/Media/新');assert.equal(folder.nodes.chosen.textContent,'/Volumes/Media/新')});
  server.setSelection({cancelled:true,path:null});await folder.nodes.again.onclick();await flush();
  check('picker cancellation leaves previous directory unchanged',()=>assert.equal(storage.values.lastFolder,'/Volumes/Media/新'));
  await button(second.nodes.jobs,'收起').onclick();await flush();
  check('dismiss completed record hides UI only and does not delete jobs/files',()=>{assert.equal(second.nodes.jobs.children.length,0);assert.equal(server.jobs.length,1);assert(storage.values.hiddenIds.includes(id))});
  const reopen=makePage({server,storage});await flush();
  check('dismissed records do not reappear after reopening',()=>assert.equal(reopen.nodes.jobs.children.length,0));
  await reopen.nodes['default-folder'].onclick();await flush();
  check('restore engine default directory',()=>{assert.equal(reopen.nodes.folder.value,defaultPath);assert.equal(storage.values.lastFolder,defaultPath)});
  reopen.nodes.folder.value='/Volumes/Media/New';reopen.nodes.folder.oninput();
  check('folder shortcut survives dismissing the completed task card',()=>assert.equal(reopen.nodes['open-recent'].hidden,false));
  const duplicateServer=makeServer(),dupStorage=makeStorage({lastFolder:defaultPath});
  const episode='https://www.radiofrance.fr/franceculture/podcasts/episode';
  duplicateServer.jobs.push({id:'b'.repeat(32),status:'running',urls:[episode],path:defaultPath,progress:.1,items:[]});
  const duplicate=makePage({server:duplicateServer,storage:dupStorage,tabUrl:episode,confirmValue:false});
  await flush();await duplicate.nodes.go.onclick();await flush();
  check('active duplicate in same folder prompts and can be cancelled',()=>{assert(duplicate.confirms.some(s=>s.includes('未结束任务')));assert.equal(duplicateServer.submitCount,0)});
  const fastServer=makeServer(),fast=makePage({server:fastServer,storage:makeStorage(),tabUrl:episode});
  await flush();
  await Promise.all([fast.nodes.go.onclick(),fast.nodes.go.onclick()]);await flush();
  check('rapid double click submits exactly one job',()=>assert.equal(fastServer.submitCount,1));
  const noLang=makePage({server:makeServer(),storage:makeStorage({radio:{langs:[]}}),tabUrl:episode});await flush();
  check('empty language selection retains automatic source-language fallback',()=>{assert(!noLang.nodes.go.disabled);assert.equal(noLang.nodes['langs-hint'].textContent,'未选语言时自动匹配')});
  const noFormat=makePage({server:makeServer(),storage:makeStorage({radio:{formats:[]}}),tabUrl:episode});await flush();
  check('subtitle selection requires at least one output format',()=>assert(noFormat.nodes.go.disabled));
  const empty=makeStorage();
  const recover=makePage({server,storage:empty});await flush();
  check('recover job after popup closed before response or IDs are lost',()=>assert(button(recover.nodes.jobs,'打开文件夹')));
  const before=server.requests.length;
  page.attacker({session:page.session(),id:'x',path:'/api/reveal-file',body:{jobId:id,path:'/Volumes/Media/New/series/a.mp3'}},'https://evil.invalid');
  page.attacker({session:'incorrect',id:'y',path:'/api/jobs',body:{}});
  page.attacker({session:page.session(),id:'z',path:'/api/cookies',body:{}});
  await flush();
  check('bridge rejects foreign origins, stale sessions and unapproved endpoints',()=>assert.equal(server.requests.length,before));
  const offServer=makeServer();offServer.ready=false;const off=makePage({server:offServer,storage:makeStorage({lastFolder:'/previous'}),directUrls:['https://example.invalid/fixture.mp3']});await flush();
  check('offline keeps engine controls disabled and does not silently change mode',()=>{assert(off.nodes.go.disabled);assert.equal(off.nodes.mode.value,'engine');assert.equal(off.nodes.folder.value,'/previous')});
  off.nodes.mode.value='direct';off.nodes.mode.onchange();await off.nodes.go.onclick();await flush();
  check('direct download prompts Chrome for save location',()=>{assert.equal(off.downloads[0].saveAs,true);assert.equal(off.downloads[0].url,'https://example.invalid/fixture.mp3')});
  check('no network was used by test fixtures',()=>assert(server.requests.every(x=>x.route.startsWith('/api/'))));
  console.log(passed+' acceptance scenarios passed');
})().catch(e=>{console.error(e);process.exitCode=1});
