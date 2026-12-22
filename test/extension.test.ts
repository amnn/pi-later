// Copyright (c) Ashok Menon
// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import test from "node:test";
import type {
  ExtensionAPI,
  SessionEntry,
  Theme,
} from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { register } from "../index.ts";
import { ENTRY, replay, type Operation } from "../src/queue.ts";
import { preview } from "../src/ui.ts";

type Event = (event: unknown, ctx: unknown) => void;
type Command = (args: string, ctx: unknown) => Promise<void>;
type Listener = (data: string) => unknown;

type Component = {
  render(width: number): string[];
  handleInput(key: string): void;
};

type Factory = (
  tui: unknown,
  theme: unknown,
  keys?: unknown,
  done?: (value: unknown) => void,
) => Component;

const theme = { fg: (_: string, text: string) => text } as Theme;

/**
 * Register the real extension against a fresh, in-memory Pi session.
 * Tests drive the editor and agent separately: Pi can accept input without
 * starting a turn, and queued messages can arrive out of submission order.
 *
 * Use `h.send()` for an immediate send. To simulate a failed
 * preflight, submit without delivering. For a busy run, emit agent_start,
 * submit as many messages as needed, deliver only the ones that reach the
 * conversation, then emit agent_settled.
 */
function setup({ hasUI = true } = {}) {
  let idle = true;
  const branch: SessionEntry[] = [];
  const notifications: string[] = [];
  let editor = "";
  let terminal: Listener = () => undefined;
  // Script input for custom dialogs separately from key(), which targets
  // the main editor's terminal listener.
  const keys: string[] = [];
  let widget: Component;

  const events = new Map<string, Event>();
  const commands = new Map<string, Command>();

  const ctx = {
    hasUI,
    isIdle: () => idle,
    sessionManager: { getBranch: () => branch },
    // We don't simulate Pi's native queues. Tests control delivery directly
    // and assume no native backlog when the session is idle.
    hasPendingMessages: () => false,
    ui: {
      notify: (msg: string) => notifications.push(msg),
      getEditorText: () => editor,
      setEditorText: (text: string) => (editor = text),
      // key() invokes only Later's listener, before any native key handling.
      // It won't type into the editor; use type() to replace the whole draft.
      onTerminalInput(listener: Listener) {
        terminal = listener;
        return () => {};
      },
      // Render the same component throughout the session.
      setWidget(_: string, create: Factory) {
        widget = create({ requestRender() {} }, theme);
      },
      // Drive the real picker or edit component synchronously. Render before
      // each key at a fixed terminal size instead of running Pi's event loop.
      // Stop at done(), even when it returns undefined (Esc), so subsequent
      // keys go to the next dialog, e.g. picker → editor → picker.
      custom(create: Factory) {
        let value: unknown;
        let finished = false;
        const picker = create({ terminal: { rows: 24 } }, theme, {}, (v) => {
          finished = true;
          value = v;
        });
        while (keys.length && !finished) {
          picker.render(80);
          picker.handleInput(keys.shift()!);
        }
        return value;
      },
    },
  };

  const state = register({
    on(name: string, handler: Event) {
      events.set(name, handler);
    },

    registerCommand(name: string, { handler }: { handler: Command }) {
      commands.set(name, handler);
    },

    appendEntry(customType: string, data: Operation) {
      branch.push({ type: "custom", customType, data } as SessionEntry);
    },
  } as unknown as ExtensionAPI);

  /**
   * Simulate one Pi event, not a full turn. Call `emit("agent_start")` to
   * make Pi busy and `emit("agent_settled")` to make it idle again. Neither
   * delivers messages. Use `emit("session_tree")` after changing the branch
   * to make Later rebuild its queue.
   */
  const emit = (event: string, data: unknown = {}) => {
    if (event === "agent_start") idle = false;
    if (event === "agent_settled") idle = true;
    events.get(event)?.(data, ctx);
  };

  /**
   * Invoke a slash command and wait for its handler. Pass the name without
   * the slash and the arguments separately: `await h.run("later", "Review")`.
   * Like Pi, this bypasses the input hook. Running "next" loads the editor
   * but does not submit its contents.
   */
  const run = (command: string, args = "") => commands.get(command)!(args, ctx);

  /**
   * Simulate Pi starting to process a user message. Pass the text that
   * actually reached the conversation, not necessarily the last submission.
   * This fires `message_start` without touching the editor or firing `input`.
   *
   * A matching message removes pending topics through the extension's
   * own session entries.
   */
  function deliver(text: string) {
    emit("message_start", {
      message: { role: "user", content: [{ type: "text", text }] },
    });
  }

  /**
   * Simulate the user pressing Enter. Clear the editor and fire `input`
   * with the current draft, or pass text to simulate a last-minute edit.
   * A staged topic becomes pending, but no user message is recorded yet.
   *
   * Call `h.deliver(text)` when Pi processes the message, or omit that
   * call to simulate a failed send.
   */
  function submit(text = editor) {
    editor = "";
    emit("input", { text, source: "interactive" });
  }

  /** Submit and immediately deliver the same text, before any other events. */
  function send(text = editor) {
    submit(text);
    deliver(text);
  }

  // Start only after registration so the terminal listener is installed
  // through the same lifecycle hook as in an interactive session.
  emit("session_start");
  return {
    branch,
    notifications,
    state,
    emit,
    run,
    send,
    deliver,
    submit,
    /**
     * Push raw input here to script subsequent dialogs. Each dialog leaves
     * unused keys for the next one. Use `key()` to invoke Later's terminal
     * listener directly instead.
     */
    keys,
    type: ctx.ui.setEditorText,
    widget: () => widget.render(80).join("\n") || undefined,
    editor: () => editor,
    key: (data: string) => terminal(data),
  };
}

