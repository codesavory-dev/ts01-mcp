# ts01-mcp

[![ts01-mcp MCP server](https://glama.ai/mcp/servers/codesavory-dev/ts01-mcp/badges/score.svg)](https://glama.ai/mcp/servers/codesavory-dev/ts01-mcp)

An MCP server that makes an AI agent ask before it acts. The agent files a request, the request shows on a [Thirdstop TS-01](https://ts01.codesavory.dev) e-ink deck, and nothing is approved until you press the deck's red edge with your fingerprint.

No deck yet? It ships with a screen simulator, so you can try the whole flow in a browser tab.

![TS-01 screen simulator](docs/simulator.png)

```
Claude Code ──MCP (stdio)──▶ ts01-mcp ──▶ TS-01 deck, or the simulator at http://127.0.0.1:8788
  request_approval                         you press: approve / swipe away: deny
  get_decision  ◀──────────────────────────
```

No MCP tool can approve. Only the deck (or the simulator) can.

## Try it in 3 steps

Needs Node 20+ and [Claude Code](https://docs.claude.com/en/docs/claude-code).

```bash
git clone https://github.com/codesavory-dev/ts01-mcp && cd ts01-mcp
npm install
claude mcp add ts01 -- node "$PWD/src/cli.js" --stdio
```

Then open http://127.0.0.1:8788 and ask Claude Code something like:

> Before you delete the build folder, ask me on the TS-01 and wait for my decision.

The request shows on the simulator screen. Press the red edge to approve, or "Swipe away" to deny. Claude Code sees the result through `get_decision`.

If port 8788 is taken, the server picks a free one and returns it to the agent as `screen_url`.

## Install as a Claude Code plugin

The [`plugin/`](plugin) folder packages the same tools with a skill that tells Claude when to ask. It has no dependencies.

```
/plugin install thirdstop-ts01 --marketplace codesavory-dev/ts01-mcp
```

## The gate (Claude Code)

The MCP tools let an agent ask. The plugin's gate makes it wait: a `PreToolUse` hook holds risky tool calls (deletes, force pushes, deploys, dropped tables, sends and payments through connected tools), shows the exact input in your inbox at https://ts01-mcp.codesavory.dev/inbox, sends your phone an alert, and lets the call run only after you approve that exact action there. It covers only the projects you turn it on for and never touches the others. In a covered project, denied, timed out or offline all mean the action does not run. Setup and rules are in [`plugin/README.md`](plugin/README.md#the-gate).

## Online version

[`online/`](online) is the same idea as a hosted connector: a Cloudflare Worker with Google sign-in. A request belongs to the Google account the agent is connected with. Only that account can see it or answer it, and its text is deleted once it is decided. There is no `list_pending` yet.

OAuth 2.1 comes from Cloudflare's [workers-oauth-provider](https://github.com/cloudflare/workers-oauth-provider). Google is asked for `openid` only, so no name or email. Locally, a stand-in for Google runs with the tests, so you need no Google setup.

```bash
npm run online        # http://127.0.0.1:8795
npm run test:online   # in another terminal
```

## Try it on Glama

The server is listed on [Glama](https://glama.ai/mcp/servers/codesavory-dev/ts01-mcp). There you can browse its tools, check its quality score, and test it online with the [MCP Inspector](https://glama.ai/mcp/inspector) before you install anything.

## Tools

| Tool | Read / Write | Input | Returns |
|---|---|---|---|
| `request_approval` | Write (shows on deck, runs nothing) | `title`, `detail?`, `kind?`, `amount?`, `recipient?`, `agent?`, `expires_in_s?` | request with `status: pending` (+ `screen_url` in simulator mode) |
| `get_decision` | Read | `id`, `wait_s?` | `pending`, `approved`, `denied`, `expired` or `cancelled` |
| `list_pending` | Read | none | `{count, items}` oldest first |
| `cancel_request` | Write | `id` | request, `cancelled` if it was pending |

`kind` is one of `email`, `message`, `purchase`, `booking`, `code`, `other`. Requests expire after 15 min by default (max 24 h). Requests are immutable: if the price, recipient or scope changes, the agent files a new one.

## Modes

| Mode | Command | Who decides |
|---|---|---|
| Local, simulator (default) | `node src/cli.js --stdio` | browser at `:8788` |
| Local, no simulator | `node src/cli.js --stdio --no-sim` | nobody yet (requests expire) |
| HTTP, real deck | `TS01_API_KEY=... TS01_DEVICE_TOKEN=... node src/cli.js --http` | deck polls `/device/pending`, posts `/device/decision` |
| HTTP + simulator | add `--sim` | browser at `:8788` |

Agents use `Authorization: Bearer $TS01_API_KEY`. The deck uses its own `TS01_DEVICE_TOKEN`, so an agent key can't press the button. Generate both yourself (for example `openssl rand -hex 32`) and keep them out of files.

`node src/sim.js [approve|deny <id>]` is a terminal stand-in for the deck in HTTP mode.

## Security notes

- The simulator listens on 127.0.0.1 only, checks the Host header and needs a custom header plus same origin, so other web pages can't press it.
- A local program with a shell could still call the simulator. It's a demo of the flow. On real hardware the fingerprint press is the boundary.
- Everything stays in memory on your machine. Nothing is sent to Thirdstop.

## Test

```bash
npm test
```

`plugin/server/queue.mjs` and `screen.mjs` are copies of the files in `src`. After changing those, copy them over. A test fails if they differ.

Covers the tool list and read/write hints, approve, deny, cancel, expiry, auth on both sides, bad input and the simulator's guards.

## License

Apache-2.0. See LICENSE. "TS-01" and "Thirdstop" are trademarks of Codesavory LLC and are not licensed.
