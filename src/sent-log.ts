// One JSON line per WhatsApp message the plugin sends.
// Sync reads <volume>/data/wa-sent/sent.jsonl and copies the id onto the
// matching bot bubble. The entrypoint links this directory onto the volume.
// A missing directory, or a failed write, must not fail the send.

import { appendFile, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export function sentLogPath(home = process.env.OPENCLAW_HOME || join(homedir(), ".openclaw")): string {
  return join(home, "wa-sent", "sent.jsonl");
}

export async function recordSentMessage(
  row: { wamid?: string; peer: string; text: string; time?: string },
  home?: string,
): Promise<void> {
  const wamid = row.wamid ?? "";
  if (!wamid.startsWith("wamid.")) return;
  const path = sentLogPath(home);
  await mkdir(dirname(path), { recursive: true });
  const line = JSON.stringify({
    wamid,
    time: row.time || new Date().toISOString(),
    peer: String(row.peer ?? "").replace(/\D/g, ""),
    text: row.text ?? "",
  });
  await appendFile(path, `${line}\n`, "utf8");
}
