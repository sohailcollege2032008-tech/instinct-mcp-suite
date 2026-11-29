import { describe, expect, it } from "vitest";
import { parseAccountBlocks, parseWhatsAppLines } from "instinct-mcp-core";

const tg = `[default]
{"results": [{"id": 158736, "sender": "Instinct (@instinct_telegram_bot) [id=9064440595]", "date": "2026-11-28T19:18:50+00:00", "text": "[empty]", "media": "document: transcript-memes-site-merged.md", "reply_to": 158734}, {"id": 158735, "sender": "S O H A I L 🥤 (@DrSohail_ahmed) [id=2035706891]", "date": "2026-11-28T19:18:43+00:00", "text": "هات ملف مدمج"}]}
[sohail_personal]
{"results": [{"id": 12514, "sender": "Instinct (@instinct_telegram_bot) [id=9064440595]", "date": "2026-11-29T22:27:53+00:00", "text": "waitlist"}]}`;

describe("telegram parsing", () => {
  it("splits accounts and keeps rows", () => {
    const blocks = parseAccountBlocks(tg);
    expect(blocks).toHaveLength(2);
    expect(blocks[0].account).toBe("default");
    expect(blocks[0].rows).toHaveLength(2);
    expect(blocks[1].account).toBe("sohail_personal");
  });

  it("keeps document metadata", () => {
    const b = parseAccountBlocks(tg)[0];
    expect(b.rows[0].media).toBe("document: transcript-memes-site-merged.md");
    expect(b.rows[0].reply_to).toBe(158734);
  });

  it("parses a single unlabelled block", () => {
    const blocks = parseAccountBlocks('{"results":[{"id":1}]}');
    expect(blocks[0].rows[0].id).toBe(1);
  });
});

describe("whatsapp parsing", () => {
  const raw = [
    "[2026-11-30 04:08:04] Instinct (+16506401551) | Instinct (+16506401551): دي النسخة بأسلوب مذيع أخبار. (id=7F049AEE932368CBB2, chat=249499784089602@lid)",
    "[2026-11-30 04:08:03] Instinct (+16506401551) | Instinct (+16506401551): [voice]   (id=68F0838B851C2DA901, chat=249499784089602@lid)",
    "[2026-11-30 04:07:28] Instinct (+16506401551) | Me: اتكلم ك منتج اخبار (id=AC20A461B215C2CBF3C9A60F74000209, chat=249499784089602@lid)",
    "[2026-11-28 19:18:50] Instinct | Instinct: [document: transcript-abc.md] الملف (id=AAAABBBBCCCCDDDD, chat=249499784089602@lid)",
  ].join("\n");

  it("parses types, senders and ids", () => {
    const msgs = parseWhatsAppLines(raw);
    expect(msgs).toHaveLength(4);
    expect(msgs.find((m) => m.id === "68F0838B851C2DA901")?.kind).toBe("voice");
    expect(msgs.find((m) => m.id === "AAAABBBBCCCCDDDD")?.kind).toBe("document");
    expect(msgs.find((m) => m.id === "AAAABBBBCCCCDDDD")?.fileName).toBe("transcript-abc.md");
    expect(msgs.find((m) => m.id === "AC20A461B215C2CBF3C9A60F74000209")?.from).toBe("me");
  });

  it("keeps multi-line bodies and orders chronologically", () => {
    const multi = [
      "[2026-11-30 04:09:04] X | Instinct: second (id=8F049AEE932368CBB2, chat=1@lid)",
      "[2026-11-30 04:08:04] X | Instinct: line one",
      "line two (id=7F049AEE932368CBB2, chat=1@lid)",
    ].join("\n");
    const msgs = parseWhatsAppLines(multi);
    expect(msgs).toHaveLength(2);
    expect(msgs[0].text).toContain("line two");
    expect(msgs[1].text).toContain("second");
    expect(msgs[0].id).toBe("7F049AEE932368CBB2");
  });

  it("applies afterId by position, not lexicographically", () => {
    const msgs = parseWhatsAppLines(raw, { afterId: "68F0838B851C2DA901" });
    expect(msgs.map((m) => m.id)).toEqual(["7F049AEE932368CBB2"]);
  });
});
