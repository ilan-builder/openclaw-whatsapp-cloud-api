import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildHistoryBody,
  clearEntry,
  commandsAllowedFrom,
  firstName,
  firstReplyDecision,
  firstReplyStatus,
  firstReplyUsable,
  isExpired,
  isSessionResetCommand,
  maskPeer,
  matchIndex,
  normalizeForMatch,
  pickFirstReply,
  readEntry,
  renderFirstReply,
  resolveFirstReply,
  stateFileName,
  writeEntry,
  type FirstReplyEntry,
} from "../first-reply.js";

const PREFILL = "היי, אשמח לקבל פרטים";

describe("resolveFirstReply", () => {
  it("is off with an empty match list by default", () => {
    const cfg = resolveFirstReply(undefined);
    expect(cfg.enabled).toBe(false);
    expect(cfg.match).toEqual([]);
    expect(firstReplyUsable(cfg)).toBe(false);
  });

  it("needs a match list AND a text to be usable", () => {
    expect(firstReplyUsable(resolveFirstReply({ enabled: true, match: [PREFILL] }))).toBe(false);
    expect(firstReplyUsable(resolveFirstReply({ enabled: true, text: "hi" }))).toBe(false);
    expect(
      firstReplyUsable(resolveFirstReply({ enabled: true, match: [PREFILL], text: "hi" }))
    ).toBe(true);
  });

  it("defaults textNoName to text and keeps an explicit one", () => {
    expect(resolveFirstReply({ text: "a" }).textNoName).toBe("a");
    expect(resolveFirstReply({ text: "a", textNoName: "b" }).textNoName).toBe("b");
  });
});

// The base layer ships `enabled: true` for every agent, so "switched on with
// nothing to say" is a normal state — a client that has not written its texts
// yet. It must behave EXACTLY like off, and say so once at startup.
describe("enabled but empty", () => {
  it("is inactive when the text is empty or whitespace", () => {
    expect(firstReplyUsable(resolveFirstReply({ enabled: true, match: [PREFILL], text: "" }))).toBe(
      false
    );
    expect(
      firstReplyUsable(
        resolveFirstReply({ enabled: true, match: [PREFILL], text: "  \n\t ", textNoName: " " })
      )
    ).toBe(false);
  });

  it("is ACTIVE when only textNoName is configured", () => {
    const cfg = resolveFirstReply({ enabled: true, match: [PREFILL], textNoName: "היי, בשמחה" });
    expect(firstReplyUsable(cfg)).toBe(true);
    expect(firstReplyStatus(cfg).active).toBe(true);
  });

  it("never renders an empty reply when one of the two texts is missing", () => {
    const noText = resolveFirstReply({ enabled: true, match: [PREFILL], textNoName: "היי, בשמחה" });
    expect(renderFirstReply(noText, "אילן")).toBe("היי, בשמחה");
    const noNoName = resolveFirstReply({
      enabled: true,
      match: [PREFILL],
      text: "היי{name_comma} בשמחה",
      textNoName: "   ",
    });
    expect(renderFirstReply(noNoName, null)).toBe("היי, בשמחה");
  });

  it("reports one startup line per state", () => {
    expect(firstReplyStatus(resolveFirstReply({ enabled: false })).line).toBe(
      "[first-reply] disabled"
    );
    expect(firstReplyStatus(resolveFirstReply({ enabled: true, match: [PREFILL] })).line).toBe(
      "[first-reply] enabled but no text configured; inactive"
    );
    expect(firstReplyStatus(resolveFirstReply({ enabled: true, text: "hi" })).line).toBe(
      "[first-reply] enabled but no match openers configured; inactive"
    );
    const on = firstReplyStatus(resolveFirstReply({ enabled: true, match: [PREFILL], text: "hi" }));
    expect(on.active).toBe(true);
    expect(on.line).toBe("[first-reply] ACTIVE — 1 opener(s), cooldown 30d");
  });
});

