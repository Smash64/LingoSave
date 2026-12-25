// The bridge runs only on the local service's health endpoint, inside our extension frame.
if (window !== parent && location.pathname === '/api/health') {
  const origin = chrome.runtime.getURL('').replace(/\/$/, '');
  const session = new URL(location.href).searchParams.get('session');
  if (session && /^[a-f0-9-]{36}$/i.test(session)) {
    window.addEventListener('message', async e => {
      if (e.source !== parent || e.origin !== origin || e.data?.session !== session) return;
      const { id, path, body } = e.data;
      if (typeof id !== 'string' || typeof path !== 'string') return;
      const get = body === undefined;
      const allowed = get
        ? /^\/api\/(?:health|jobs)$/.test(path)
        : /^\/api\/(?:jobs(?:\/[a-f0-9]{32}\/(?:pause|resume|cancel|retry))?|select-folder|reveal-file)$/.test(path);
      if (!allowed || (!get && (!body || typeof body !== 'object' || Array.isArray(body)))) return;
      try {
        const res = await fetch(path, {
          cache: 'no-store', redirect: 'error',
          ...(get ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
        });
        const data = await res.json();
        if (!res.ok) throw Error(data.error || '请求失败 ' + res.status);
        parent.postMessage({ session, id, data }, origin);
      } catch (err) {
        parent.postMessage({ session, id, error: err.message || '本机请求失败' }, origin);
      }
    });
    parent.postMessage({ session, ready: true }, origin);
  }
}
