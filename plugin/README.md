# Thirdstop TS-01

Claude asks before it acts. The exact action shows on an approval screen in your browser, and Claude waits until you press approve or deny.

This is a preview of [TS-01](https://ts01.codesavory.dev), a small e-ink desk device we're building for people who work with AI agents. The device isn't on sale yet. The plugin works without it: a page in your browser stands in for the device.

## Try it

You need [Node.js](https://nodejs.org) 20 or later. Install it in Claude Code:

```
/plugin install thirdstop-ts01 --marketplace codesavory-dev/ts01-mcp
```

Then ask for something like:

- "Before you delete the build folder, ask me on the TS-01 and wait for my decision."
- "Write the release commit, but get my OK on the deck before you push it."
- "Clean up my old git branches. Ask on the TS-01 before each delete."

What happens:

1. Claude files the request and gives you a link to the screen, usually `http://127.0.0.1:8788`.
2. You read the exact command there.
3. Press the red edge to approve, or "Swipe away" to deny.
4. Claude sees your decision and carries on, or stops.

## What's inside

| Part | What it does |
|---|---|
| Skill `ask-on-deck` | Tells Claude when to ask, what to show and what each answer means |
| Tool `request_approval` | Puts an action on the screen. It runs nothing |
| Tool `get_decision` | Reads your answer |
| Tool `list_pending` | Lists what's still waiting |
| Tool `cancel_request` | Takes a request off the screen |

No tool can approve a request.

## The gate

The skill above asks Claude to check with you. The gate does not rely on Claude: in the projects you choose, a hook holds the risky tool calls until you approve them in your inbox. It never touches your other projects.

1. In your own terminal, go to the project's folder and run `node <plugin folder>/hooks/pair.mjs`. The first time, open the link it prints, sign in with Google and press Pair. To cover another project, run it again in that folder.
2. On your phone, open https://ts01-mcp.codesavory.dev/inbox, sign in with the same Google account and press Turn on alerts. On iPhone and iPad, first tap Share, then Add to Home Screen, and open it from there.
3. Work as usual. When an action is held, your phone gets an alert. Open it to see the exact command. Approve or deny.

Held by default: deletes (`rm -rf`, `git clean -f`), force pushes and hard resets, deploys and publishes, dropping database tables, and connected tools that send, pay, delete or merge. Everything else passes untouched.

Your own rules go in `~/.claude/ts01-gate.json`:

```json
{
  "mode": "rules",
  "hold": [{ "tool": "Bash", "match": "\\bmake\\s+release\\b", "why": "Cuts a release" }],
  "allow": [{ "tool": "Bash", "match": "wrangler deploy --dry-run" }],
  "timeout_s": 900
}
```

`"mode": "strict"` holds every action that is not read-only.

| Command, in a project's folder | What it does |
|---|---|
| `pair.mjs` | Turns the gate on for this project |
| `pair.mjs --off` | Turns it off for this project |
| `pair.mjs --status` | Shows the pairing and the covered projects |
| `pair.mjs --remove` | Unpairs the computer and forgets the projects |

Installing the plugin changes nothing by itself, also when you install it for your whole account. A session is covered when it was started in a covered project or runs a command there, so changing directory does not leave the gate. In a covered project it fails closed: denied, no answer in 15 minutes, no network, a pairing you removed on the inbox page, or a broken rules file all mean the action does not run. To stop using the gate: `node <plugin folder>/hooks/pair.mjs --remove`, then disable the plugin.

What it can't do: it doesn't watch sessions in other projects, so one of those could change the gate's files. Rules match the text of a command, so a delete hidden inside a script passes unless you use strict mode. And it can't make you read before you press.

## What it runs and where your data goes

- The plugin starts one local Node.js program from this folder. It has no dependencies and downloads nothing.
- The first request opens the screen on `127.0.0.1`, which only your own computer can reach. If port 8788 is busy, it uses a free one. It closes when Claude Code closes.
- Requests stay in memory and are gone when the program stops. Nothing is written to disk or sent to us or anyone else. No account, no tracking.
- As with any tool, Claude itself sees the requests it files and your answers.

The gate is the one part that talks to a server. For a held action it sends the tool's name, its exact input, the folder name and a hash of those to the TS-01 connector, so your inbox can show it. The hook reaches the connector at its `workers.dev` address (set in `hooks/gate.mjs`), because the main domain only lets browsers through. It is the same service as ts01-mcp.codesavory.dev. An alert to your phone carries no text, only that something waits. The text is deleted when you answer. Your pair key stays in your system keychain. See the [privacy page](https://ts01-mcp.codesavory.dev/privacy).

## Limits

- It's a check on top of Claude's own permission prompts, not a replacement. Claude is told to wait for your answer, but the plugin can't block a command by itself.
- Another program on your computer could press the browser screen. On the device, approval will need your fingerprint.

## If something goes wrong

| Problem | Fix |
|---|---|
| The tools don't show up | Run `node --version`. It needs to be 20 or later. Then restart Claude Code |
| The link doesn't open | The screen starts with the first request. Use the link from the latest one, since the port can change |
| A request says `expired` | Requests last 15 minutes unless you ask for longer. Tell Claude to ask again |

## Help

Email support@codesavory.dev or open an issue at [codesavory-dev/ts01-mcp](https://github.com/codesavory-dev/ts01-mcp/issues).

Apache-2.0. See LICENSE.
