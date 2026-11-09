'use strict';
/**
 * CoActOS device shell — WebView side (S3). The UI talks to the trust stack ONLY
 * through the Capacitor Node.js bridge: it sends one event per action and renders
 * the events the embedded Node app posts back. It never touches crypto, SQLite or
 * the network itself. (Mirrors TrustStackers/agent-app-mobile/www/main.js.)
 */
const $ = (id) => document.getElementById(id);
const Nodejs = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Nodejs;

let logged = 0;
function addLog(step, message) {
  const logEl = $('log');
  if (logged === 0) logEl.textContent = '';
  logged += 1;
  logEl.textContent += `${step ? step + ': ' : ''}${message}\n`;
}
function setRuntime(text, bad) {
  const el = $('runtime');
  el.textContent = text;
  el.className = 'runtime' + (bad ? ' bad' : '');
}

/** Send one request to the embedded Node agent. */
function send(event, payload = {}) {
  Nodejs.send({ eventName: event, args: [payload] });
}

/** Handle a terminal event posted by the Node app. */
function handleMessage(msg) {
  const event = msg && msg.eventName;
  const data = (msg && msg.args && msg.args[0]) || {};
  switch (event) {
    case 'opened': addLog('opened', `VTA ${data.did ?? '(none)'}`); break;
    case 'info': addLog('info', JSON.stringify({ did: data.did, oobi: data.oobi }, null, 2)); break;
    case 'oobi': addLog('oobi', data.oobi); break;
    case 'credentials': addLog('credentials', JSON.stringify(data.credentials, null, 2)); break;
    case 'relationships': addLog('relationships', JSON.stringify(data.relationships, null, 2)); break;
    case 'communities': addLog('communities', JSON.stringify(data.communities, null, 2)); break;
    case 'relationshipsConnected': addLog('relationshipsConnected', JSON.stringify({ ok: data.ok, message: data.message }, null, 2)); break;
    case 'relationshipsGet': addLog('relationshipsGet', JSON.stringify(data.relationship, null, 2)); break;
    case 'relationshipsVerified': addLog('relationshipsVerified', JSON.stringify(data, null, 2)); break;
    case 'relationshipsVrc': addLog('relationshipsVrc', JSON.stringify(data, null, 2)); break;
    case 'relationshipsDtgVrc': addLog('relationshipsDtgVrc', JSON.stringify(data, null, 2)); break;
    case 'relationshipsGraph': addLog('relationshipsGraph', JSON.stringify(data.graph, null, 2)); break;
    case 'credentialsSignatures': addLog('credentialsSignatures', JSON.stringify(data.signatures, null, 2)); break;
    case 'credentialRevoked': addLog('credentialRevoked', JSON.stringify(data.credential, null, 2)); break;
    case 'credentialInvitations': addLog('credentialInvitations', JSON.stringify(data.invitations, null, 2)); break;
    case 'credentialAcceptInvitation': addLog('credentialAcceptInvitation', JSON.stringify(data, null, 2)); break;
    case 'ready': window.__coactosNode = data.node; handshake(); break;
    case 'error': addLog(data.step || 'error', data.message); break;
    default:
      if (event && typeof event === 'string') addLog(event, JSON.stringify(data, null, 2));
      break;
  }
}

function handshake() {
  setRuntime(`embedded Node ${window.__coactosNode ?? ''}`.trim());
  addLog('ready', 'the embedded Node runtime is up');
}

if (!Nodejs) {
  setRuntime('The Capacitor Node.js plugin is not available — open this inside the app.', true);
  for (const b of document.querySelectorAll('button')) b.disabled = true;
} else {
  Nodejs.addListener('message', handleMessage);
  Nodejs.addListener('ready', () => handshake());
  $('open').addEventListener('click', () => send('open', { passphrase: $('passphrase').value }));
  $('getInfo').addEventListener('click', () => send('getInfo'));
  $('oobi').addEventListener('click', () => send('oobi'));
  $('credentialsList').addEventListener('click', () => send('credentialsList'));
  $('relationshipsList').addEventListener('click', () => send('relationshipsList'));
  $('communitiesList').addEventListener('click', () => send('communitiesList'));
}
