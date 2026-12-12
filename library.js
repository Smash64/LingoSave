(() => {
  const archivePanel = $('#download-archives-panel');
  const subscriptionPanel = $('#subscriptions-panel');
  const archiveSearch = $('#archive-search');
  const archiveMissingOnly = $('#archive-missing-only');
  const subscriptionUrl = $('#subscription-url');
  const archiveState = { records: new Map(), loaded: false, refresh: null, action: null, error: '', indexed: new Map() };
  const subscriptionState = { records: [], loaded: false, refresh: null, action: null, error: '' };
  const previewBadges = [];
  const subscriptionButtons = [];
  let chooseUnarchived;
  const expandedArchives = new Set();

  function node(tag, className = '', text = '') {
    const element = document.createElement(tag);
    if (className) element.className = className;
    element.textContent = text;
    return element;
  }

  function urlKey(value) {
    try {
      const url = new URL(value);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
      url.hash = '';
      if (url.hostname === 'www.radiofrance.fr' && /\/podcasts\/selection-[^/]+\/?$/.test(url.pathname) && !url.searchParams.has('lingosave_episode')) {
        url.searchParams.delete('p');
      }
      url.pathname = url.pathname.replace(/\/$/, '') || '/';
      return url.href;
    } catch { return ''; }
  }

  function archiveKeys(url, sourceUrl, id, site) {
    const keys = [];
    const exact = urlKey(url);
    const source = urlKey(sourceUrl);
    if (exact) keys.push('url:' + exact);
    if (id && source) keys.push('source:' + JSON.stringify([source, String(id)]));
    if (id && site) keys.push('site:' + JSON.stringify([site, String(id)]));
    return keys;
  }

  function indexArchives(records) {
    const index = new Map();
    for (const archive of records) {
      for (const item of archive.items || []) {
        for (const key of archiveKeys(item.url, item.sourceUrl, item.id, item.site)) {
          const current = index.get(key);
          if (!current || (Number(current.item.missing) > 0 && !Number(item.missing))) {
            index.set(key, { archive, item });
          }
        }
      }
    }
    archiveState.indexed = index;
  }

  function archiveForPreview(source, entry) {
    const url = entry ? previewEntryUrl(entry, source) : source.url;
    const site = Object.keys(COOKIE_SITES).find((key) => COOKIE_SITES[key] === source.platform);
    for (const key of archiveKeys(url, source.url, entry?.id || source.id, site)) {
      const found = archiveState.indexed.get(key);
      if (found && (!entry?.id || !found.item.id || String(entry.id) === String(found.item.id))) return found;
    }
    return null;
  }

  function openPanel(panel) {
    setPage('history');
    panel.open = true;
    panel.querySelector('summary')?.focus();
    panel.scrollIntoView({ block: 'start' });
  }

  function updatePreviewBadges() {
    let hasArchives = false;
    for (const view of previewBadges) {
      view.record = archiveForPreview(view.source, view.entry);
      view.badge.hidden = !view.record;
      if (!view.record) continue;
      hasArchives = true;
      const missing = Number(view.record.item.missing) || 0;
      view.badge.textContent = missing ? '归档缺 ' + missing + ' 个文件' : '有归档';
      view.badge.classList.toggle('is-missing', missing > 0);
    }
    if (chooseUnarchived) chooseUnarchived.hidden = !hasArchives;
  }

  function updateSubscriptionButtons() {
    const urls = new Set(subscriptionState.records.map((record) => urlKey(record.url)));
    for (const { source, button } of subscriptionButtons) {
      button.textContent = urls.has(urlKey(source.url)) ? '查看订阅' : '订阅更新';
      button.disabled = !batchState.online || !!subscriptionState.action;
    }
  }

  function archiveOutputLabel(asset) {
    const kind = asset.type === 'episode' ? '整集' : assetLabel(asset.type);
    const format = typeof asset.format === 'string' ? asset.format.toUpperCase() : '';
    return [kind, asset.language, format].filter(Boolean).join(' · ');
  }

  function createArchiveCard(record) {
    const card = node('article', 'history-link library-card');
    card.dataset.archiveId = record.id;
    const active = ['queued', 'running', 'waiting_network', 'pausing', 'paused'].includes(record.status);
    const status = active ? '任务进行中' : Number(record.missing) > 0 ? record.missing + ' 项有文件缺失' : '归档文件可用';
    const heading = node('div', 'history-link-heading');
    heading.append(node('strong', '', record.title || record.sources?.[0] || '下载归档'),
      node('span', Number(record.missing) ? 'history-failure-status' : 'history-meta', status));
    card.append(heading);
    if (record.sources?.length) card.append(node('code', '', record.sources.join(' · ')));
    card.append(node('p', 'history-meta', '共 ' + Number(record.total || record.items?.length || 0) + ' 项'));
    const actions = node('div', 'history-actions');
    const repair = historyButton('补齐缺失文件', () => repairArchive(record.id));
    actions.append(repair);
    card.append(actions);
    const view = { card, repair, canRepair: !active && !!Number(record.missing) && record.repairable !== false };
    if (!record.items?.length) return view;
    const details = node('details', 'library-item-details');
    details.append(node('summary', '', '查看归档明细'));
    function showItems() {
      if (details.querySelector('ol')) return;
      const list = node('ol', 'batch-entry-list');
      list.tabIndex = 0;
      list.setAttribute('aria-label', '已归档的节目和文件');
      for (const item of record.items) {
        const line = node('li');
        line.append(node('strong', '', item.title || item.url || '节目'));
        const assets = node('ul');
        for (const asset of item.assets || []) {
          const statusLabel = asset.exists === false ? '缺失' : asset.exists === true ? '已保存' : '';
          const entry = node('li', 'history-meta', [archiveOutputLabel(asset), statusLabel].filter(Boolean).join(' · '));
          if (asset.path) entry.append(node('code', '', asset.path));
          assets.append(entry);
        }
        line.append(assets);
        list.append(line);
      }
      details.append(list);
    }
    view.restoreExpansion = () => {
      if (!expandedArchives.has(record.id)) return;
      if (!details.open) details.open = true;
      showItems();
    };
    details.addEventListener('toggle', () => {
      if (details.open) {
        expandedArchives.add(record.id);
        showItems();
      } else expandedArchives.delete(record.id);
    });
    card.append(details);
    return view;
  }

  function renderArchives() {
    $('#refresh-download-archives').disabled = !batchState.online || !!archiveState.refresh || !!archiveState.action;
    const status = $('#download-archives-status');
    status.textContent = archiveState.error || (archiveState.refresh && !archiveState.loaded ? '正在读取下载归档…' : !batchState.online ? '本机下载服务未连接。' : '');
    status.classList.toggle('field-error', !!archiveState.error);
    if (!archivePanel.open) return;
    const list = $('#download-archives');
    const term = archiveSearch.value.trim().toLocaleLowerCase();
    const missingOnly = archiveMissingOnly.checked;
    const busy = !batchState.online || !!archiveState.action;
    let index = 0;
    for (const entry of archiveState.records.values()) {
      if (missingOnly && !(Number(entry.record.missing) > 0)) continue;
      if (term && !archiveSearchValues(entry).some((value) => value.includes(term))) continue;
      entry.signature ??= JSON.stringify(entry.record);
      const view = entry.view ??= createArchiveCard(entry.record);
      const disabled = busy || !view.canRepair;
      if (view.repair.disabled !== disabled) view.repair.disabled = disabled;
      view.restoreExpansion?.();
      if (list.children[index] !== view.card) list.insertBefore(view.card, list.children[index] || null);
      index++;
    }
    while (list.children.length > index) list.lastElementChild.remove();
    if (archiveState.loaded && !index) historyEmpty(list, term || missingOnly ? '没有符合条件的归档。' : '下载完成后会生成归档。');
  }

  function archiveSearchValues(entry) {
    const record = entry.record;
    return entry.searchValues ??= [record.title, ...(record.sources || []), ...(record.items || []).map((item) => item.title || item.url)]
      .map((value) => String(value || '').toLocaleLowerCase());
  }

  function updateArchiveRecords(records) {
    const incoming = new Map();
    for (const record of records) {
      const previous = archiveState.records.get(record.id);
      const signature = previous?.signature ? JSON.stringify(record) : null;
      const entry = signature && signature === previous.signature
        ? previous : { record, signature, searchValues: null, view: null };
      incoming.set(record.id, entry);
    }
    archiveState.records = incoming;
    indexArchives(records);
  }

  function refreshArchives() {
    if (!batchState.online || archiveState.action) return;
    if (archiveState.refresh) return archiveState.refresh;
    archiveState.refresh = batchApi('/api/archive').then((data) => {
      updateArchiveRecords(Array.isArray(data.archives) ? data.archives : []);
      archiveState.loaded = true;
      archiveState.error = '';
      updatePreviewBadges();
    }).catch((error) => { archiveState.error = error.message; }).finally(() => {
      archiveState.refresh = null;
      renderArchives();
    });
    renderArchives();
    return archiveState.refresh;
  }

  function showArchive(record) {
    expandedArchives.add(record.archive.id);
    archiveSearch.value = '';
    archiveMissingOnly.checked = false;
    openPanel(archivePanel);
    renderArchives();
    void refreshArchives();
  }

  function announceQueuedJob(result, message) {
    showToast(result.message || message);
    if (result.job) {
      batchState.lastJobs = [result.job, ...batchState.lastJobs.filter((job) => job.id !== result.job.id)];
      setPage('tasks');
      renderRealJobs();
      void refreshRealJobs();
    }
  }

  async function repairArchive(id) {
    if (!batchState.online || archiveState.action) return;
    archiveState.action = id;
    archiveState.error = '';
    renderArchives();
    try {
      const result = await batchApi('/api/archive/' + encodeURIComponent(id) + '/repair', {
        method: 'POST', body: '{}'
      });
      announceQueuedJob(result, '补齐任务已加入下载队列');
    } catch (error) {
      archiveState.error = error.message;
      showToast(error.message);
    } finally {
      archiveState.action = null;
      renderArchives();
      if (!archiveState.error) void refreshArchives();
    }
  }

  function subscriptionStatus(record) {
    return ({ queued: '等待检查', checking: '正在检查…', idle: '已订阅', error: '检查失败' })[record.status] || '已订阅';
  }

  function subscriptionCard(record) {
    const card = node('article', 'history-link library-card');
    card.append(node('strong', '', record.title || record.url), node('code', '', record.url));
    const pending = Array.isArray(record.pending) ? record.pending : [];
    let status = subscriptionStatus(record) + ' · ' + pending.length + ' 项待下载';
    if (record.lastCheckedAt) {
      const lastChecked = new Date(record.lastCheckedAt);
      if (!Number.isNaN(lastChecked.getTime())) status += ' · 上次检查 ' + lastChecked.toLocaleString();
    }
    card.append(node('p', 'history-meta', status));
    if (record.error) card.append(node('p', 'history-failure-error', record.error));
    const buttons = node('div', 'history-actions');
    const busy = !batchState.online || !!subscriptionState.action;
    buttons.append(
      historyButton('检查更新', () => mutateSubscription(record.id, 'check', {}, '已安排检查'), busy || ['queued', 'checking'].includes(record.status)),
      historyButton('下载新增节目', () => mutateSubscription(record.id, 'download', {}, '新增节目已加入下载队列'), busy || !pending.length),
      historyButton(record.autoDownload ? '关闭自动下载' : '开启自动下载', () =>
        mutateSubscription(record.id, 'settings', { autoDownload: !record.autoDownload }, '订阅设置已保存'), busy),
      historyButton('取消订阅', () => mutateSubscription(record.id, '', null, '已取消订阅'), busy, 'history-delete')
    );
    card.append(buttons);
    if (pending.length) {
      const list = node('ul', 'batch-entry-list');
      list.tabIndex = 0;
      list.setAttribute('aria-label', '新增待下载节目');
      for (const episode of pending) list.append(node('li', '', episode.title || episode.url || episode.id));
      card.append(list);
    }
    return card;
  }

  let lastSubscriptionRender;
  function renderSubscriptions() {
    const add = $('#add-subscription');
    add.disabled = !batchState.online || !!subscriptionState.action;
    updateSubscriptionButtons();
    const pending = subscriptionState.records.reduce((total, record) => total + (record.pending?.length || 0), 0);
    const pendingLabel = $('#subscription-pending-count');
    pendingLabel.hidden = pending === 0;
    pendingLabel.textContent = pending ? '· ' + pending + ' 项待下载' : '';
    const status = $('#subscriptions-status');
    status.textContent = subscriptionState.error || (subscriptionState.refresh && !subscriptionState.loaded ? '正在读取订阅…' : !batchState.online ? '本机下载服务未连接。' : '');
    status.classList.toggle('field-error', !!subscriptionState.error);
    if (!subscriptionPanel.open) return;
    const signature = JSON.stringify([subscriptionState.records, subscriptionState.loaded, subscriptionState.action, batchState.online]);
    if (signature === lastSubscriptionRender) return;
    lastSubscriptionRender = signature;
    const list = $('#subscriptions-list');
    list.replaceChildren(...subscriptionState.records.map(subscriptionCard));
    if (subscriptionState.loaded && !subscriptionState.records.length) historyEmpty(list, '暂无订阅。');
  }

  function applySubscriptions(data) {
    if (Array.isArray(data.subscriptions)) {
      subscriptionState.records = data.subscriptions;
      subscriptionState.loaded = true;
    }
  }

  function refreshSubscriptions() {
    if (!batchState.online || subscriptionState.action) return;
    if (subscriptionState.refresh) return subscriptionState.refresh;
    subscriptionState.refresh = batchApi('/api/subscriptions').then((data) => {
      applySubscriptions(data);
      subscriptionState.error = '';
    }).catch((error) => { subscriptionState.error = error.message; }).finally(() => {
      subscriptionState.refresh = null;
      renderSubscriptions();
    });
    renderSubscriptions();
    return subscriptionState.refresh;
  }

  async function subscriptionAction(path, method, body, message) {
    if (!batchState.online || subscriptionState.action) return false;
    subscriptionState.action = path;
    subscriptionState.error = '';
    renderSubscriptions();
    try {
      if (subscriptionState.refresh) await subscriptionState.refresh;
      subscriptionState.error = '';
      const result = await batchApi(path, { method, ...(body === null ? {} : { body: JSON.stringify(body) }) });
      applySubscriptions(result);
      announceQueuedJob(result, message);
      return true;
    } catch (error) {
      subscriptionState.error = error.message;
      showToast(error.message);
      return false;
    } finally {
      subscriptionState.action = null;
      renderSubscriptions();
    }
  }

  function mutateSubscription(id, action, body, message) {
    const path = '/api/subscriptions/' + encodeURIComponent(id) + (action ? '/' + action : '');
    return subscriptionAction(path, action ? 'POST' : 'DELETE', body, message);
  }

  async function addSubscription(url) {
    let options;
    try { options = buildDownloadOptions(); }
    catch (error) {
      subscriptionState.error = error.message;
      renderSubscriptions();
      showToast(error.message);
      return false;
    }
    return subscriptionAction('/api/subscriptions', 'POST', { url, options, autoDownload: false }, '订阅已添加');
  }

  function askRedownload(matches, canSkip, unresolved) {
    const dialog = node('dialog', 'duplicate-dialog');
    const title = node('h2', '', '已有下载归档');
    title.id = 'duplicate-title';
    dialog.setAttribute('aria-labelledby', title.id);
    const list = node('ul');
    for (const name of matches) list.append(node('li', '', name));
    const actions = node('div', 'duplicate-actions');
    function button(label, value, primary = false) {
      const el = node('button', 'button ' + (primary ? 'button-primary' : 'button-secondary'), label);
      el.type = 'button';
      el.addEventListener('click', () => dialog.close(value));
      actions.append(el);
      return el;
    }
    const cancel = button('取消', 'cancel');
    if (canSkip) button('跳过重复项', 'skip', true);
    button('重新下载', 'again', !canSkip);
    dialog.append(title, node('p', '', '本次选择中有 ' + matches.length + ' 项已有归档，是否重新下载？'), list);
    if (unresolved) dialog.append(node('p', '', '此列表曾下载过部分或全部节目。取消后点击“解析链接”，可逐集查重。'));
    dialog.append(actions);
    return new Promise((resolve) => {
      dialog.addEventListener('close', () => {
        dialog.remove();
        resolve(dialog.returnValue);
      }, { once: true });
      document.body.append(dialog);
      dialog.showModal();
      cancel.focus();
    });
  }

  async function confirmDownload(payload) {
    const preview = batchState.preview;
    const input = $('#batch-urls').value;
    const sources = new Map((preview?.items || []).map(item => [item.url, item]));
    const { archives = [] } = await batchApi('/api/archive');
    if (input !== $('#batch-urls').value || preview !== batchState.preview) return false;
    updateArchiveRecords(archives);
    updatePreviewBadges();
    const lists = new Map();
    for (const archive of archives) {
      for (const item of archive.items || []) {
        const key = urlKey(item.sourceUrl);
        if (key && key !== urlKey(item.url)) lists.set(key, archive.title || item.sourceUrl);
      }
    }
    const matches = [];
    const keep = [];
    const selected = {};
    const removed = new Set();
    let unresolved = false;
    for (const url of payload.urls) {
      const source = sources.get(url) || { url };
      if (source.kind === 'playlist' && source.entries?.length) {
        const ids = payload.selectedVideos[url] && new Set(payload.selectedVideos[url]);
        const remaining = [];
        for (const entry of source.entries) {
          const id = String(entry.id || previewEntryUrl(entry, source));
          if (ids && !ids.has(id)) continue;
          const found = archiveForPreview(source, entry);
          if (found) {
            matches.push(entry.title || found.item.title || id);
            removed.add(previewEntryUrl(entry, source));
          } else remaining.push(id);
        }
        if (remaining.length) {
          keep.push(url);
          if (remaining.length !== source.entries.length) selected[url] = remaining;
        }
      } else {
        const found = archiveForPreview(source);
        const list = lists.get(urlKey(url));
        if (list) unresolved = true;
        if (found || list) matches.push(source.title || found?.item.title || list || url);
        else keep.push(url);
      }
    }
    if (!matches.length) return true;
    const choice = await askRedownload(matches, keep.length > 0 && !unresolved, unresolved);
    if (choice === 'again') return true;
    if (choice !== 'skip') return false;
    payload.urls = keep;
    payload.selectedVideos = selected;
    const retained = new Set(keep);
    for (const url of Object.keys(payload.sourceSelections)) {
      if (!retained.has(batchState.sourceOwners.get(url) || url) || removed.has(url)) delete payload.sourceSelections[url];
    }
    return true;
  }

  window.lingoLibrary = {
    confirmDownload,
    beginPreview() {
      previewBadges.length = 0;
      subscriptionButtons.length = 0;
      chooseUnarchived = null;
    },
    attachArchiveBadge(parent, source, entry) {
      const badge = node('button', 'library-badge');
      badge.type = 'button';
      badge.hidden = true;
      badge.title = '查看此节目的下载归档';
      const view = { badge, source, entry, record: null };
      badge.addEventListener('click', () => { if (view.record) showArchive(view.record); });
      previewBadges.push(view);
      parent.append(badge);
    },
    attachArchiveControls(toolbar) {
      chooseUnarchived = node('button', 'button button-secondary', '仅保留未归档');
      chooseUnarchived.id = 'choose-unarchived';
      chooseUnarchived.type = 'button';
      chooseUnarchived.hidden = true;
      chooseUnarchived.title = '从当前勾选中排除有归档的节目。可在下载归档中补齐缺失文件。';
      chooseUnarchived.addEventListener('click', () => {
        const archived = new Set(previewBadges.filter((view) => view.record).map((view) => videoChoiceKey(view.source, view.entry)));
        for (const input of batchState.videoChoiceInputs) {
          if (archived.has(input.dataset.choiceKey)) setVideoChoice(input, false);
        }
        refreshBatchControls();
      });
      toolbar.append(chooseUnarchived);
    },
    attachSubscription(card, source) {
      const button = node('button', 'history-button library-playlist-action', '订阅更新');
      button.type = 'button';
      button.title = '用当前下载选项订阅这个播放列表';
      button.addEventListener('click', async () => {
        if (subscriptionState.records.some((record) => urlKey(record.url) === urlKey(source.url))) {
          openPanel(subscriptionPanel);
          renderSubscriptions();
          void refreshSubscriptions();
        } else if (await addSubscription(source.url)) {
          openPanel(subscriptionPanel);
          renderSubscriptions();
        }
      });
      subscriptionButtons.push({ source, button });
      card.append(button);
    },
    refreshPreview() {
      updatePreviewBadges();
      updateSubscriptionButtons();
      if (previewBadges.length) void refreshArchives();
      if (subscriptionButtons.length) void refreshSubscriptions();
    },
    serviceChanged() {
      renderArchives();
      renderSubscriptions();
      if (!batchState.online) return;
      if (archivePanel.open || previewBadges.length) void refreshArchives();
      if (subscriptionPanel.open || subscriptionButtons.length) void refreshSubscriptions();
    }
  };

  archivePanel.addEventListener('toggle', () => {
    if (archivePanel.open) {
      renderArchives();
      void refreshArchives();
    }
  });
  subscriptionPanel.addEventListener('toggle', () => {
    if (subscriptionPanel.open) {
      renderSubscriptions();
      void refreshSubscriptions();
    }
  });
  archiveSearch.addEventListener('input', renderArchives);
  archiveMissingOnly.addEventListener('change', renderArchives);
  $('#refresh-download-archives').addEventListener('click', refreshArchives);
  $('#refresh-link-history').addEventListener('click', () => {
    if (archivePanel.open) void refreshArchives();
    if (subscriptionPanel.open) void refreshSubscriptions();
  });
  $('#subscription-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const url = subscriptionUrl.value.trim();
    if (url && await addSubscription(url)) subscriptionUrl.value = '';
  });
  $$('[data-page="history"]').forEach((button) => button.addEventListener('click', () => {
    if (archivePanel.open) void refreshArchives();
    void refreshSubscriptions();
  }));
  setInterval(() => {
    if (currentPage === 'history' && subscriptionPanel.open && !document.hidden) void refreshSubscriptions();
  }, 5000);
  window.lingoLibrary.serviceChanged();
})();
