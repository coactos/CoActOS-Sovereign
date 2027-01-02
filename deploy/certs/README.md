# Using a Cloudflare certificate

You need this only if your name is behind Cloudflare's proxy (the orange cloud). Otherwise the
included web server gets a certificate by itself, and this folder stays empty.

In every example, replace `coactos.example.com` with your own name, the one in
`COACTOS_DOMAIN`.

1. In Cloudflare, open your domain, then **SSL/TLS → Origin Server → Create Certificate**. Make
   one that covers your name. `*.example.com` covers `coactos.example.com`, but not
   `coactos.team.example.com`.
2. Save the certificate and the private key in this folder, named after your server:

   ```
   deploy/certs/coactos.example.com.pem
   deploy/certs/coactos.example.com.key
   ```

3. In Cloudflare, under **SSL/TLS → Overview**, set the encryption mode to **Full (strict)**.
4. In `deploy/.env`, delete the line `COACTOS_CADDYFILE=./Caddyfile.auto`.
5. In the `deploy` folder, run `docker compose up -d`.

The private key is a secret. Git ignores the `.pem` and `.key` files in this folder, so they
are never committed. If you lose them, make new ones in Cloudflare: nothing of the
organization depends on them.

Browsers trust this certificate only through Cloudflare, so leave the proxy on.
