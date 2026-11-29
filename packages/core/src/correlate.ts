import type { ChannelMessage } from "./types.js";

/**
 * Correlation between what we sent and what Instinct sent back.
 *
 * Two independent signals are available on a chat that can hold several jobs in
 * flight:
 *
 *  - the `[[JOB:<token>]]` tag we ask Instinct to echo, and
 *  - the platform's reply threading (`reply_to`).
 *
 * Neither is complete on its own in practice. Instinct echoes the tag reliably
 * but its *attachments* arrive with no text at all, and Telegram's documents
 * frequently arrive without `reply_to`. So each signal is used as a filter only
 * where it actually discriminates, and never to throw away a file.
 */

/** Some bridges write a placeholder instead of an empty string for caption-less media. */
const EMPTY_MARKERS = new Set(["", "[empty]", "(empty)", "empty", "null", "none"]);

export function hasVisibleText(m: ChannelMessage): boolean {
  const t = (m.text ?? "").trim();
  return t.length > 0 && !EMPTY_MARKERS.has(t.toLowerCase());
}

/**
 * Keep token-tagged messages plus every attachment.
 *
 * When Instinct echoes the tag, untagged *chatter* is dropped (that is another
 * job's conversation). Attachments are never dropped: the artifact is the
 * deliverable and carries no text. When the tag is not echoed at all we keep
 * everything after the baseline and rely on ordering.
 */
export function keepForToken(msgs: ChannelMessage[], token?: string): ChannelMessage[] {
  if (!token) return msgs;
  const tagged = msgs.filter((m) => (m.text ?? "").includes(token));
  if (!tagged.length) return msgs;
  return msgs.filter((m) => (m.text ?? "").includes(token) || m.kind !== "text");
}

/**
 * Drop messages that provably belong to another job.
 *
 * A message whose `reply_to` points at one of our sent ids is ours. A message
 * with no `reply_to` is ambiguous on this platform, so it stays.
 */
export function keepForReplyTo(msgs: ChannelMessage[], sentIds?: string[]): ChannelMessage[] {
  if (!sentIds?.length) return msgs;
  const wanted = new Set(sentIds);
  return msgs.filter((m) => !m.replyTo || wanted.has(m.replyTo));
}

/**
 * Narrow candidate artifacts to this job when the artifact names itself.
 *
 * Correlation deliberately keeps every attachment, because the deliverable
 * carries no text. On a chat shared by two jobs that means both jobs see both
 * files — and whichever one is taken last is written under the wrong job's name.
 * Reproduced live: two transcriptions in flight, both marked `done`, both
 * holding the same Arabic transcript while one of them was the English file.
 *
 * Instinct names the artifact after the token we sent (`<token>.md`), so when
 * any candidate carries the token in its filename that set is unambiguous and
 * is the only one considered. If none does, every candidate is kept: guessing
 * would be worse than the status quo.
 */
export function pickForToken<T extends { fileName?: string; text?: string }>(msgs: T[], token?: string): T[] {
  if (!token) return msgs;
  const tagged = msgs.filter((m) => `${m.fileName ?? ""} ${m.text ?? ""}`.includes(token));
  return tagged.length ? tagged : msgs;
}

/** Both filters, in the order the channel applies them. */
export function correlate(msgs: ChannelMessage[], opts: { token?: string; sentIds?: string[] }): ChannelMessage[] {
  return keepForReplyTo(keepForToken(msgs, opts.token), opts.sentIds);
}
