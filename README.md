# CoActOS Sovereign

CoActOS Sovereign gives a community or organization one place for its private chat,
decisions, shared work, agreements and meetings. Each organization has its own
separate copy of CoActOS, which can run on any computer you choose. People use it through an
app on their phone, and can sign in on a computer from there.

This page explains how to host it yourself. If you would rather not do that, see
[sovereign.coactos.com](https://sovereign.coactos.com) for hosting by us.

- [What you need](#what-you-need)
- [Install it](#install-it)
- [Set up backups](#set-up-backups)
- [Update it](#update-it)
- [Everyday commands](#everyday-commands)
- [If something goes wrong](#if-something-goes-wrong)
- [More guides](#more-guides)
- [License](#license)

## What you need

- **A computer that runs Docker** and can stay switched on. CoActOS runs in Docker containers,
  so it works on a Mac, a Windows or a Linux computer, at home, in an office or in a data
  center. Plan for at least 2 GB of free memory and 20 GB of free disk space.
- **A name for it on the internet**, such as `coactos.example.com`. You need to be able to
  change the DNS records of the domain.
- **A way in from the internet.** People's phones have to reach your computer over HTTPS.
  Setting that up is your part, and [step 2](#2-let-people-reach-it) explains it.
- **The CoActOS app on your phone.** The Android app is in open testing:
  [join the test on Google Play](https://play.google.com/apps/testing/org.coactos.sovereign),
  which then leads you to the download. The iPhone app is not in the App Store yet. Until it is, you can
  [build it yourself](device-shell/README.md) on a Mac with Xcode.

> **Choose the name carefully.** It can't be changed once the organization is set up, because
> it is part of everything the organization signs.

## Install it

In every example, replace `coactos.example.com` with your own name. Run the commands in a
terminal on the computer that will run CoActOS.

### 1. Install Docker and Git

**On a Mac:** install [Docker Desktop](https://docs.docker.com/desktop/setup/install/mac-install/)
and open it. In its settings, turn on starting Docker Desktop when you sign in. For Git, run
`xcode-select --install`. In the Mac's energy settings, keep it from going to sleep: nobody can
reach CoActOS while it sleeps.

**On Windows:** install
[Docker Desktop](https://docs.docker.com/desktop/setup/install/windows-install/) and open it. In
its settings, turn on starting Docker Desktop when you sign in. Then install
[Git for Windows](https://git-scm.com/downloads/win). It comes with a terminal called **Git
Bash**: run every command in this guide there. In the Windows power settings, keep the computer
from going to sleep.

**On Linux:** install [Docker Engine](https://docs.docker.com/engine/install/) with the Compose
plugin, and Git. To use Docker without `sudo`, run `sudo usermod -aG docker "$USER"`, then sign
out and back in.

Check that both of these print a version number:

```bash
docker compose version
git --version
```

### 2. Let people reach it

This part depends on your network, so CoActOS can't do it for you. There are three things to set up.

**The name.** Where you manage your domain's DNS, add an **A record** for the name, with the
public IP address of your network. At home or in an office, that is the address of your router,
not the one your computer has inside the network. Many home connections get a new address from
time to time. If yours does, use a dynamic DNS service or ask your internet provider for a fixed
address.

**The way to your computer.** HTTPS uses port 443, and port 80 is needed to get a certificate.
Both have to reach your computer:

- **Router:** if the computer is behind one, forward ports 80 and 443 to it.
- **Firewall:** allow incoming connections on ports 80 and 443, on the computer and anywhere
  else your network has a firewall. Some hosting companies have a separate one in their control
  panel.

**The web server.** Something on your computer has to answer on those ports and handle HTTPS.
Choose one:

| | Choose it when |
|---|---|
| **The included web server** (Caddy). It gets a certificate and renews it by itself. | Nothing else on this computer uses ports 80 and 443. This is the simplest way, and the steps below use it. |
| **Your own web server or tunnel**, such as nginx, Caddy, Apache or Cloudflare Tunnel. | You already run one, or you can't open ports. Set it up as in [Using your own web server](deploy/README.md#using-your-own-web-server). |
| **The included web server with a Cloudflare certificate.** | The name is behind Cloudflare's proxy (the orange cloud). Follow [the Cloudflare instructions](deploy/certs/README.md). |

### 3. Get CoActOS

```bash
git clone https://github.com/coactos/CoActOS-Sovereign.git
cd CoActOS-Sovereign/deploy
```

Every command from here on runs in this `deploy` folder.

### 4. Enter your name

```bash
cp .env.example .env
nano .env
```

Change the first setting to your name, without `https://`:

```bash
COACTOS_DOMAIN=coactos.example.com
```

Save with Ctrl+O and Enter, and leave with Ctrl+X. If you use the included web server, the other
settings can stay as they are. Passwords and keys are made for you the first time it starts.

### 5. Start it

```bash
docker compose up -d --build
```

The first time takes several minutes, because your computer builds CoActOS from the source code.
Then look at how it is doing:

```bash
docker compose ps
```

After about half a minute, `app` should say **healthy** and `caddy` should say **Up**. With your
own web server, only `app` is listed.

Now check it from outside your network. On your phone, turn off Wi-Fi and open
`https://coactos.example.com/healthz`. It should show a short line of text, without a security
warning. If it doesn't, see [If something goes wrong](#if-something-goes-wrong).

### 6. Set up your organization

1. Show your one-time setup code:

   ```bash
   docker compose logs app | grep "Setup code"
   ```

2. On your **phone**, open the CoActOS app and create your identity. Write down the 24 words it
   shows you. They are the only way to get your identity back if you lose the phone.
3. On a **computer**, open `https://coactos.example.com/setup`. Enter the setup code and your
   organization's name. A QR code appears. It works for 15 minutes.
4. On your **phone**, open **Settings → Scan a code** and scan it. Enter the name you want to
   use, and choose **Set up and become admin**.

You are now the organization's first admin. The setup code works only once.

To use CoActOS on a computer, open `https://coactos.example.com` there and scan the code it
shows with your phone. To bring people in, choose **Make an invitation** on your
organization's page.

## Set up backups

Do this before people start using it. If the computer breaks and there is no backup, everything
the organization has is gone.

```bash
./offsite-setup.sh              # on a Mac or Windows
sudo ./offsite-setup.sh         # on Linux
```

It asks where the backups should go, makes the first one, and then makes an encrypted backup
every night. [The backup guide](deploy/BACKUPS.md) helps you choose a place, and explains how
to get a backup back.

Keep the private key it gives you in a password manager. Without it, nobody can open the
backups.

## Update it

In the `deploy` folder:

```bash
./backup.sh
git pull
docker compose up -d --build
```

CoActOS is away for a minute or so while it restarts. Your data stays where it is.

`backup.sh` saves a copy in `deploy/backups/`. That copy is **not encrypted** and contains the
organization's keys, so delete old ones once you know the update works.

## Everyday commands

Run these in the `deploy` folder.

| To | Run |
|---|---|
| See whether it is running | `docker compose ps` |
| Read its messages | `docker compose logs app` |
| Stop it | `docker compose stop` |
| Start it again | `docker compose start` |
| Apply a change in `.env` | `docker compose up -d` |

It starts by itself whenever Docker starts.

> **`docker compose down -v` deletes everything**, including the organization's identity and
> keys. Use it only if you want to start over from nothing.

## If something goes wrong

**Nobody can reach it, or the browser says the site isn't secure.** Without a way in from the
internet, the included web server can't get a certificate either. Check these in order:

- The name points at your network's public address. `nslookup coactos.example.com` shows
  where it points.
- Your router forwards ports 80 and 443 to this computer, and no firewall blocks them.
- This computer is awake, and Docker is running.
- Cloudflare's proxy (the orange cloud) is off for this name, unless you use a
  [Cloudflare certificate](deploy/certs/README.md).
- Your internet provider lets you receive connections. Some block these ports or share one
  address between customers. A tunnel gets around both.

`docker compose logs caddy` shows why there is no certificate. After fixing the cause, run
`docker compose restart caddy`.

**It works from outside, but not from the same network.** Some routers can't send you back to
your own address. Look for "NAT loopback" or "hairpin NAT" in the router's settings, or make the
name point at the computer's local address inside your network.

**You opened it by its IP address.** That doesn't work. Use the name.

**`docker compose ps` doesn't list `caddy`, and you don't use your own web server.** The line `COMPOSE_PROFILES=standalone` is missing
from `.env`. Add it, and run `docker compose up -d`.

**Port 80 or 443 is already in use.** Another web server is running on this computer. Let
it [serve CoActOS too](deploy/README.md#using-your-own-web-server), or stop it.

**`app` doesn't become healthy.** Look for the reason in `docker compose logs app`.

**The setup page says the organization is already set up.** Someone has used the setup code. If
that wasn't you, and nothing in it is worth keeping, run `docker compose down -v` and
start again from step 5.

## More guides

- [Running CoActOS](deploy/README.md): what runs, your own web server, restoring, the AI assistant and
  security
- [Backups](deploy/BACKUPS.md)
- [Using a Cloudflare certificate](deploy/certs/README.md)
- [Developing CoActOS](DEVELOPMENT.md): the source code, running it locally, and tests

## License

CoActOS Sovereign is available under the [AGPL 3.0](LICENSE), or under a
[commercial license](COMMERCIAL-LICENSE.md). You are welcome to read, check and host the code.
It has one maintainer and doesn't accept code contributions, as
[CONTRIBUTING.md](CONTRIBUTING.md) explains.

Identities and membership credentials use parts of the open source
[P2P Trust Stack](https://www.npmjs.com/package/@p2p-trust-stack/core).
