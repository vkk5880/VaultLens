import { classifyRequest } from './helpers';

type TargetKind = 'page' | 'iframe' | 'worker' | 'shared_worker' | 'service_worker';
const targetKinds = new Set<string>(['page','iframe','worker','shared_worker','service_worker']);
type Observation = { target: TargetKind; method: string; category: ReturnType<typeof classifyRequest>; result: number | 'pending' | 'failed' | 'opened' | 'closed'; elapsedMs: number };
type Pending = { resolve: (value: Record<string, unknown>) => void; reject: () => void; timer: ReturnType<typeof setTimeout> };
type Session = { kind: TargetKind; requests: Map<string, { entry: Observation; started: number }> };

export async function openNetworkRecorder(endpoint: string, origin: string, containsCanary?: (value: string) => boolean) {
  const url = new URL(endpoint);
  if (url.protocol !== 'ws:' || url.hostname !== '127.0.0.1' || !url.pathname.startsWith('/devtools/browser/'))
    throw new Error('Only disposable loopback browser endpoints permitted');
  const socket = new WebSocket(endpoint);
  const observations: Observation[] = [];
  const sessions = new Map<string, Session>();
  const pending = new Map<number, Pending>();
  const coverage = new Set<TargetKind>();
  let id = 0;
  let gaps = 0;
  let canaryHits = 0;
  const inspect = (value: unknown) => {
    if (!containsCanary) return;
    try {
      const text = JSON.stringify(value);
      if (text === undefined || text.length > 2_000_000) { gaps++; return; }
      if (containsCanary(text)) canaryHits++;
    } catch { gaps++; }
  };
  let disposed = false;
  const closePending = () => {
    for (const task of pending.values()) { clearTimeout(task.timer); task.reject(); }
    pending.clear();
  };
  const send = (method: string, params: object = {}, sessionId?: string) => new Promise<Record<string, unknown>>((resolve, reject) => {
    if (socket.readyState !== WebSocket.OPEN || pending.size >= 128) { reject(new Error('CDP unavailable')); return; }
    const commandId = ++id;
    const fail = () => reject(new Error('CDP command failed'));
    const timer = setTimeout(() => { pending.delete(commandId); fail(); }, 5000);
    pending.set(commandId, { resolve, reject: fail, timer });
    try { socket.send(JSON.stringify({ id: commandId, method, params, ...(sessionId ? { sessionId } : {}) })); }
    catch { clearTimeout(timer); pending.delete(commandId); fail(); }
  });
  const attach = async (sessionId: string, type: string) => {
    const tasks: Promise<unknown>[] = [];
    if (targetKinds.has(type)) {
      const kind = type as TargetKind;
      sessions.set(sessionId, { kind, requests: new Map() });
      tasks.push(send('Network.enable', { maxPostDataSize: 1_000_000 }, sessionId).then(() => { coverage.add(kind); }));
    } else if (type !== 'tab') { gaps++; }
    tasks.push(send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sessionId));
    tasks.push(send('Runtime.runIfWaitingForDebugger', {}, sessionId));
    const results = await Promise.allSettled(tasks);
    for (const result of results) if (result.status === 'rejected') gaps++;
  };
  const observe = (session: Session, method: string, params: Record<string, unknown>) => {
    if (['Network.requestWillBeSent', 'Network.requestWillBeSentExtraInfo', 'Network.webSocketCreated',
      'Network.webSocketWillSendHandshakeRequest', 'Network.webSocketFrameSent'].includes(method)) inspect(params);
    if (containsCanary && method === 'Network.requestWillBeSent') {
      const request = params.request as { hasPostData?: boolean; postData?: string; postDataEntries?: unknown[] } | undefined;
      if (request?.hasPostData && request.postData === undefined && !request.postDataEntries?.length) gaps++;
    }
    if (containsCanary && method.startsWith('Network.webTransport')) gaps++;
    const requestId = params.requestId;
    if (typeof requestId !== 'string') return;
    const previous = session.requests.get(requestId);
    if (method === 'Network.requestWillBeSent' || method === 'Network.webSocketCreated') {
      if (observations.length >= 8192 || session.requests.size >= 2048) { gaps++; return; }
      if (previous) { previous.entry.result = 'closed'; previous.entry.elapsedMs = performance.now() - previous.started; }
      const request = params.request as { url?: unknown; method?: unknown } | undefined;
      const raw = method === 'Network.webSocketCreated' ? params.url : request?.url;
      if (typeof raw !== 'string') { gaps++; return; }
      const entry: Observation = { target: session.kind,
        method: typeof request?.method === 'string' && /^[A-Z]{1,16}$/.test(request.method) ? request.method : 'WEBSOCKET',
        category: classifyRequest(raw, origin), result: method === 'Network.webSocketCreated' ? 'opened' : 'pending', elapsedMs: 0 };
      observations.push(entry); session.requests.set(requestId, { entry, started: performance.now() });
    } else if (previous) {
      if (method === 'Network.responseReceived') {
        const response = params.response as { status?: unknown } | undefined;
        if (typeof response?.status === 'number') previous.entry.result = response.status;
      } else if (method === 'Network.loadingFailed' || method === 'Network.webSocketFrameError') previous.entry.result = 'failed';
      else if (method === 'Network.webSocketClosed') previous.entry.result = 'closed';
      else if (method !== 'Network.loadingFinished') return;
      previous.entry.elapsedMs = performance.now() - previous.started;
      if (method !== 'Network.responseReceived') session.requests.delete(requestId);
    }
  };
  socket.addEventListener('message', event => {
    if (disposed || typeof event.data !== 'string') return;
    try {
      const data = JSON.parse(event.data) as { id?: number; error?: unknown; result?: Record<string, unknown>; method?: string; params?: Record<string, unknown>; sessionId?: string };
      if (data.id !== undefined) {
        const task = pending.get(data.id);
        if (task) { clearTimeout(task.timer); pending.delete(data.id); if (data.error) task.reject(); else task.resolve(data.result ?? {}); }
        return;
      }
      const params = data.params ?? {};
      if (data.method === 'Target.attachedToTarget') {
        const info = params.targetInfo as { type?: unknown } | undefined;
        if (typeof params.sessionId === 'string' && typeof info?.type === 'string') void attach(params.sessionId, info.type);
        else gaps++;
      } else if (data.method === 'Target.detachedFromTarget' && typeof params.sessionId === 'string') sessions.delete(params.sessionId);
      else if (data.sessionId && data.method) {
        const session = sessions.get(data.sessionId);
        if (session) observe(session, data.method, params);
      }
    } catch { gaps++; }
  });
  socket.addEventListener('close', () => { if (!disposed) gaps++; closePending(); });
  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('CDP connection timeout')), 5000);
      socket.addEventListener('open', () => { clearTimeout(timeout); resolve(); }, { once: true });
      socket.addEventListener('error', () => { clearTimeout(timeout); reject(new Error('CDP connection error')); }, { once: true });
    });
    await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
  } catch (error) { disposed = true; socket.close(); closePending(); throw error; }
  return {
    observations, coverage,
    get gaps() { return gaps; },
    get canaryHits() { return canaryHits; },
    async dispose() {
      if (disposed) return;
      try { await send('Target.setAutoAttach', { autoAttach: false, waitForDebuggerOnStart: false, flatten: true }); }
      finally { disposed = true; socket.close(); closePending(); sessions.clear(); }
    },
  };
}
