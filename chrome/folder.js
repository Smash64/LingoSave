const $ = id => document.getElementById(id);
const rpc = new LingoBridge($('bridge'));
let request, running = false, health;
const message = text => $('message').textContent = text;
async function choose() {
  if (running) return;
  running = true; $('again').hidden = true; $('done').disabled = true;
  try {
    if (!request) throw Error('目录选择请求已失效，请重新打开 LingoSave 插件。');
    health ||= await rpc.connect(request.port);
    message('请在系统文件夹选择窗口中选择目录。');
    const result = await rpc.call('/api/select-folder', {
      currentPath: LingoLogic.pathValid(request.path) ? request.path : health.defaultDownloadPath || null
    }, 600000);
    if (result.cancelled) { message('已取消，原保存位置保持不变。'); return; }
    if (!LingoLogic.pathValid(result.path)) throw Error('本机返回的目录无效');
    await chrome.storage.local.set({ lastFolder: result.path });
    request.path = result.path;
    $('chosen').textContent = result.path;
    message('保存位置已更新。重新打开插件时会自动使用此目录。');
    $('done').textContent = '完成';
  } catch (error) { message(error.message); health = null; }
  finally { running = false; $('again').hidden = false; $('done').disabled = false; }
}
$('again').onclick = choose; $('done').onclick = () => window.close();
(async () => {
  const key = new URL(location.href).searchParams.get('request');
  const stored = await chrome.storage.local.get('folderPicker');
  if (stored.folderPicker?.key === key) {
    request = stored.folderPicker;
    await chrome.storage.local.remove('folderPicker');
  }
  await choose();
})().catch(error => message(error.message));