describe("matching", () => {
  it("matches the prefill exactly, ignoring whitespace and bidi marks", () => {
    const patterns = [PREFILL];
    expect(matchIndex(PREFILL, patterns)).toBe(0);
    expect(matchIndex(`  ${PREFILL}\n`, patterns)).toBe(0);
    expect(matchIndex(`‏${PREFILL}‎`, patterns)).toBe(0);
    expect(matchIndex("היי,   אשמח לקבל פרטים", patterns)).toBe(0);
  });

  it("NEVER matches a prefix or a superstring", () => {
    const patterns = [PREFILL];
    // 7.6% of real openers are the prefill with a question glued on. Those are
    // customers who asked something and must reach the model.
    expect(matchIndex(`${PREFILL}Is this a kosher restaurant?`, patterns)).toBe(-1);
    expect(matchIndex(`${PREFILL} על חתונה`, patterns)).toBe(-1);
    expect(matchIndex("היי", patterns)).toBe(-1);
    expect(matchIndex("", patterns)).toBe(-1);
  });

  it("reports which pattern matched", () => {
    expect(matchIndex("hello", ["hi", "hello"])).toBe(1);
  });

  it("normalizes to a single-space form", () => {
    expect(normalizeForMatch(" a   b\n")).toBe("a b");
  });
});

describe("firstName", () => {
  it("accepts a plain first name", () => {
    expect(firstName("אילן")).toBe("אילן");
    expect(firstName("Adrian")).toBe("Adrian");
    expect(firstName("נועה כהן")).toBe("נועה");
  });

  it("rejects a phone number, an emoji handle and a long business name", () => {
    expect(firstName("972501234567")).toBeNull();
    expect(firstName("+972501234567")).toBeNull();
    expect(firstName("✨")).toBeNull();
    expect(firstName("Porcini Catering & Events")).toBeNull();
    expect(firstName("")).toBeNull();
    expect(firstName(null)).toBeNull();
  });
});

describe("renderFirstReply", () => {
  const cfg = resolveFirstReply({
    enabled: true,
    match: [PREFILL],
    text: "היי{name_comma} בשמחה 🙂\n\nכאן מאיה.",
    textNoName: "היי, בשמחה 🙂\n\nאיך קוראים לך?",
  });

  it("inserts the name with a comma", () => {
    expect(renderFirstReply(cfg, "אילן")).toBe("היי אילן, בשמחה 🙂\n\nכאן מאיה.");
  });

  it("transliterates a Latin name in a Hebrew greeting", () => {
    expect(renderFirstReply(cfg, "Ilan")).toBe("היי אילן, בשמחה 🙂\n\nכאן מאיה.");
    expect(renderFirstReply(cfg, "David")).toBe("היי דוד, בשמחה 🙂\n\nכאן מאיה.");
  });

  it("uses the no-name text when there is no usable name", () => {
    expect(renderFirstReply(cfg, null)).toBe("היי, בשמחה 🙂\n\nאיך קוראים לך?");
  });

  it("falls back to text when no textNoName is configured", () => {
    const bare = resolveFirstReply({ text: "היי{name_comma} בשמחה" });
    expect(renderFirstReply(bare, null)).toBe("היי, בשמחה");
  });
});

describe("state", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "first-reply-test-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const entry = (over: Partial<FirstReplyEntry> = {}): FirstReplyEntry => ({
    peer: "972501234567",
    senderName: "אילן",
    inbound: { text: PREFILL, ts: "2026-08-29T09:00:00.000Z", waMessageId: "wamid.A" },
    reply: { text: "היי אילן, בשמחה", ts: "2026-08-29T09:00:11.000Z", waMessageId: "wamid.B" },
    continuedAt: null,
    sessionKey: "agent:main:whatsapp-cloud:direct:972501234567",
    ...over,
  });

  it("round-trips an entry", async () => {
    const cfg = { ...resolveFirstReply({}), stateDir: dir };
    await writeEntry(cfg, entry());
    const back = await readEntry(cfg, "972501234567");
    expect(back?.inbound.waMessageId).toBe("wamid.A");
    expect(back?.continuedAt).toBeNull();
  });

  it("returns null for an unknown peer", async () => {
    const cfg = { ...resolveFirstReply({}), stateDir: dir };
    expect(await readEntry(cfg, "972500000000")).toBeNull();
  });

  it("never lets a peer id escape the state directory", () => {
    expect(stateFileName("../../etc/passwd")).toBe("______etc_passwd.json");
    expect(stateFileName("972501234567")).toBe("972501234567.json");
  });
});

