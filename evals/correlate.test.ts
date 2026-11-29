import { describe, expect, it } from "vitest";
import { correlate, hasVisibleText, keepForReplyTo, keepForToken, pickForToken } from "instinct-mcp-core";
import type { ChannelMessage } from "instinct-mcp-core";

/**
 * These cases are lifted from real Telegram traffic on Sohail's personal
 * account. They exist because the first live voice run failed: Instinct's
 * audio arrived with text "[empty]" and no reply_to, and both filters threw
 * it away, so the job reported "Instinct returned no audio" while the file
 * was sitting right there in the chat.
 */

function msg(p: Partial<ChannelMessage> & { id: string }): ChannelMessage {
  return { from: "peer", kind: "text", text: "", date: new Date().toISOString(), ...p } as ChannelMessage;
}

describe("token correlation", () => {
  const TOKEN = "abcd1234";

  it("keeps the tagged chat line and the untagged audio (real bug #1)", () => {
    const msgs = [
      msg({ id: "1", text: `[[JOB:${TOKEN}]] جاهز، الملف الصوتي مرفق.`, replyTo: "100" }),
      msg({ id: "2", kind: "audio", text: "[empty]" }),
    ];
    expect(keepForToken(msgs, TOKEN).map((m) => m.id)).toEqual(["1", "2"]);
  });

  it("keeps an attachment whose text is a real caption", () => {
    const msgs = [msg({ id: "1", text: `[[JOB:${TOKEN}]] done` }), msg({ id: "2", kind: "document", text: "here you go.md" })];
    expect(keepForToken(msgs, TOKEN)).toHaveLength(2);
  });

  it("drops chatter that does not carry our token when another job did", () => {
    const msgs = [
      msg({ id: "1", text: `[[JOB:${TOKEN}]] mine` }),
      msg({ id: "2", text: "[[JOB:zzzz9999]] someone else's job" }),
      msg({ id: "3", text: "random chatter with no tag" }),
    ];
    expect(keepForToken(msgs, TOKEN).map((m) => m.id)).toEqual(["1"]);
  });

  it("trusts ordering when Instinct never echoes the token", () => {
    const msgs = [msg({ id: "1", text: "تم" }), msg({ id: "2", kind: "document", text: "[empty]", fileName: "x.md" })];
    expect(keepForToken(msgs, TOKEN)).toHaveLength(2);
  });

  it("never filters when there is no token", () => {
    const msgs = [msg({ id: "1", text: "a" }), msg({ id: "2", text: "b" })];
    expect(keepForToken(msgs, undefined)).toHaveLength(2);
  });
});

describe("reply_to correlation", () => {
  it("keeps unthreaded documents (real bug #2)", () => {
    const msgs = [msg({ id: "1", replyTo: "100" }), msg({ id: "2", kind: "document", fileName: "t.md" })];
    expect(keepForReplyTo(msgs, ["100"]).map((m) => m.id)).toEqual(["1", "2"]);
  });

  it("drops a message that clearly replies to another job", () => {
    const msgs = [msg({ id: "1", replyTo: "100" }), msg({ id: "2", replyTo: "200" })];
    expect(keepForReplyTo(msgs, ["100"]).map((m) => m.id)).toEqual(["1"]);
  });
});

describe("combined", () => {
  it("survives the exact message set of the failing live job", () => {
    // `collected` in the channel holds peer messages only; our own prompt is
    // tracked separately as the sent-id the reply threads to.
    const msgs = [
      msg({ id: "12551", text: "[[JOB:qmdx839f]] جاهز، الملف الصوتي مرفق.", replyTo: "12550" }),
      msg({ id: "12552", kind: "audio", text: "[empty]" }),
    ];
    const kept = correlate(msgs, { token: "qmdx839f", sentIds: ["12550"] });
    expect(kept.map((m) => m.id)).toEqual(["12551", "12552"]);
  });
});

describe("pickForToken", () => {
  // Reproduced live 2026-11-30: two transcriptions in flight in one chat. Both
  // jobs received both documents, and both artifacts ended up holding the same
  // Arabic text — the English job's output was the Arabic job's file.
  const both = [
    msg({ id: "12774", kind: "document", fileName: "a8nprasz.md", text: "[empty]" }),
    msg({ id: "12776", kind: "document", fileName: "6z2re9gb.md", text: "[empty]" }),
  ];

  it("keeps only the artifact named after this job's token", () => {
    expect(pickForToken(both, "6z2re9gb").map((m) => m.fileName)).toEqual(["6z2re9gb.md"]);
    expect(pickForToken(both, "a8nprasz").map((m) => m.fileName)).toEqual(["a8nprasz.md"]);
  });

  it("matches the token inside the message text too", () => {
    const msgs = [msg({ id: "1", text: "[[JOB:abc12345]] جاهز في الملف" }), msg({ id: "2", kind: "document", fileName: "other.md" })];
    expect(pickForToken(msgs, "abc12345").map((m) => m.id)).toEqual(["1"]);
  });

  it("falls back to everything when Instinct did not name the file after the token", () => {
    // A real single-job case: the attachment is called `transcript.md`, so there
    // is nothing to discriminate on and guessing would be worse.
    const msgs = [msg({ id: "1", kind: "document", fileName: "transcript.md", text: "[empty]" })];
    expect(pickForToken(msgs, "zzz99999")).toHaveLength(1);
  });

  it("is a no-op without a token", () => {
    expect(pickForToken(both, undefined)).toHaveLength(2);
  });
});

describe("hasVisibleText", () => {
  it("treats bridge placeholders as empty", () => {
    expect(hasVisibleText(msg({ id: "1", text: "[empty]" }))).toBe(false);
    expect(hasVisibleText(msg({ id: "2", text: "   " }))).toBe(false);
    expect(hasVisibleText(msg({ id: "3", text: "hi" }))).toBe(true);
  });
});
