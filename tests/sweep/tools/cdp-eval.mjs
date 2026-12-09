// node cdp-eval.mjs <port> <expr> — evaluates <expr> in the player's main page (title "Skinamp")
// over the DevTools protocol and prints the JSON result.
const [port, expr] = process.argv.slice(2);
const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const t = targets.find((t) => t.type === 'page' && t.title === 'Skinamp');
if (!t) process.exit(1);
const ws = new WebSocket(t.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
const res = await new Promise((r) => {
  ws.onmessage = (m) => r(JSON.parse(m.data));
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: expr, returnByValue: true, awaitPromise: true } }));
});
console.log(JSON.stringify(res.result?.result?.value ?? null));
ws.close();
