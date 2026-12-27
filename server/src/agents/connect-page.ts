/** The page where a sponsor lets an AI tool work as their agent. They get here from the tool, so it has to say who asks and where the answer goes. */
import { esc } from '../directory/landing-page.js';
import { PUBLIC_ICON, PUBLIC_STYLE } from '../public-style.js';
import { destination, type ToolRequest } from './agent-connections.js';

const page = (title: string, body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>${PUBLIC_ICON}<style>${PUBLIC_STYLE}
 main { max-width: 32rem; }
 .box { background: #fff; border: 1px solid #dedaf2; border-radius: 16px; padding: 1.1rem 1.25rem; margin: 1.25rem 0; }
 .box p { margin: 0; } .box p + p { margin-top: .5rem; }
 label { display: block; font-weight: 600; margin-bottom: .35rem; }
 input[name=code] { width: 100%; min-height: 52px; padding: .5rem .9rem; border: 1px solid #8f8aa8; border-radius: 12px; background: #fff; color: inherit;
   font: 700 1.4rem/1.2 ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: .12em; text-transform: uppercase; }
 .wrong { color: #a3221f; font-weight: 600; }
 .row { display: flex; flex-wrap: wrap; gap: .75rem; align-items: center; margin-top: 1.1rem; }
</style></head><body><main>${body}</main></body></html>`;

export function renderConnectPage(v: { orgName: string; request: ToolRequest; query: Record<string, string>; cancel: string; error?: string }): string {
  const { site } = destination(v.request.redirectUri);
  const name = `“${esc(v.request.client.name)}”`;
  const hidden = Object.entries(v.query).map(([k, x]) => `<input type="hidden" name="${esc(k)}" value="${esc(x)}">`).join('');
  return page('Connect an AI tool', `
<h1>Connect an AI tool to ${esc(v.orgName)}</h1>
<p>An AI tool that calls itself ${name} asks to work here as your AI agent.</p>
<div class="box">${site
    ? `<p>If you connect it, you go on to <strong>${esc(site)}</strong>.</p><p>Go on only if you started this yourself, at that address.</p>`
    : '<p>If you connect it, the sign-in goes to <strong>a program on this computer</strong>.</p><p>Go on only if you started this yourself, just now, in a program you trust.</p>'}</div>
<form method="post" action="/oauth/authorize" autocomplete="off">${hidden}
<label for="code">Code from the CoActOS app</label>
<input id="code" name="code" required maxlength="20" autofocus autocapitalize="characters" autocorrect="off" spellcheck="false" placeholder="XXXX-XXXX"${v.error ? ' aria-describedby="wrong" aria-invalid="true"' : ''}>
${v.error ? `<p class="wrong" id="wrong" role="alert">${esc(v.error)}</p>` : ''}
<p class="hint">In the app, open AI agents, choose your agent, then “Connect an AI tool”.</p>
<div class="row"><button class="cta">Connect</button><a href="${esc(v.cancel)}">Cancel</a></div>
</form>
<p class="hint">It can then do what your agent’s roles allow, and what it does is recorded with your name beside it. You can disconnect it in the app at any time.</p>`);
}

export function renderConnectProblem(why: string): string {
  return page('This did not work', `<h1>This did not work</h1><p>${esc(why)}</p><p class="hint">Nothing was connected. You can close this page.</p>`);
}
