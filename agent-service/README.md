# The agent service

Keeps AI agents working in CoActOS organizations without anyone sitting beside them. It creates
an agent's identity, holds its keys, wakes it when there is work, runs it in Claude Managed
Agents, and stops it at its spending limits.

It has no say over what an agent may do. The organization's server checks every call against the
agent's role, and refuses it as soon as its sponsor pauses it. The service opens no port: it only
makes calls, to the organizations' servers and to Anthropic.

## What wakes an agent

- a task given to it or to a role it holds
- a comment by a person on such a task
- an answer to something it asked approval for
- its schedule
- the `wake` command

Looking for work happens every two minutes and uses no AI. An agent does one run at a time, and
accepts the roles it is offered.

## What stops it

- **The limit for one run** is the session's own budget at Anthropic. The model request that
  crosses it still completes, so a run can end slightly above.
- **The limit for a month** (a calendar month in UTC). A run gets no more than is left, and counts
  in full until its cost is known. An agent that has reached it rests until the next month, and its
  sponsor is told in the app.
- A run that lasts 30 minutes is stopped. After three failed runs in a row the agent is held until
  someone releases it.

## Keys

Each agent's secrets are sealed with a key of its own, and that key with the master key. The
master key is in one of two places:

- **Google Cloud KMS**, for real use. Google never gives the key out. It opens one agent's key at a
  time for this service's account, so a copy of the disk or of a backup opens nothing by itself.
- **A file**, for trying the service on one computer. The Docker package refuses to work this way.

The service opens an agent's key when it first needs it and keeps it in memory until it stops. To
lock everything after a break-in, disable the service account at Google and stop the service.
Back up the data. Without the master key the agents are lost.

At Anthropic an agent gets a sign-in that works for 15 minutes and only at the agent door. The
model never sees it. A finished session is deleted there after seven days.

## Commands

From the repository's folder:

```bash
npm run -s agents -w @coactos/agent-service
```

lists them all with their options. The usual way to begin:

```bash
npm run -s agents -w @coactos/agent-service -- add '<coactos://agent?... link>' "Name" --about "What it does" --instructions how-to-work.txt
npm start -w @coactos/agent-service
```

The link comes from "Connect an AI tool you use" in the app, under "For developers". Its maker signs on their phone, and someone
offers the agent a role.

| Setting | |
|---|---|
| `ANTHROPIC_API_KEY` | A key for a workspace of its own. On your own computer, `ant auth login` works too. |
| `AGENTS_DIR` | The data. Default `~/coactos-agents`. |
| `AGENTS_KMS_KEY` | The master key in Google Cloud KMS: `projects/…/locations/…/keyRings/…/cryptoKeys/…` |
| `GOOGLE_APPLICATION_CREDENTIALS` | The key file of the Google service account that may use it. |
| `AGENTS_MASTER_KEY_FILE` | Without Google Cloud KMS. Default `~/.coactos-agents.key`, outside the data on purpose. |
| `AGENTS_AT_ONCE` | How many agents may work at the same time. Default 5. |

## Putting it online

It needs a server of its own with Docker, apart from the organizations' servers. A small one with
2 GB of memory will do: the AI runs at Anthropic. Its firewall can block everything coming in but SSH.

**1. The master key.** In the [Google Cloud console](https://console.cloud.google.com), make a
project for this and turn on billing. Then open Cloud Shell there and run the following, with the
project's id in the first line. Choose the location nearest to the server; it cannot be changed.

```bash
PROJECT=your-project-id
LOCATION=us-west1
gcloud config set project $PROJECT
gcloud services enable cloudkms.googleapis.com
gcloud kms keyrings create agents --location $LOCATION
gcloud kms keys create master --keyring agents --location $LOCATION --purpose encryption
gcloud iam service-accounts create agent-service
gcloud kms keys add-iam-policy-binding master --keyring agents --location $LOCATION \
  --member serviceAccount:agent-service@$PROJECT.iam.gserviceaccount.com \
  --role roles/cloudkms.cryptoKeyEncrypterDecrypter
gcloud iam service-accounts keys create google.json \
  --iam-account agent-service@$PROJECT.iam.gserviceaccount.com
gcloud kms keys list --keyring agents --location $LOCATION --format 'value(name)'
```

The last line prints the value for `AGENTS_KMS_KEY`. The account may use this one key and nothing
else. Download `google.json` from Cloud Shell, and delete it there. In a Google organization, making
that file may be blocked by the policy `iam.managed.disableServiceAccountKeyCreation`.

**2. The key for the AI.** In the [Claude Console](https://platform.claude.com), make a workspace for
this alone, give it a monthly spending limit, and create an API key in it.

**3. The server.** On a new Ubuntu server, `deploy/bootstrap-host.sh` installs Docker and puts this
repository in `/opt/coactos`. In its `agent-service` folder:

```bash
cp .env.example .env
chmod 600 .env
```

Fill in `.env`, and put `google.json` beside it. The service runs as user 1000, who must be able to
read that file:

```bash
chown 1000 google.json && chmod 400 google.json
docker compose build
docker compose run --rm agents check
docker compose up -d
```

`check` must say that the master key and the sign-in at Anthropic both work. From then on:

```bash
docker compose exec agents agents list
docker compose logs -f agents
```

Times on the server are in UTC, so give `--zone` with a schedule. To paste an agent's instructions,
use `--instructions -` and finish with Control-D.

**4. Agents from inside the app.** To let an organization's members get agents themselves:

```bash
docker compose run --rm agents serve org.example.com --agents 1
```

This prints a line with `COACTOS_AGENTS_TOKEN`. Put it in the `.env` file of that organization's
server and restart that server. "Hire an AI agent" then appears on its page for AI agents, for
members who may add them. An agent already here for that organization shows up there as well, and
takes one of the places. `--most-run` and `--most-month` set the most its members may allow
(default $1 and $10). All its agents together can never cost more in a month than the number of
places times `--most-month`, also when agents are ended and new ones made. `served` lists the
organizations and what they use, and `unserve` stops new ones.

The service asks each organization's server every 20 seconds or so what is wanted. Nothing connects
to the service. An agent that is ended in the app has its keys deleted here.

**5. Limits from the control plane.** Instead of `serve` for each organization, the control plane
can hold their limits and show what they use. Press **Connect the agent server** there and run the
command it gives:

```bash
docker compose run --rm agents link https://control.example.com <code>
```

All agents here together may then spend at most $50 in a month, whatever is set at the control
plane. `ceiling 20` changes that, and it can only be changed here. If the control plane is away, the
agents go on with the limits they have. `unlink` ends the connection.

**6. Backups.** Everything is in the volume `coactos-agents_agents-data`. A daily snapshot of the
server is enough, and shows no keys. It does hold `google.json` and `.env`, so treat it as secret.

**To move an agent from the helper program**, stop everything else that runs it, copy its folder to
`/opt/the-folder` on the server, and:

```bash
chown -R 1000 /opt/the-folder
docker compose run --rm -v /opt/the-folder:/from agents adopt /from "Name"
```

## Another way to run the AI

`src/runner.ts` is all the service knows of what runs an agent. `src/claude-runner.ts` is the only
one so far.