describe("isExpired", () => {
  const base = {
    peer: "1",
    senderName: null,
    inbound: { text: PREFILL, ts: "2026-08-01T00:00:00.000Z", waMessageId: "a" },
    reply: { text: "hi", ts: "2026-08-01T00:00:10.000Z" },
    continuedAt: null,
    sessionKey: "k",
  } as FirstReplyEntry;
  const now = Date.parse("2026-08-29T00:00:00.000Z");

  it("is fresh inside the cooldown", () => {
    expect(isExpired(base, 30, now)).toBe(false);
  });

  it("is expired past the cooldown", () => {
    expect(isExpired(base, 14, now)).toBe(true);
  });

  it("never expires when the cooldown is 0", () => {
    expect(isExpired(base, 0, now)).toBe(false);
  });
});

describe("buildHistoryBody", () => {
  it("wraps the two messages in one parseable block ahead of the new text", () => {
    const e: FirstReplyEntry = {
      peer: "972501234567",
      senderName: "אילן",
      inbound: { text: PREFILL, ts: "2026-08-29T09:00:00.000Z", waMessageId: "a" },
      reply: { text: "היי אילן, בשמחה 🙂\n\nכאן מאיה.", ts: "2026-08-29T09:00:11.000Z" },
      continuedAt: null,
      sessionKey: "k",
    };
    const body = buildHistoryBody(e, "חתונה, 200 אורחים", "PRE");
    expect(body).toBe(
      [
        "[PINKLIME_HISTORY]",
        "PRE",
        "<<<user 2026-08-29T09:00:00.000Z>>>",
        PREFILL,
        "<<<assistant 2026-08-29T09:00:11.000Z>>>",
        "היי אילן, בשמחה 🙂",
        "",
        "כאן מאיה.",
        "[/PINKLIME_HISTORY]",
        "חתונה, 200 אורחים",
      ].join("\n")
    );
  });
});

describe("maskPeer", () => {
  it("keeps the country prefix and the last two digits", () => {
    expect(maskPeer("972501234567")).toBe("9725******67");
    expect(maskPeer("12345")).toBe("12345");
  });
});

describe("isSessionResetCommand", () => {
  it("matches the commands that clear the session", () => {
    expect(isSessionResetCommand("/new")).toBe(true);
    expect(isSessionResetCommand("/reset")).toBe(true);
    expect(isSessionResetCommand("  /New  ")).toBe(true);
    expect(isSessionResetCommand("/new please")).toBe(true);
  });

  it("does not match a normal message or another command", () => {
    expect(isSessionResetCommand("שלום")).toBe(false);
    expect(isSessionResetCommand("/status")).toBe(false);
    expect(isSessionResetCommand("new")).toBe(false);
    // Not a prefix match: a word that merely starts with the command name.
    expect(isSessionResetCommand("/newsletter")).toBe(false);
    expect(isSessionResetCommand("")).toBe(false);
  });
});

describe("commandsAllowedFrom", () => {
  const cfg = { commands: { allowFrom: { "whatsapp-cloud": ["972543343052", "+972-50-721-6963"] } } };

  it("allows a peer on the channel's list, in any format", () => {
    expect(commandsAllowedFrom(cfg, "972543343052")).toBe(true);
    expect(commandsAllowedFrom(cfg, "972507216963")).toBe(true);
  });

  it("refuses a peer that is not on it", () => {
    expect(commandsAllowedFrom(cfg, "972501111111")).toBe(false);
  });

  it("reads the entry for THIS channel only", () => {
    expect(commandsAllowedFrom({ commands: { allowFrom: { telegram: ["972543343052"] } } }, "1")).toBe(
      true // no list for whatsapp-cloud — not restricted here
    );
  });

  it("treats an absent or empty list as not restricted", () => {
    expect(commandsAllowedFrom({}, "972543343052")).toBe(true);
    expect(commandsAllowedFrom({ commands: { allowFrom: { "whatsapp-cloud": [] } } }, "9725")).toBe(true);
  });
});

