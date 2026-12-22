// Copyright (c) Ashok Menon
// SPDX-License-Identifier: Apache-2.0

import { randomUUID } from "node:crypto";
import { Key, matchesKey } from "@earendil-works/pi-tui";
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
  apply,
  ENTRY,
  replay,
  type Operation,
  type Queue,
  type Topic,
} from "./queue.ts";
import { editTopic, pick, preview, staging } from "./ui.ts";

/**
 * Pi can restore several queued prompts into one editor buffer. Match whole
 * lines, longest prompt first, so a shorter topic can't claim part of a
 * longer one. Stable sorting breaks ties in submission order.
 *
 * Pi doesn't tell extensions when a queued prompt is withdrawn. Until
 * settlement, any matching user message can acknowledge a pending topic.
 */
function matchingTopics(
  queue: Queue,
  pending: Set<string>,
  text: string,
): Topic[] {
  const ordered: Topic[] = [];
  for (const id of pending) {
    const topic = queue.find((item) => item.id === id);
    if (topic) ordered.push(topic);
  }

  // Try longer topics first, so that when one prompt contains another, we
  // don't incorrectly match against the shorter prompt first.
  ordered.sort((a, b) => b.text.length - a.text.length);

  const matches: Topic[] = [];
  const lines = text.split("\n");
  const used = new Set<number>();
  for (const topic of ordered) {
    if (!topic.text || topic.text.length > text.length) continue;
    const prompt = topic.text.split("\n");
    for (let s = 0; s + prompt.length <= lines.length; s++) {
      if (prompt.every((l, i) => !used.has(s + i) && lines[s + i] === l)) {
        matches.push(topic);
        for (let i = 0; i < prompt.length; i++) used.add(s + i);
        break;
      }
    }
  }
  return matches;
}

export default function later(pi: ExtensionAPI) {
  register(pi);
}

