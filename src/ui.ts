// Copyright (c) Ashok Menon
// SPDX-License-Identifier: Apache-2.0

import type { Theme } from "@earendil-works/pi-coding-agent";
import {
  truncateToWidth,
  stripTerminalSequences,
} from "@earendil-works/pi-tui";
import type { Topic } from "./queue.ts";

const label = (topic: Topic) =>
  stripTerminalSequences(topic.text).replace(/\s+/g, " ").trim();

function line(theme: Theme, width: number, text: string) {
  return theme.fg("dim", truncateToWidth(" " + text, width, "…"));
}

export function staging(theme: Theme, width: number) {
  return [line(theme, width, "later: sending · esc cancel")];
}

export function preview(
  theme: Theme,
  width: number,
  topic: Topic,
  more: number,
) {
  return [
    line(theme, width, "later: " + truncateToWidth(label(topic), 100, "…")),
    line(theme, width, "/next run" + (more ? ` · +${more} more` : "")),
  ];
}