describe("clearEntry", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "first-reply-clear-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("removes the state so the peer counts as brand new again", async () => {
    const cfg = resolveFirstReply({ stateDir: dir });
    const entry: FirstReplyEntry = {
      peer: "972507216963",
      senderName: "שחר",
      inbound: { text: "שלום", ts: "2026-09-02T07:24:11.000Z", waMessageId: "a" },
      reply: { text: "היי שחר, אני שיר מדני וגלית 🌾", ts: "2026-09-02T07:24:17.000Z" },
      continuedAt: "2026-09-02T07:25:00.000Z",
      sessionKey: "k",
    };
    await writeEntry(cfg, entry);
    expect(await readEntry(cfg, entry.peer)).not.toBeNull();

    expect(await clearEntry(cfg, entry.peer)).toBe(true);
    expect(await readEntry(cfg, entry.peer)).toBeNull();
  });

  it("is a no-op for a peer with no state", async () => {
    const cfg = resolveFirstReply({ stateDir: dir });
    expect(await clearEntry(cfg, "972500000000")).toBe(false);
  });
});

describe("rules (one canned reply per opener)", () => {
  const AD = "היי, אשמח לקבל פרטים על מטבח חוץ.";
  const PHOTO = "/home/node/.openclaw/workspace/product-images/toscana-pro-black.jpg";
  const raw = {
    enabled: true,
    match: [PREFILL],
    text: "",
    rules: [
      {
        match: [AD],
        text: "היי{name_comma} אני נועה 😊\nטוסקנה פרו\n\nאיפה חשבתם למקם את המטבח?",
        media: PHOTO,
      },
      { match: ["empty rule"], text: "   " },
    ],
  };

  it("makes the config usable with no generic text", () => {
    const cfg = resolveFirstReply(raw);
    expect(firstReplyUsable(cfg)).toBe(true);
    expect(firstReplyStatus(cfg).active).toBe(true);
    expect(firstReplyStatus(cfg).line).toContain("1 rule(s), 0 generic");
  });

  it("answers the rule's opener with its text and photo", () => {
    const cfg = resolveFirstReply(raw);
    const pick = pickFirstReply(cfg, `\u200F${AD} `, "יובל", null);
    expect(pick).toEqual({
      text: "היי יובל, אני נועה 😊\nטוסקנה פרו\n\nאיפה חשבתם למקם את המטבח?",
      media: PHOTO,
      rule: 0,
      idx: 0,
    });
  });

  it("falls back to textNoName = text without a name", () => {
    const pick = pickFirstReply(resolveFirstReply(raw), AD, null, null);
    expect(pick?.text.startsWith("היי, אני נועה")).toBe(true);
  });

  it("leaves every other message to the model", () => {
    const cfg = resolveFirstReply(raw);
    expect(pickFirstReply(cfg, PREFILL, "יובל", null)).toBeNull(); // generic text is empty
    expect(pickFirstReply(cfg, `${AD} כמה עולה?`, "יובל", null)).toBeNull();
    expect(pickFirstReply(cfg, "empty rule", "יובל", null)).toBeNull();
  });

  it("keeps the generic match/text working beside rules", () => {
    const cfg = resolveFirstReply({ ...raw, text: "שלום{name_comma}" });
    expect(pickFirstReply(cfg, PREFILL, "דנה", null)).toEqual({
      text: "שלום דנה,",
      media: null,
      rule: -1,
      idx: 0,
    });
  });

  it("is unchanged for a config without rules", () => {
    const cfg = resolveFirstReply({ enabled: true, match: [PREFILL], text: "hi" });
    expect(cfg.rules).toEqual([]);
    expect(pickFirstReply(cfg, PREFILL, null, null)?.text).toBe("hi");
  });

  it("replays the photo as a MEDIA line after the reply text", () => {
    const entry: FirstReplyEntry = {
      peer: "972500000000",
      senderName: "יובל",
      inbound: { text: AD, ts: "2026-10-26T18:00:00.000Z" },
      reply: { text: "היי יובל", ts: "2026-10-26T18:00:02.000Z", media: PHOTO },
      continuedAt: null,
      sessionKey: "k",
    };
    expect(buildHistoryBody(entry, "כמה עולה?", "preamble")).toContain(`היי יובל\nMEDIA:${PHOTO}`);
  });
});