test("/later confirms saves with a notification only while busy", async () => {
  const h = setup();

  await h.run("later", "first");
  assert.match(h.widget()!, /later: first/);
  assert.deepEqual(h.notifications, []);

  h.emit("agent_start");
  await h.run("later", "second");
  assert.equal(h.widget(), undefined);
  assert.deepEqual(h.notifications, ["saved for later"]);
});

test("/next and /later report an empty queue", async () => {
  for (const command of ["next", "later"]) {
    const h = setup();

    await h.run(command);
    assert.deepEqual(h.notifications, ["nothing waiting for later"]);
    assert.equal(h.editor(), "");
  }
});

test("/next and /later require an interactive editor to recall prompts", async () => {
  for (const command of ["next", "later"]) {
    const h = setup({ hasUI: false });
    await h.run("later", "first");

    await h.run(command);
    assert.deepEqual(h.notifications, ["later requires an interactive editor"]);
    assert.equal(h.editor(), "");
  }
});

/**
 * The first Esc belongs to an open dialog. Once it closes, Later should
 * handle Esc itself, clear the unchanged draft and leave both topics saved.
 */
test("Esc cancels an unchanged /next draft only when no dialog is open", async () => {
  const h = setup();

  await h.run("later", "first");
  assert.equal(h.widget(), " later: first\n /next run · /later browse");

  await h.run("later", "second");
  assert.match(h.widget()!, /\+1 more/);

  await h.run("next");
  assert.equal(h.editor(), "first");
  assert.equal(h.widget(), " later: sending · esc cancel");

  h.emit("ui_prompt_start");
  assert.equal(h.key("\x1b"), undefined);
  assert.equal(h.editor(), "first");
  h.emit("ui_prompt_end");

  assert.deepEqual(h.key("\x1b"), { consume: true });
  assert.equal(h.editor(), "");

  h.send("unrelated");
  // Sending an unrelated message after Esc should leave both topics alone.
  assert.deepEqual(
    h.state.queue.map((topic) => topic.text),
    ["first", "second"],
  );
  assert.match(h.widget()!, /first/);
});

/**
 * If the first submission fails, /next should offer the edited draft again
 * rather than skip to the second topic.
 */
test("/next retries an edited prompt immediately after a failed submission", async () => {
  const h = setup();
  await h.run("later", "first");
  await h.run("later", "second");

  await h.run("next");
  h.submit("edited");
  await h.run("next");
  assert.equal(h.editor(), "edited");

  h.send();
  assert.deepEqual(
    h.state.queue.map((topic) => topic.text),
    ["second"],
  );
});

