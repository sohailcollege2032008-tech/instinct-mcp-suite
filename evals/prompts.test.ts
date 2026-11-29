import { describe, expect, it } from "vitest";
import { imageJudgePrompt, imagePrompt, newToken, transcriptionPrompt, voicePrompt, TRANSCRIPTION_MODES } from "instinct-mcp-core";

describe("transcription prompts", () => {
  it("has a template for every advertised mode", () => {
    for (const mode of TRANSCRIPTION_MODES) {
      const p = transcriptionPrompt({ token: "abc12345", mode, sourceName: "rec.m4a", speakers: true, timestamps: true });
      expect(p).toContain("[[JOB:abc12345]]");
      expect(p).toContain("abc12345.md");
      expect(p.length).toBeGreaterThan(200);
    }
  });

  it("auto mode asks for classification and a justified format", () => {
    const p = transcriptionPrompt({ token: "t1", mode: "auto" });
    expect(p).toMatch(/classify/i);
    expect(p).toMatch(/best output format/i);
  });

  it("verbatim forbids cleaning; clean explicitly allows it", () => {
    expect(transcriptionPrompt({ token: "t", mode: "verbatim" })).toMatch(/Do NOT clean/i);
    expect(transcriptionPrompt({ token: "t", mode: "clean" })).toMatch(/remove filler/i);
  });

  it("keeps caller context, glossary and extra instructions", () => {
    const p = transcriptionPrompt({ token: "t", mode: "lecture", glossary: ["ACE inhibitor"], context: "cardiology lecture", extra: "mark exam hints" });
    expect(p).toContain("ACE inhibitor");
    expect(p).toContain("cardiology lecture");
    expect(p).toContain("mark exam hints");
  });

  it("never asks for the whole transcript in chat", () => {
    expect(transcriptionPrompt({ token: "t", mode: "clean" })).toMatch(/Do not paste the whole transcript/i);
  });
});

describe("voice prompts", () => {
  it("carries every director parameter", () => {
    const p = voicePrompt({
      token: "v1",
      text: "أهلاً بيكم",
      accent: "Egyptian Arabic",
      voice: "warm male",
      gender: "male",
      age: "adult",
      style: "news",
      emotion: "serious",
      energy: 7,
      pace: 0.9,
      pitch: "low",
      targetDurationSec: 30,
      emphasis: ["أهلاً"],
      pronunciation: [{ word: "GIF", sayAs: "jif" }],
      pauseAfter: [{ after: "أهلاً بيكم", ms: 600 }],
      takes: 2,
      delivery: "audio_file",
      format: "mp3",
    });
    for (const needle of ["Egyptian Arabic", "warm male", "news", "serious", "0.90x", "30 seconds", "jif", "600ms", "2 takes", "audio file", "mp3"]) {
      expect(p).toContain(needle);
    }
  });

  it("does not let the director add words", () => {
    expect(voicePrompt({ token: "v", text: "x" })).toMatch(/do not add or remove words/i);
  });
});

describe("image prompts", () => {
  it("includes the full brief and hard constraints", () => {
    const p = imagePrompt({
      token: "i1",
      prompt: "a date farmer at sunset",
      purpose: "poster",
      style: "editorial photography",
      aspect: "4:5",
      palette: ["#0B3D2E", "#E9C46A"],
      textInImage: { text: "حصاد", placement: "bottom left" },
      mustInclude: ["palm trees"],
      mustAvoid: ["text errors"],
      negative: "watermark",
    });
    for (const needle of ["date farmer", "poster", "editorial photography", "4:5", "#0B3D2E", "حصاد", "palm trees", "text errors", "watermark"]) {
      expect(p).toContain(needle);
    }
  });

  it("judge asks for strict JSON only", () => {
    const p = imageJudgePrompt({ token: "i1", brief: { token: "i1", prompt: "x" }, round: 1 });
    expect(p).toMatch(/ONE JSON object/i);
    expect(p).toContain("fix_prompt");
  });
});

describe("tokens", () => {
  it("are short, url-safe and unique", () => {
    const set = new Set(Array.from({ length: 500 }, () => newToken()));
    expect(set.size).toBe(500);
    for (const t of set) expect(t).toMatch(/^[a-z2-9]{8}$/);
  });
});
