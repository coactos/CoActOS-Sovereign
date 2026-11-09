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
  Nodejs.channel.postMessage({ event, ...payload });
}

/** Handle a terminal event posted by the Node app. */
function handleMessage(msg) {
  const event = msg && msg.event;
  switch (event) {
    case 'opened': addLog('opened', `VTA ${msg.did ?? '(none)'}`); break;
    case 'info': addLog('info', JSON.stringify({ did: msg.did, oobi: msg.oobi }, null, 2)); break;
    case 'oobi': addLog('oobi', msg.oobi); break;
    case 'credentials': addLog('credentials', JSON.stringify(msg.credentials, null, 2)); break;
    case 'relationships': addLog('relationships', JSON.stringify(msg.relationships, null, 2)); break;
    case 'communities': addLog('communities', JSON.stringify(msg.communities, null, 2)); break;
    case 'relationshipsConnected': addLog('relationshipsConnected', JSON.stringify({ ok: msg.ok, message: msg.message }, null, 2)); break;
    case 'relationshipsGet': addLog('relationshipsGet', JSON.stringify(msg.relationship, null, 2)); break;
    case 'relationshipsVerified': addLog('relationshipsVerified', JSON.stringify(msg, null, 2)); break;
    case 'relationshipsVrc': addLog('relationshipsVrc', JSON.stringify(msg, null, 2)); break;
    case 'relationshipsDtgVrc': addLog('relationshipsDtgVrc', JSON.stringify(msg, null, 2)); break;
    case 'relationshipsGraph': addLog('relationshipsGraph', JSON.stringify(msg.graph, null, 2)); break;
    case 'credentialsSignatures': addLog('credentialsSignatures', JSON.stringify(msg.signatures, null, 2)); break;
    case 'credentialRevoked': addLog('credentialRevoked', JSON.stringify(msg.credential, null, 2)); break;
    case 'credentialInvitations': addLog('credentialInvitations', JSON.stringify(msg.invitations, null, 2)); break;
    case 'credentialAcceptInvitation': addLog('credentialAcceptInvitation', JSON.stringify(msg, null, 2)); break;
    case 'error': addLog(msg.step || 'error', msg.message); break;
    default:
      if (event && typeof event === 'string') addLog(event, JSON.stringify(msg, null, 2));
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
  Nodejs.addListener('ready', (info) => { window.__coactosNode = info && info.node; handshake(); });
  $('open').addEventListener('click', () => send('open', { passphrase: $('passphrase').value }));
  $('getInfo').addEventListener('click', () => send('getInfo'));
  $('oobi').addEventListener('click', () => send('oobi'));
  $('credentialsList').addEventListener('click', () => send('credentialsList'));
  $('relationshipsList').addEventListener('click', () => send('relationshipsList'));
  $('communitiesList').addEventListener('click', () => send('communitiesList'));
}
