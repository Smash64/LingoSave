const LingoLogic = (() => {
  const languageKeys = ['fr','en','zh','de','es','it','pt'];
  const terminal = new Set(['completed','partial','failed','cancelled','skipped']);
  const active = new Set(['queued','running','waiting_network','pausing','paused']);
  const states = {running:'下载中',paused:'已暂停',queued:'排队中',completed:'已完成',partial:'部分完成',failed:'失败',cancelled:'已取消',waiting_network:'等待网络',pausing:'正在暂停',skipped:'已跳过'};
  const validId = value => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
  function pathValid(value) {
    return typeof value === 'string' && value.length > 0 && value.length <= 1024 &&
      !/[\0\r\n]/.test(value) && (/^[A-Za-z]:[\\/]/.test(value) || value.startsWith('/'));
  }
  function pathKey(value) {
    if (!pathValid(value)) return '';
    const win = /^[A-Za-z]:/.test(value);
    const path = win ? value.replace(/\\/g,'/').toLowerCase() : value;
    return path.replace(/\/+$/, '') || '/';
  }
  function dirname(value) {
    if (!pathValid(value)) return '';
    const i = Math.max(value.lastIndexOf('/'), /^[A-Za-z]:/.test(value) ? value.lastIndexOf('\\') : -1);
    if(i < 0) return '';
    if(i===0 || i===2 && /^[A-Za-z]:/.test(value)) return value.slice(0,i+1);
    return value.slice(0,i);
  }
  function completedPaths(job) {
    const files = [];
    for (const item of Array.isArray(job?.items) ? job.items : []) {
      if (item?.status === 'completed' && pathValid(item.path)) files.push(item.path);
      for (const asset of Array.isArray(item?.assets) ? item.assets : []) {
        if (asset?.status === 'completed' && pathValid(asset.path)) files.push(asset.path);
      }
    }
    return [...new Set(files)];
  }
  function folders(job) {
    const values = new Map();
    for (const path of completedPaths(job)) {
      const dir = dirname(path);
      if (dir && !values.has(pathKey(dir))) values.set(pathKey(dir), { dir, path });
    }
    return [...values.values()];
  }
  function progress(job) {
    if (!active.has(job.status) || job.progress == null || job.progress === '' || !Number.isFinite(Number(job.progress))) return null;
    return Math.max(0, Math.min(100, Math.round(Number(job.progress) * 100)));
  }
  function recentJobs(all, ids, url, hiddenIds) {
    const kept = (Array.isArray(all) ? all : []).filter(j => validId(j?.id) &&
      !hiddenIds.includes(j.id) && (ids.includes(j.id) || j.urls?.includes(url)));
    const running = kept.filter(j => active.has(j.status));
    const others = kept.filter(j => !active.has(j.status)).slice(0, 5);
    return [...running, ...others];
  }
  function preferences(raw, radio) {
    const defaults = {parts:[radio?'audio':'video','subtitles'], langs:['fr'], formats:['srt'],
      quality:'1080p',container:'mp4',audio:radio?'mp3':'original',alang:'fr'};
    const pick = (v, options, fallback) => options.includes(v) ? v : fallback;
    const list = (v, options, fallback) => Array.isArray(v) ? [...new Set(v.filter(x=>options.includes(x)))] : fallback.slice();
    raw ||= {};
    return {
      parts:list(raw.parts,radio?['audio','subtitles']:['video','audio','subtitles'],defaults.parts),
      langs:list(raw.langs,languageKeys,defaults.langs),
      formats:list(raw.formats,['srt','vtt','txt','docx'],defaults.formats),
      quality:pick(raw.quality,['720p','1080p','1440p','2160p','best'],defaults.quality),
      container:pick(raw.container,['mp4','mkv'],defaults.container),
      audio:pick(raw.audio,['original','mp3','m4a','aac'],defaults.audio),
      alang:pick(raw.alang,['',...languageKeys],defaults.alang)
    };
  }
  return { languageKeys, terminal, active, states, validId, pathValid, pathKey, dirname, completedPaths, folders, progress, recentJobs, preferences };
})();
if (typeof module !== 'undefined') module.exports = LingoLogic;
