import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

export interface ProbeResult {
  path: string;
  bytes: number;
  sha256: string;
  durationSec?: number;
  format?: string;
  mime?: string;
  audio?: { codec?: string; sampleRate?: number; channels?: number; bitrate?: number };
  video?: { codec?: string; width?: number; height?: number; fps?: number };
}

export const AUDIO_EXT = new Set([".mp3", ".m4a", ".aac", ".ogg", ".opus", ".wav", ".flac", ".wma", ".amr", ".mp4", ".mkv", ".webm", ".mov", ".m4v", ".mpeg", ".mpg", ".3gp"]);
export const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".tif", ".tiff", ".avif", ".heic"]);

export function sha256File(path: string): string {
  const h = createHash("sha256");
  // Read in one shot for simplicity; inputs are capped by the caller.
  h.update(readFileSync(path));
  return h.digest("hex");
}

export function safeName(name: string, fallback = "file"): string {
  const base = basename(name).replace(/[\u0000-\u001f\u007f]/g, "").replace(/[\\/:*?"<>|]/g, "-").trim();
  const cleaned = base.replace(/\s+/g, " ").slice(0, 120);
  return cleaned.length ? cleaned : fallback;
}

export function extOf(path: string): string {
  return extname(path).toLowerCase();
}

export async function which(bin: string): Promise<string | undefined> {
  try {
    const { stdout } = await exec(process.platform === "win32" ? "where" : "which", [bin], { timeout: 5_000 });
    return stdout.trim().split(/\r?\n/)[0] || undefined;
  } catch {
    return undefined;
  }
}

export async function probe(path: string): Promise<ProbeResult> {
  const st = statSync(path);
  const out: ProbeResult = { path, bytes: st.size, sha256: sha256File(path) };
  try {
    const { stdout } = await exec(
      "ffprobe",
      ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", path],
      { timeout: 60_000, maxBuffer: 8 * 1024 * 1024 },
    );
    const j = JSON.parse(stdout);
    const fmt = j.format ?? {};
    out.format = fmt.format_name;
    out.mime = fmt.tags?.mimetype;
    out.durationSec = fmt.duration ? Number(fmt.duration) : undefined;
    const streams: any[] = j.streams ?? [];
    const a = streams.find((s) => s.codec_type === "audio");
    const v = streams.find((s) => s.codec_type === "video" && s.disposition?.attached_pic !== 1);
    if (a) {
      out.audio = {
        codec: a.codec_name,
        sampleRate: a.sample_rate ? Number(a.sample_rate) : undefined,
        channels: a.channels ? Number(a.channels) : undefined,
        bitrate: a.bit_rate ? Number(a.bit_rate) : undefined,
      };
      if (!out.durationSec && a.duration) out.durationSec = Number(a.duration);
    }
    if (v) {
      out.video = {
        codec: v.codec_name,
        width: v.width,
        height: v.height,
        fps: v.r_frame_rate ? evalFps(v.r_frame_rate) : undefined,
      };
      if (!out.durationSec && v.duration) out.durationSec = Number(v.duration);
    }
  } catch {
    // ffprobe missing or unreadable: keep size + hash.
  }
  return out;
}

function evalFps(rate: string): number | undefined {
  const [n, d] = rate.split("/").map(Number);
  if (!n || !d) return undefined;
  return Math.round((n / d) * 100) / 100;
}

export interface LoudnessResult {
  integratedLufs?: number;
  truePeakDb?: number;
  silenceRatio?: number;
  durationSec?: number;
  clipped?: boolean;
  measured: boolean;
}

/** Measure integrated loudness (EBU R128) and the silent fraction of an audio file. */
export async function measureLoudness(path: string): Promise<LoudnessResult> {
  const result: LoudnessResult = { measured: false };
  try {
    const { stderr } = await exec(
      "ffmpeg",
      ["-hide_banner", "-nostats", "-i", path, "-af", "ebur128=peak=true,silencedetect=noise=-35dB:d=0.35", "-f", "null", "-"],
      { timeout: 180_000, maxBuffer: 16 * 1024 * 1024 },
    );
    const text = stderr;
    const I = [...text.matchAll(/I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/g)].pop();
    const peak = [...text.matchAll(/Peak:\s*(-?\d+(?:\.\d+)?)\s*dBFS/g)].pop();
    const silences = [...text.matchAll(/silence_duration:\s*(\d+(?:\.\d+)?)/g)].map((m) => Number(m[1]));
    const total = [...text.matchAll(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/g)].pop();
    if (I) result.integratedLufs = Number(I[1]);
    if (peak) result.truePeakDb = Number(peak[1]);
    if (total) result.durationSec = Number(total[1]) * 3600 + Number(total[2]) * 60 + Number(total[3]);
    if (silences.length && result.durationSec) {
      result.silenceRatio = Math.min(1, silences.reduce((a, b) => a + b, 0) / result.durationSec);
    }
    result.clipped = result.truePeakDb !== undefined && result.truePeakDb > -0.1;
    result.measured = result.integratedLufs !== undefined;
  } catch {
    // ffmpeg missing: measurement is skipped, verification reports unmeasured.
  }
  return result;
}

export interface ImageInfo {
  width?: number;
  height?: number;
  format?: string;
  bytes: number;
  sha256: string;
  aspect?: number;
}

export async function imageInfo(path: string): Promise<ImageInfo> {
  const info: ImageInfo = { bytes: statSync(path).size, sha256: sha256File(path) };
  try {
    const { stdout } = await exec("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,codec_name", "-of", "json", path], { timeout: 30_000 });
    const s = (JSON.parse(stdout).streams ?? [])[0];
    if (s) {
      info.width = s.width;
      info.height = s.height;
      info.format = s.codec_name;
      if (s.width && s.height) info.aspect = Math.round((s.width / s.height) * 1000) / 1000;
    }
  } catch {}
  return info;
}

/** Convert any audio/video into a mono 16k wav for reliable transcription uploads. */
export async function normalizeAudioForUpload(path: string, destDir: string): Promise<string> {
  mkdirSync(destDir, { recursive: true });
  const out = join(destDir, `${basename(path, extname(path))}.wav`);
  await exec("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-i", path, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", out], { timeout: 600_000 });
  return out;
}

/** Compress an oversized audio/video into Opus so it fits a chat upload limit. */
export async function compressForUpload(path: string, destDir: string, maxBytes: number): Promise<string> {
  mkdirSync(destDir, { recursive: true });
  const out = join(destDir, `${basename(path, extname(path))}.ogg`);
  await exec(
    "ffmpeg",
    ["-hide_banner", "-loglevel", "error", "-y", "-i", path, "-vn", "-c:a", "libopus", "-b:a", "32k", "-ar", "16000", "-ac", "1", out],
    { timeout: 1_800_000 },
  );
  if (statSync(out).size > maxBytes) throw new Error(`Even the compressed copy is ${statSync(out).size} bytes (limit ${maxBytes})`);
  return out;
}

export function assertFile(path: string): void {
  if (!existsSync(path)) throw new Error(`File not found: ${path}`);
  if (!statSync(path).isFile()) throw new Error(`Not a file: ${path}`);
}
