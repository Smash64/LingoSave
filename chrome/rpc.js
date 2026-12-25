class LingoBridge {
  constructor(frame) {
    this.frame = frame;
    this.pending = new Map();
    this.ready = null;
    window.addEventListener('message', e => {
      if (e.source !== frame.contentWindow || e.origin !== this.base || e.data?.session !== this.session) return;
      if (e.data.ready === true && this.ready) {
        const r = this.ready; this.ready = null; clearTimeout(r.timer); r.resolve();
        return;
      }
      const request = this.pending.get(e.data.id);
      if (!request) return;
      this.pending.delete(e.data.id); clearTimeout(request.timer);
      e.data.error ? request.reject(Error(e.data.error)) : request.resolve(e.data.data);
    });
  }
  reset() {
    if (this.ready) {
      clearTimeout(this.ready.timer); this.ready.reject(Error('连接已重置')); this.ready = null;
    }
    for (const r of this.pending.values()) { clearTimeout(r.timer); r.reject(Error('连接已重置')); }
    this.pending.clear();
    this.session = null;
  }
  async connect(port) {
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('端口范围为 1024–65535');
    this.reset();
    this.base = 'http://127.0.0.1:' + port;
    const session = this.session = crypto.randomUUID();
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.ready?.timer === timer) this.ready = null;
        reject(Error('未连接到本机 LingoSave。请确认客户端已启动。'));
      }, 6000);
      this.ready = { resolve, reject, timer };
      this.frame.src = this.base + '/api/health?session=' + session;
    });
    if (this.session !== session) throw Error('连接已重置');
    const data = await this.call('/api/health');
    if (!data || typeof data !== 'object' || !('ready' in data) || !('ytDlpVersion' in data)) throw Error('该端口没有运行 LingoSave 服务');
    if (!data.ready) throw Error(data.error || '本机服务未就绪');
    return data;
  }
  call(path, body, timeout = 12000) {
    if (!this.session) return Promise.reject(Error('本机服务未连接'));
    return new Promise((resolve, reject) => {
      const id = crypto.randomUUID();
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(Error('请求超时，请核对任务状态后再试'));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      this.frame.contentWindow.postMessage({ session: this.session, id, path, body }, this.base);
    });
  }
}