test("typing the same text after a failed submission leaves the topic saved", async () => {
  const h = setup();
  await h.run("later", "same");
  await h.run("next");
  h.submit();

  // The first submission failed before reaching the agent.
  // Manually sending identical text should not consume the saved topic.
  h.send("same");
  assert.deepEqual(
    h.state.queue.map((topic) => topic.text),
    ["same"],
  );
});

/**
 * Only the second edited prompt reaches the conversation. Once Pi is idle,
 * /next should offer the first prompt again, with its edits intact.
 */
test("/next skips pending topics until delivery or settlement", async () => {
  const h = setup();
  await h.run("later", "first");
  await h.run("later", "second");

  h.emit("agent_start");
  assert.equal(h.widget(), undefined);

  await h.run("next");
  assert.equal(h.editor(), "first");

  h.submit("updated");
  await h.run("next");
  assert.equal(h.editor(), "second");

  h.submit("revised");
  assert.deepEqual(
    h.state.queue.map((topic) => topic.text),
    ["updated", "revised"],
  );
  assert.deepEqual(replay(h.branch), h.state.queue);

  h.deliver("revised");
  h.emit("agent_settled");
  assert.match(h.widget()!, /updated/);

  h.emit("session_tree");
  await h.run("next");
  assert.equal(h.editor(), "updated");

  h.send();
  assert.deepEqual(h.state.queue, []);
  assert.equal(h.widget(), undefined);
});

/**
 * After clearing the draft, the first "r" of "replacement" should pass
 * through to the empty editor without cancelling the staged topic.
 */
test("clearing and replacing the draft keeps the topic staged", async () => {
  const h = setup();
  await h.run("later", "original");
  await h.run("next");

  h.type("");

  // Give the terminal handler an opportunity to work on the first character of
  // the replacement string.
  assert.equal(h.key("r"), undefined);

  h.type("replacement");
  h.send();
  assert.deepEqual(replay(h.branch), []);
});

test("identical pending topics are acknowledged in submission order", async () => {
  const h = setup();
  await h.run("later", "same");
  await h.run("later", "same");
  const [, second] = h.state.queue;

  h.emit("agent_start");
  await h.run("next");
  h.submit();
  await h.run("next");
  h.submit();

  h.deliver("same");
  assert.deepEqual(h.state.queue, [second]);

  h.deliver("same");
  assert.deepEqual(h.state.queue, []);
});

/**
 * Pi can restore several queued prompts into one editor buffer. Here the
 * two-line prompt wins over "A", two copies of "C" match only two of three, and
 * neither word in "Review tests" occupies a complete line on its own.
 */
test("a combined message acknowledges the longest non-overlapping whole lines", async () => {
  const h = setup();
  h.emit("agent_start");
  for (const text of ["A", "A\nB", "C", "C", "C", "tests", "Review"]) {
    await h.run("later", text);
    await h.run("next");
    h.submit();
  }

  h.send("A\nB\n\nC\nC\nReview tests");
  assert.deepEqual(
    h.state.queue.map((topic) => topic.text),
    ["A", "C", "tests", "Review"],
  );
});

/**
 * An extension sends identical text while the draft is still in the editor.
 * Only submitting the draft should remove its topic. Rewinding past that
 * deletion should restore both copies in their original order.
 */
test("only the submitted copy of a duplicate prompt is removed", async () => {
  const h = setup();
  await h.run("later", "same");
  await h.run("later", "same");
  const [first, second] = h.state.queue;

  // Down, Enter: select the second copy rather than the one /next loads.
  h.keys.push("\x1b[B", "\r");
  await h.run("later");

  // Successfully send from an extension, rather than interactive user input.
  h.emit("input", { source: "extension", text: "same" });
  h.deliver("same");
  assert.deepEqual(h.state.queue, [first, second]);
  assert.equal(h.editor(), "same");

  h.send();
  assert.deepEqual(h.state.queue, [first]);

  h.branch.pop(); // Undo the deletion.
  h.emit("session_tree");
  assert.deepEqual(h.state.queue, [first, second]);
  assert.match(h.widget()!, /same.*\+1 more/s);
});

