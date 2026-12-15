/** The /join and /apply pages: a QR code that starts the ceremony on the person's phone. */
const esc = (s: unknown): string => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/\"/g, '&quot;').replace(/'/g, '&#39;');

export function renderJoinPage(input: { orgName: string; mode: 'join' | 'apply'; qrSvg: string }): string {
  const title = input.mode === 'join' ? `Join ${input.orgName}` : `Apply to join ${input.orgName}`;
  const heading = input.mode === 'join' ? 'Join this organization' : 'Apply to join';
  const steps = input.mode === 'join'
    ? 'Open the CoActOS app on your phone, choose “Scan a code”, and scan this to become a member.'
    : 'Open the CoActOS app on your phone, choose “Scan a code”, and scan this to send your application. Its administrators review applications and may ask to meet before they decide.';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
 :root { color-scheme: light dark; }
 body { font: 16px/1.55 system-ui, -apple-system, Segoe UI, sans-serif; margin: 0; padding: 4rem 1.25rem;
        display: flex; justify-content: center; color: #1f2328; background: #fff; }
 @media (prefers-color-scheme: dark) { body { color: #e6edf3; background: #0d1117; } }
 main { max-width: 40rem; width: 100%; }
 h1 { font-size: 1.9rem; margin: 0 0 .4rem; }
 p { margin: .5rem 0; }
 .qr { background: #fff; padding: 12px; border-radius: 12px; display: inline-block; margin: 1rem 0; }
 .hint { font-size: .9rem; opacity: .8; }
 a { color: #2563eb; }
</style>
</head>
<body>
<main>
  <h1>${esc(heading)}</h1>
  <p>${esc(steps)}</p>
  <div class="qr">${input.qrSvg}</div>
  <p class="hint">This code is valid for 15 minutes and can be used once. Your identity stays on your phone.</p>
  <p><a href="/">← Back to ${esc(input.orgName)}</a></p>
</main>
</body>
</html>`;
}