describe("firstReplyDecision", () => {
  const pending = (): FirstReplyEntry => ({
    peer: "972501234567",
    senderName: "אילן",
    inbound: { text: PREFILL, ts: "2026-08-29T09:00:00.000Z", waMessageId: "wamid.A" },
    reply: { text: "היי אילן, בשמחה", ts: "2026-08-29T09:00:11.000Z", waMessageId: "wamid.B" },
    continuedAt: null,
    sessionKey: "k",
  });

  const audio = {
    type: "audio",
    text: "[🎵 Audio message]",
    media: { id: "mid", mimeType: "audio/ogg" },
  };

  it("replays a media second message once when the entry is open", () => {
    const entry = pending();
    expect(firstReplyDecision(audio, entry, false)).toBe("continue");
    const body = buildHistoryBody(entry, audio.text, "PRE");
    expect(body).toContain("[PINKLIME_HISTORY]");
    expect(body).toContain(PREFILL);
    expect(body).toContain("היי אילן, בשמחה");
    expect(body.endsWith("[🎵 Audio message]")).toBe(true);

    const image = { type: "image", text: "תראה את החצר", media: { id: "img", mimeType: "image/jpeg" } };
    expect(firstReplyDecision(image, entry, false)).toBe("continue");
    expect(buildHistoryBody(entry, image.text, "PRE").endsWith("תראה את החצר")).toBe(true);

    expect(
      firstReplyDecision(audio, { ...entry, continuedAt: "2026-08-29T09:05:00.000Z" }, false)
    ).toBe("skip");
  });

  it("does not send the canned reply for a media first message", () => {
    expect(firstReplyDecision(audio, null, true)).toBe("skip");
    // A stale entry is the send branch. Media still must not take it.
    expect(firstReplyDecision(audio, pending(), true)).toBe("skip");
    expect(
      firstReplyDecision(
        { type: "image", text: "[📷 Image]", media: { id: "img", mimeType: "image/jpeg" } },
        null,
        true
      )
    ).toBe("skip");
  });

  it("leaves slash commands, flow replies and interactive replies out", () => {
    const entry = pending();
    expect(firstReplyDecision({ type: "text", text: "/new" }, entry, false)).toBe("skip");
    expect(firstReplyDecision({ type: "text", text: "  /reset now" }, null, true)).toBe("skip");
    expect(
      firstReplyDecision(
        { type: "interactive", text: "כן", interactiveReply: { id: "yes", title: "כן" } },
        entry,
        false
      )
    ).toBe("skip");
    expect(
      firstReplyDecision(
        {
          type: "interactive",
          text: "[Flow response]",
          flowReply: { responseJson: "{}" },
        },
        null,
        true
      )
    ).toBe("skip");
    // Same exclusions when the message also carries media.
    expect(
      firstReplyDecision(
        { ...audio, type: "text", text: "/new" },
        entry,
        false
      )
    ).toBe("skip");
    expect(
      firstReplyDecision({ ...audio, flowReply: { responseJson: "{}" } }, entry, false)
    ).toBe("skip");
    expect(
      firstReplyDecision(
        { ...audio, interactiveReply: { id: "yes", title: "כן" } },
        entry,
        false
      )
    ).toBe("skip");
  });

  it("still sends and continues plain text, and does not replay it twice", () => {
    const text = { type: "text", text: "חתונה, 200 אורחים" };
    expect(firstReplyDecision(text, null, true)).toBe("send");
    expect(firstReplyDecision(text, pending(), false)).toBe("continue");
    expect(
      firstReplyDecision(text, { ...pending(), continuedAt: "2026-08-29T09:05:00.000Z" }, false)
    ).toBe("skip");
    // A stale plain opener is canned again, same as before.
    expect(
      firstReplyDecision(text, { ...pending(), continuedAt: "2026-01-01T00:00:00.000Z" }, true)
    ).toBe("send");
  });
});
