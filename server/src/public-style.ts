/** The look shared by the pages the server renders itself: the same colours, type and buttons as the app. */
export const PUBLIC_STYLE = `
 :root { color-scheme: light; }
 * { box-sizing: border-box; }
 body { font: 17px/1.55 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; margin: 0; padding: 3rem 1.25rem; color: #1f1b3a; background: #f8f7fc; }
 main { max-width: 44rem; width: 100%; margin: 0 auto; }
 h1, h2 { font-family: ui-rounded, "SF Pro Rounded", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: #2b2370; line-height: 1.2; overflow-wrap: anywhere; }
 h1 { font-size: 2.1rem; font-weight: 800; margin: 0 0 .5rem; }
 a { color: #5146c4; }
 .cta, button.cta { display: inline-flex; align-items: center; justify-content: center; min-height: 44px; padding: .5rem 1.25rem; border: 0; border-radius: 22px;
        background: #5146c4; color: #fff; font: inherit; font-weight: 600; text-decoration: none; cursor: pointer; }
 .cta:hover { background: #2b2370; }
 .cta.secondary { background: #eeecfa; color: #2b2370; }
 .copy { min-height: 36px; padding: .3rem .9rem; border: 0; border-radius: 18px; background: #eeecfa; color: #2b2370; font: inherit; font-size: .95rem; font-weight: 600; cursor: pointer; }
 :is(a, button, input, summary):focus-visible { outline: 3px solid #5146c4; outline-offset: 2px; }
 .hint, footer, dt { color: #5a5675; font-size: .95rem; }
`;

/** CoActOS's mark on the browser's tab. The number makes browsers that kept an older picture look again. */
export const PUBLIC_ICON = '<link rel="icon" href="/favicon.ico?v=2">';
