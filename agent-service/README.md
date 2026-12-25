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
master key is in a file here, which is for trying the service on one computer. **For real use it
belongs in a key service on another machine** (`MasterKey` in `src/keys.ts`); that is not built yet.
Back up the data folder and the master key separately. Without the master key the agents are lost.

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

The link comes from "Add an AI agent" in the app. Its maker signs on their phone, and someone
offers the agent a role.

| Setting | |
|---|---|
| `ANTHROPIC_API_KEY` | A key for a workspace of its own. On your own computer, `ant auth login` works too. |
| `AGENTS_DIR` | The data. Default `~/coactos-agents`. |
| `AGENTS_MASTER_KEY_FILE` | Default `~/.coactos-agents.key`, outside the data on purpose. |
| `AGENTS_AT_ONCE` | How many agents may work at the same time. Default 5. |

## Another way to run the AI

`src/runner.ts` is all the service knows of what runs an agent. `src/claude-runner.ts` is the only
one so far.
