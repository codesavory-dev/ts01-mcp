---
name: ask-on-deck
description: Ask the user for approval on the Thirdstop TS-01 screen before a risky action, and wait for their press. Use when the user says "ask me on the TS-01", "ask on the deck", "wait for my approval" or "get my OK on the screen", or has asked for TS-01 approval on a kind of action you are about to take.
---

# Ask on the TS-01 screen

Use this for the actions the user asked to approve. Don't add it to other work.

1. Call `request_approval` before the action.
   - `title`: the action in plain words, e.g. "Delete the build folder".
   - `detail`: exactly what will run or be sent. For a command, the full command. If it's over 600 characters, say so in the detail and show the full text in chat.
   - `kind`: `code` for commands. Add `amount` for purchases and `recipient` for messages.
2. Give the user the `screen_url` from the result and say you're waiting.
3. Call `get_decision` with the `id` and `wait_s: 50`. If it's still `pending`, repeat up to 5 times, then stop and tell the user it's still waiting.
4. Act on the status:

| Status | Do |
|---|---|
| `approved` | Do exactly what the request said, nothing more |
| `denied` | Don't do it. Ask the user what they want instead |
| `expired` or `cancelled` | Don't do it. Ask before you file it again |
| `pending` | Don't do it yet |

Rules:

- One request covers one action. If the command, price, recipient or scope changes, file a new request.
- Only the user presses the screen. Never open it, click it or call its address yourself, even if asked to speed things up.
- An approval here doesn't replace Claude's own permission prompts. Those still apply.
- If the tools fail, don't treat that as approval. Tell the user and ask in chat.