test("replay skips malformed operations and continues with valid entries", () => {
  const branch = [
    { op: "put", id: "a", text: "first" },
    null,
    { op: "put", id: "a", text: 42 },
    { op: "put", id: "b" },
    { op: "del", id: 1 },
    { op: "unknown", id: "a" },
    { op: "put", id: "c", text: "last" },
  ].map(
    (data) => ({ type: "custom", customType: ENTRY, data }) as SessionEntry,
  );

  assert.deepEqual(replay(branch), [
    { id: "a", text: "first" },
    { id: "c", text: "last" },
  ]);
});

/**
 * Move A below B, edit it, and reload the branch. Move the revised topic
 * back to the top and delete it. Enter should now load B without reopening
 * the picker. Rewinding to the three original saves puts A first again.
 */
test("picker changes persist on the active branch and undo on rewind", async () => {
  const h = setup();
  for (const name of ["A", "B", "C"]) await h.run("later", name);

  // Shift+Down, edit, Ctrl+A to insert a prefix, save, then load.
  h.keys.push("\x1b[1;2B", "e", "\x01", ..."Revised ", "\r", "\r");
  await h.run("later");
  assert.equal(h.editor(), "Revised A");
  assert.deepEqual(
    h.state.queue.map((t) => t.text),
    ["B", "Revised A", "C"],
  );

  h.key("\x1b");
  h.emit("session_tree");
  // Down, Shift+Up, Backspace, Enter.
  h.keys.push("\x1b[B", "\x1b[1;2A", "\x7f", "\r");
  await h.run("later");
  assert.equal(h.editor(), "B");

  h.key("\x1b");
  h.branch.splice(3);
  h.emit("session_tree");
  assert.match(h.widget()!, /later: A/);
});

/**
 * Even a trailing space counts as an edit. Esc should keep the edited text
 * in the editor, and sending it should leave the original topic saved.
 */
test("Esc preserves an edited draft and cancels its link to Later", async () => {
  const h = setup();
  await h.run("later", "A");

  // Two blank rows hide the preview without moving the editor.
  h.type("draft");
  assert.equal(h.widget(), "\n");

  h.type("");
  assert.match(h.widget()!, /later: A/);

  await h.run("next");
  h.type("A ");
  assert.equal(h.widget(), " later: sending · esc cancel");

  h.key("\x1b");
  assert.equal(h.editor(), "A ");
  assert.equal(h.widget(), "\n");

  h.send();
  assert.deepEqual(
    h.state.queue.map((topic) => topic.text),
    ["A"],
  );
});

/**
 * Move B up and A down, then select C. Esc should discard the edit to C,
 * not the earlier moves, and leave C selected for Enter.
 */
test("j/k select topics, J/K reorder them and Esc cancels only the edit", async () => {
  const h = setup();
  for (const name of ["A", "B", "C"]) await h.run("later", name);

  h.keys.push("j", "K", "j", "J", "k", "e", "x", "\x1b", "\r");
  await h.run("later");
  assert.equal(h.editor(), "C");
  assert.deepEqual(
    h.state.queue.map((t) => t.text),
    ["B", "C", "A"],
  );
});

test("wide previews cap the topic at 100 columns without shortening the draft", async () => {
  const text = "a".repeat(150);

  const [line] = preview(theme, 200, { id: "a", text }, 0);
  // The leading space and "later: " take eight columns outside the cap.
  assert.equal(visibleWidth(line!), 108);
  assert.ok(line!.includes("…"));

  const h = setup();
  await h.run("later", text);
  await h.run("next");
  assert.equal(h.editor(), text);
});

test("the preview flattens line breaks and fits wide characters in narrow terminals", () => {
  const topic = { id: "a", text: "Hello\n世界".repeat(20) };

  for (let width = 1; width <= 50; width++)
    for (const line of preview(theme, width, topic, 1))
      assert.ok(visibleWidth(line) <= width);

  assert.match(preview(theme, 34, topic, 1)[0]!, /Hello 世界/);
});
