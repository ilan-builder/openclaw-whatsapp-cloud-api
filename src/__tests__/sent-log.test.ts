import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { recordSentMessage } from "../sent-log.js";

describe("recordSentMessage", () => {
  it("appends the sent id, and ignores a send with no WhatsApp id", async () => {
    const home = await mkdtemp(join(tmpdir(), "wa-sent-"));
    await recordSentMessage({ wamid: "wamid.A", peer: "+972543183844", text: "שלום", time: "2026-11-30T08:22:16.000Z" }, home);
    await recordSentMessage({ wamid: "", peer: "9725", text: "no" }, home);
    const text = await readFile(join(home, "wa-sent", "sent.jsonl"), "utf8");
    const rows = text.trim().split("\n").map((line) => JSON.parse(line));
    expect(rows).toEqual([
      { wamid: "wamid.A", time: "2026-11-30T08:22:16.000Z", peer: "972543183844", text: "שלום" },
    ]);
  });
});
