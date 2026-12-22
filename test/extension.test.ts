// Copyright (c) Ashok Menon
// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import test from "node:test";
import later from "../index.ts";

test("the Pi entry point exports an extension factory", () => {
  assert.equal(typeof later, "function");
});
