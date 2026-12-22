// Copyright (c) Ashok Menon
// SPDX-License-Identifier: Apache-2.0

import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { Type, type Static } from "typebox";
import { Value } from "typebox/value";

export const ENTRY = "pi-later:operation";
export type Topic = { id: string; text: string };

const Operation = Type.Union([
  Type.Object({
    op: Type.Literal("put"),
    id: Type.String(),
    text: Type.String(),
  }),
  Type.Object({
    op: Type.Literal("del"),
    id: Type.String(),
  }),
  Type.Object({
    op: Type.Literal("swap"),
    id: Type.String(),
    other: Type.String(),
  }),
]);

export type Operation = Static<typeof Operation>;
export type Queue = Topic[];

export function apply(queue: Queue, action: Operation) {
  const index = queue.findIndex((topic) => topic.id === action.id);

  switch (action.op) {
    case "put":
      const topic = { id: action.id, text: action.text };
      if (index !== -1) queue[index] = topic;
      else queue.push(topic);
      break;

    case "del":
      if (index !== -1) queue.splice(index, 1);
      break;

    case "swap":
      const other = queue.findIndex((topic) => topic.id === action.other);
      if (index === -1 || other === -1) return;
      [queue[index], queue[other]] = [queue[other]!, queue[index]!];
      break;
  }
}

export function replay(branch: readonly SessionEntry[]): Queue {
  const queue: Queue = [];
  for (const entry of branch) {
    if (entry.type !== "custom" || entry.customType !== ENTRY) continue;
    if (Value.Check(Operation, entry.data)) apply(queue, entry.data);
  }

  return queue;
}
