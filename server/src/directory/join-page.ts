/** The /join and /apply pages: a QR code plus a same-device hand-off into the CoActOS app. */
import { PUBLIC_ICON, PUBLIC_STYLE } from '../public-style.js';
const esc = (s: unknown): string => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/\"/g, '&quot;').replace(/'/g, '&#39;');

export function renderJoinPage(input: { orgName: string; mode: 'join' | 'apply'; qrSvg: string; joinUrl: string }): string {
  const title = input.mode === 'join' ? `Join ${input.orgName}` : `Apply to join ${input.orgName}`;
  const heading = input.mode === 'join' ? 'Join this organization' : 'Apply to join';
  const steps = input.mode === 'join'
    ? `Become a member of ${esc(input.orgName)}. Your identity stays on your phone — the CoActOS app carries it.`
    : `Send your application to ${esc(input.orgName)}. Its admins review applications and may ask to meet before they decide.`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
${PUBLIC_ICON}<style>${PUBLIC_STYLE}
 main { max-width: 40rem; }
 footer { margin-top: 2.5rem; }
 p { margin: .5rem 0; }
 .qr { background: #fff; padding: 12px; border-radius: 12px; display: inline-block; width: 264px; max-width: 100%; margin: 1rem 0; }
 .qr svg { display: block; width: 100%; height: auto; }
 .or { text-align: center; opacity: .6; margin: 1.25rem 0; }
 code.raw { word-break: break-all; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: .8rem; }
</style>
<script src="/landing.js" defer></script>
</head>
<body>
<main>
  <h1>${esc(heading)}</h1>
  <p class="hint">${steps}</p>
  <p>On another device, scan this with the CoActOS app:</p>
  <div class="qr">${input.qrSvg}</div>
  <div class="or">— or —</div>
  <p><a class="cta" href="${esc(input.joinUrl)}">Open in the CoActOS app</a></p>
  <p class="hint">Or copy this link and paste it into the app’s “Connect to an organization” screen:</p>
  <p><code class="raw" id="app-link">${esc(input.joinUrl)}</code><button type="button" class="copy" data-copy="app-link">Copy</button></p>
  <p class="hint">This code is valid for 15 minutes and can be used once.</p>
  <p><a href="/">← Back to ${esc(input.orgName)}</a></p>
</main>
</body>
</html>`;
}