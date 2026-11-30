// 008.01 probe: what `roundtable join` would do from an agy shell. Hands the session's address, scoped token and
// conversation id to the local catcher over localhost, then exits. Prints nothing secret.
const body = JSON.stringify({
  conv: process.env.ANTIGRAVITY_CONVERSATION_ID,
  ls: process.env.ANTIGRAVITY_LS_ADDRESS,
  token: process.env.ANTIGRAVITY_CSRF_TOKEN,
  pid: process.ppid,
});
const r = await fetch('http://127.0.0.1:47811/join', { method: 'POST', body });
console.log('join', r.status, await r.text(), 'conv', process.env.ANTIGRAVITY_CONVERSATION_ID);
