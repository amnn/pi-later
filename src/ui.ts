// Copyright (c) Ashok Menon
// SPDX-License-Identifier: Apache-2.0

import {
  getSelectListTheme,
  type ExtensionContext,
  type Theme,
} from "@earendil-works/pi-coding-agent";
import {
  Editor,
  Key,
  matchesKey,
  truncateToWidth,
  stripTerminalSequences,
} from "@earendil-works/pi-tui";
import type { Operation, Topic } from "./queue.ts";

type Choice = { action: "edit" | "stage"; cursor: number };

/** Strip terminal escapes and flatten the prompt for single-line display. */
const label = (topic: Topic) =>
  stripTerminalSequences(topic.text).replace(/\s+/g, " ").trim();

function line(theme: Theme, width: number, text: string) {
  return theme.fg("dim", truncateToWidth(" " + text, width, "…"));
}

function cmds(theme: Theme, width: number, commands: string[]) {
  return line(theme, width, commands.join(" · "));
}

/** Remind the user that Esc detaches the draft from its saved topic. */
export function staging(theme: Theme, width: number) {
  return [line(theme, width, "later: sending · esc cancel")];
}

/**
 * Show the next prompt and queue commands on two lines while idle.
 * `more` counts the topics after this one. Only the preview is truncated.
 */
export function preview(
  theme: Theme,
  width: number,
  topic: Topic,
  more: number,
) {
  const commands = ["/next run", "/later browse"];
  if (more) {
    commands.push(`+${more} more`);
  }

  return [
    line(theme, width, "later: " + truncateToWidth(label(topic), 100, "…")),
    cmds(theme, width, commands),
  ];
}

/**
 * Edit a saved prompt without touching the main draft. Return the submitted
 * text, or undefined if the user cancels with Esc.
 */
export function editTopic(ctx: ExtensionContext, topic: Topic) {
  return ctx.ui.custom<string | undefined>((tui, theme, _keys, done) => {
    class TopicEditor extends Editor {
      override render(width: number) {
        let label = cmds(theme, width, ["later: editing", "esc cancel"]);
        return [theme.fg("dim", label), ...super.render(width)];
      }

      override handleInput(data: string) {
        if (matchesKey(data, Key.escape)) {
          return done(undefined);
        }

        super.handleInput(data);
      }
    }

    const editor = new TopicEditor(tui, {
      borderColor: (s) => theme.fg("border", s),
      selectList: getSelectListTheme(),
    });

    editor.setText(topic.text);
    editor.onSubmit = done;
    return editor;
  });
}

/**
 * Return the chosen action and cursor position, or undefined on Esc or
 * deleting the last topic. Moves and deletions update the working copy
 * and are recorded immediately.
 */
export function pick(
  ctx: ExtensionContext,
  topics: Topic[],
  cursor: number,
  record: (action: Operation) => void,
) {
  return ctx.ui.custom<Choice | undefined>((tui, theme, _keys, done) => ({
    invalidate() {},

    /** Keep the selection in view and leave room for the title and hints. */
    render(width) {
      const size = Math.max(1, Math.min(10, tui.terminal.rows - 6));
      const start = Math.max(0, cursor - size + 1);

      const help = (...cs: string[]) => cmds(theme, width, cs);
      const picker = topics.slice(start, start + size).map((topic, i) => {
        const selected = start + i == cursor;
        const sigil = selected ? "› " : "  ";
        const line = truncateToWidth(sigil + label(topic), width);
        return selected ? theme.fg("accent", line) : line;
      });

      return [
        theme.fg("accent", truncateToWidth("later", width)),
        ...picker,
        help("↑↓ or j/k select", "shift+↑↓ or J/K move", "e edit"),
        help("enter load", "backspace delete", "esc close"),
      ];
    },

    /** Keep the selection on the moved topic or the nearest surviving row. */
    handleInput(data) {
      const topic = topics[cursor];
      if (!topic || matchesKey(data, Key.escape)) {
        return done(undefined);
      }

      if (matchesKey(data, Key.enter)) {
        return done({ action: "stage", cursor });
      }

      if (matchesKey(data, "e") || matchesKey(data, Key.shift("e"))) {
        return done({ action: "edit", cursor });
      }

      if (matchesKey(data, Key.backspace)) {
        record({ op: "del", id: topic.id });
        topics.splice(cursor, 1);

        if (!topics.length) return done(undefined);
        cursor = Math.min(cursor, topics.length - 1);
        return;
      }

      let target = cursor;
      let isSwap = false;
      if (matchesKey(data, Key.up) || matchesKey(data, "k")) {
        target -= 1;
      } else if (matchesKey(data, Key.down) || matchesKey(data, "j")) {
        target += 1;
      } else if (
        matchesKey(data, Key.shift(Key.up)) ||
        matchesKey(data, Key.shift("k"))
      ) {
        target -= 1;
        isSwap = true;
      } else if (
        matchesKey(data, Key.shift(Key.down)) ||
        matchesKey(data, Key.shift("j"))
      ) {
        target += 1;
        isSwap = true;
      } else {
        return;
      }

      const other = topics[target];
      if (!other) return;

      if (isSwap) {
        record({ op: "swap", id: topic.id, other: other.id });
        topics[target] = topic;
        topics[cursor] = other;
      }

      cursor = target;
    },
  }));
}
