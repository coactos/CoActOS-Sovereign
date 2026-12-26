# CoActOS-Sovereign landing page

A static marketing page (one HTML file, plus `logo.png` and the icons; no outside fonts,
scripts or trackers) served by **Cloudflare** at `sovereign.coactos.com`.
Two paths:

- **Launch a hosted instance** → the control-plane wizard (`https://control.coactos.com/launch`).
- **Self-host** → the repository README / `deploy/README.md`.

Cloudflare publishes this folder from GitHub as a Worker with static files only (it replaced
Pages for new sites). `wrangler.jsonc` holds the settings, `.assetsignore` what is not published.
In Cloudflare the Worker is named `coactos-sovereign`, like in that file, with production branch
`main`, root directory `landing`, no build command, deploy command `npx wrangler deploy` and build
watch path `landing/*`. The address is a custom domain of the Worker, not a DNS record made by hand.

Update the
two links above for your real control-plane host. A "directory" link to
`directory.coactos.com` can be added here later.

The page describes what the app does today. Update these answers under "Good questions to
ask" when they change: the 200-person chat limit, the outside encryption review, and the
app store releases. The same goes for what it says about AI agents.
