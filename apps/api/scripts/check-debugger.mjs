// Connects to the API's inspector on 127.0.0.1:9229, as WebStorm does, sets a conditional
// breakpoint in the webhook controller that stops only on push events, asks Forgejo to send
// a test push delivery, and prints what the paused frame sees.
// Usage, from the repository root, in Git Bash:
//   set -a; . infra/local/.env; set +a
//   node apps/api/scripts/check-debugger.mjs demo-company/fastify-typescript-api
const repo = process.argv[2];
const auth = 'Basic ' + Buffer.from(`dreamdevops-bot:${process.env.FORGEJO_BOT_PASSWORD}`).toString('base64');
const [target] = await (await fetch('http://127.0.0.1:9229/json/list')).json();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }));
let next = 0;
const pending = new Map();
const listeners = [];
ws.addEventListener('message', ({ data }) => {
  const message = JSON.parse(data);
  if (message.id !== undefined) pending.get(message.id)?.(message);
  else listeners.forEach((listener) => listener(message));
});
const send = (method, params = {}) =>
  new Promise((resolve) => {
    const id = ++next;
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });

const scripts = new Map();
listeners.push((m) => m.method === 'Debugger.scriptParsed' && scripts.set(m.params.url, m.params.scriptId));
await send('Debugger.enable');
const url = [...scripts.keys()].find((u) => u.endsWith('/apps/api/dist/webhooks/http/webhooks.controller.js'));
console.log('script:', url);
const { result } = await send('Debugger.getScriptSource', { scriptId: scripts.get(url) });
const line = result.scriptSource.split('\n').findIndex((text) => text.includes('this.#gateway.receive'));
const bp = await send('Debugger.setBreakpointByUrl', {
  url,
  lineNumber: line,
  condition: "request.headers['x-forgejo-event'] === 'push'",
});
console.log('breakpoint:', bp.result.breakpointId, 'at generated line', line + 1);

const paused = new Promise((resolve) => listeners.push((m) => m.method === 'Debugger.paused' && resolve(m.params)));
const api = `http://localhost:3000/api/v1/repos/${repo}/hooks`;
const [hook] = await (await fetch(api, { headers: { Authorization: auth } })).json();
console.log('hook:', hook.id, hook.config.url);
const test = await fetch(`${api}/${hook.id}/tests`, { method: 'POST', headers: { Authorization: auth } });
console.log('test delivery requested:', test.status);

const stop = await Promise.race([paused, new Promise((r) => setTimeout(() => r(null), 20_000))]);
if (stop === null) {
  console.log('FAILED: the breakpoint did not stop within 20 s');
  process.exit(1);
}
const frame = stop.callFrames[0];
const seen = await send('Debugger.evaluateOnCallFrame', {
  callFrameId: frame.callFrameId,
  expression: "JSON.stringify({ event: request.headers['x-forgejo-event'], delivery: request.headers['x-forgejo-delivery'], signed: Boolean(request.headers['x-forgejo-signature']) })",
});
console.log('PAUSED in', frame.url.split('/').slice(-3).join('/'), 'line', frame.location.lineNumber + 1);
console.log('headers seen in the paused frame:', seen.result.result.value);
await send('Debugger.removeBreakpoint', { breakpointId: bp.result.breakpointId });
await send('Debugger.resume');
ws.close();