export function register(pi: ExtensionAPI) {
  // Ordered prompts saved with /later on the current branch. Each topic has a
  // unique, stable ID; to distinguish multiple prompts with identical text.
  // Editing a topic changes its text without changing its ID or position.
  //
  // The queue can be reconstructed from stored session entries and stores
  // topics while they are in flight (loaded into the editor or awaiting
  // delivery in one of pi's queues).
  let queue: Queue = [];

  // Submitted topics stay in the queue but /next skips them until delivery.
  // Cancellation releases the reservation without reverting submitted edits.
  // A matching user message_start deletes the topic, even if the run aborts.
  const pending = new Set<string>();

  // The topic loaded into the editor. Esc detaches it without changing the
  // saved copy. Only interactive input can claim it, so a message from
  // another extension won't consume the draft.
  let staged: Topic | undefined;

  // Whether a dialog is open, which would disable `Esc` key handling for this
  // extension.
  let dialog = false;

  // Callback to disable the extension's current terminal input handler.
  let unsubscribe: (() => void) | undefined;

  // A rejected input can leave a reservation without starting a run.
  // While idle, offer every topic without changing the pending set.
  const available = (ctx: ExtensionContext) =>
    ctx.isIdle()
      ? queue.slice()
      : queue.filter((topic) => !pending.has(topic.id));

  function record(action: Operation) {
    pi.appendEntry(ENTRY, action);
    apply(queue, action);
  }

  // Replay the active branch, not the entire session. A reservation from
  // the previous branch must not hide a topic restored on this one.
  function restore(ctx: ExtensionContext) {
    staged = undefined;
    queue = replay(ctx.sessionManager.getBranch());
    pending.clear();
  }

  // Terminal listeners see Esc before the focused component. Let the
  // innermost dialog handle it instead of cancelling the underlying draft.
  pi.on("ui_prompt_start", () => {
    dialog = true;
  });

  pi.on("ui_prompt_end", () => {
    dialog = false;
  });

  pi.on("session_start", (_, ctx) => {
    restore(ctx);

    if (!ctx.hasUI) {
      return;
    }

    ctx.ui.setWidget("pi-later", (tui, theme) => {
      unsubscribe = ctx.ui.onTerminalInput((data) => {
        if (!staged || dialog || !matchesKey(data, Key.escape)) return;

        if (ctx.ui.getEditorText() === staged.text) ctx.ui.setEditorText("");
        staged = undefined;

        // Consuming Esc bypasses Pi's usual redraw after a keystroke.
        tui.requestRender();

        return { consume: true };
      });

      return {
        invalidate() {},
        render(width) {
          if (staged) return staging(theme, width);

          const topic = queue[0];
          if (!topic || !ctx.isIdle()) return [];
          if (dialog || ctx.ui.getEditorText()) return ["", ""];
          return preview(theme, width, topic, queue.length - 1);
        },
      };
    });
  });

  pi.on("session_tree", (_, ctx) => restore(ctx));

  pi.on("session_shutdown", () => {
    unsubscribe?.();
    unsubscribe = undefined;
    staged = undefined;
    pending.clear();
  });

  // agent_end can be followed by another run for queued messages. Only
  // settlement tells us to release all remaining reservations.
  pi.on("agent_settled", () => {
    pending.clear();
  });

  pi.on("message_start", ({ message }) => {
    if (message.role !== "user" || !pending.size) return;

    const text =
      typeof message.content === "string"
        ? message.content
        : message.content
            .map((part) => (part.type === "text" ? part.text : ""))
            .join("");

    for (const { id } of matchingTopics(queue, pending, text)) {
      pending.delete(id);
      record({ op: "del", id });
    }
  });

  function stage(ctx: ExtensionContext, choice: Topic) {
    const topic = available(ctx).find((item) => item.id === choice.id);
    if (!topic) return;

    if (!ctx.hasUI) {
      ctx.ui.notify("later requires an interactive editor", "warning");
      return;
    }

    staged = topic;
    ctx.ui.setEditorText(topic.text);
  }

  pi.on("input", (event, ctx) => {
    // Discard stale reservations before an unrelated input can match them.
    if (ctx.isIdle() && !ctx.hasPendingMessages()) pending.clear();

    if (!staged || event.source !== "interactive") return;
    const { id, text } = staged;
    staged = undefined;
    pending.add(id);

    // Persist a change to the staged message.
    if (text !== event.text) record({ op: "put", id, text: event.text });
  });

  /** Reopen the picker at the same row after saving or cancelling an edit. */
  async function browse(ctx: ExtensionContext) {
    const topics = available(ctx);

    if (!topics.length) {
      ctx.ui.notify("nothing waiting for later", "info");
      return;
    }

    if (!ctx.hasUI) {
      ctx.ui.notify("later requires an interactive editor", "warning");
      return;
    }

    let cursor = 0;
    while (topics.length) {
      const choice = await pick(ctx, topics, cursor, record);
      if (!choice) return;

      cursor = choice.cursor;
      const topic = topics[cursor]!;
      switch (choice.action) {
        case "stage":
          return stage(ctx, topic);

        case "edit": {
          const edit = await editTopic(ctx, topic);
          const text = edit?.trim();

          if (text && text !== topic.text) {
            record({ op: "put", id: topic.id, text });
            topics[cursor] = { id: topic.id, text };
          }

          break;
        }
      }
    }
  }

  pi.registerCommand("later", {
    description: "Save a prompt for later, or browse saved prompts",
    handler: async (args, ctx) => {
      const text = args.trim();
      if (!text) return browse(ctx);

      record({ op: "put", id: randomUUID(), text });
      if (!ctx.isIdle()) ctx.ui.notify("saved for later", "info");
    },
  });

  pi.registerCommand("next", {
    description: "Load the oldest available Later prompt into the editor",
    handler: async (_, ctx) => {
      const [topic] = available(ctx);
      if (!topic) {
        ctx.ui.notify("nothing waiting for later", "info");
        return;
      }

      stage(ctx, topic);
    },
  });

  return {
    // Snapshot the current branch, including staged and pending topics.
    get queue() {
      return queue.map((topic) => ({ ...topic }));
    },
  };
}
