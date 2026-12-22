# pi-later

A branch-local list of prompts to run when you're ready. Saving a prompt never
starts a turn.

## Installation

Install the latest source directly from GitHub:

```bash
pi install git:github.com/amnn/pi-later
```

To install from a local checkout:

```bash
git clone https://github.com/amnn/pi-later.git
cd pi-later
pnpm install
pi install .
```

Confirm the installation with `pi list`. After installing an update or changing
a local checkout, run `/reload` in Pi or restart it.

## Usage

Add messages to the queue using `/later`. They are stored in Pi's session tree,
so they persist between runs.

```text
/later Check startup time on a cold cache
/later Review the migration plan
```

When Pi settles and the editor is empty, a widget previews the next prompt:

```text
 later: Check startup time on a cold cache
 /next run · /later browse · +1 more
```

The preview truncates long prompts to 100 columns with an ellipsis. Loading a
prompt puts the full text in the editor and changes the widget to **later:
sending · esc cancel**.

`/next` loads the first queued prompt into the editor. You can revise the draft
before sending it, or hit `esc` to cancel.

Edits to the draft are written back to the queue upon submission, so that they
are preserved even if the message is cancelled while it is in flight (aborted
or modified while in the steering or follow-up queues).

Edits are also preserved in the editor after cancelation, in case you wish to
send the edited message without disturbing the later queue. Cancelling without
editing will otherwise clear the editor. In either case, the draft will be put
back into the queue.

A `/next` message may be sent as a follow-up or steer if Pi is busy when it is
submitted. Repeated calls to `/next` will skip over messages that have been
sent in this way, allowing you to schedule multiple follow-ups.

If you restore steering or follow-up messages to the editor and send them
together, Later recognizes pending prompts that occupy one or more complete
lines. Longer matches take precedence. Each occurrence clears at most one
topic, so sending a prompt once won't clear two identical entries.

Use `/later` to choose a different prompt. To change the saved copy without
submitting it, use E in the picker.

| Key                        | Action                                         |
| -------------------------- | ---------------------------------------------- |
| ↑ / ↓ or k / j             | Select                                         |
| Shift+↑ / Shift+↓ or K / J | Move the selected topic                        |
| E                          | Edit the saved prompt, then return to the list |
| Enter                      | Load the selection into the editor             |
| Backspace                  | Discard the selection without confirmation     |
| Esc                        | Close the list                                 |

## Alternatives

- [@derogab/pi-later](https://github.com/derogab/agent-kit/tree/master/plugins/later)
  is a similar extension that offers a different UX:
  - Sending a message queued for later always requires selecting it from a list
    and confirming the send (no `/next` command to send the next queued
    message).
  - The message is immediately sent without an opportunity to edit it.
  - The picker lets you send or remove messages, but not edit or reorder them.
  - When Pi is idle, it doesn't show the next queued message or how many more
    are waiting.
  - The message is altered to include a hidden UUID to help detect it being
    sent and removing it from the queue.

## Development

Use Node.js 22.19+ and pnpm. Run `pnpm install --frozen-lockfile` and
`pnpm check` for formatting, type checking, tests, the Pi smoke test, and
audit. To try the package in isolation, run `pi --no-extensions -e .` here.
