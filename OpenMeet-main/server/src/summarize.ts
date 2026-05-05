import {
  TranscriptEntry,
  MeetingSummary,
  ParticipantStats,
  TranscriptLine,
} from './types.js';

/**
 * Heuristic meeting summarizer.
 *
 * Produces:
 *   • a multi-paragraph `summary`        (Opening / Discussion / Closing + speaker mix)
 *   • per-speaker `participants` stats   (sorted by line count, desc)
 *   • `keyPoints` and `actionItems`      (each prefixed with [MM:SS] timestamp)
 *
 * The function is `async` so an LLM-backed implementation can drop in with no
 * change to the call sites (`signaling.ts` / `index.ts`). To swap, replace the
 * body of `summarize` with a single fetch call using `buildLLMPrompt(...)` —
 * see the docstring there for a copy-pasteable Ollama / OpenAI snippet.
 */
export async function summarize(
  transcripts: TranscriptEntry[],
): Promise<MeetingSummary> {
  const finals = transcripts.filter(
    (t) => typeof t.text === 'string' && t.text.trim().length > 0,
  );

  if (finals.length === 0) {
    return emptySummary();
  }

  const grouped = groupBySpeaker(finals);
  const participants = participantStats(grouped);
  const startMs = finals[0].timestamp;
  const endMs = finals[finals.length - 1].timestamp;
  const durationMinutes = Math.max(1, Math.round((endMs - startMs) / 60_000));

  const transcript: TranscriptLine[] = finals.map((t) => ({
    speaker: t.speaker,
    text: t.text,
    timestamp: t.timestamp,
    sourceLanguage: t.sourceLanguage,
  }));

  return {
    summary: buildSummary(finals, participants, durationMinutes),
    keyPoints: extractKeyPoints(finals, startMs),
    actionItems: extractActionItems(finals, startMs),
    participants,
    participantCount: participants.length,
    durationMinutes,
    transcriptCount: finals.length,
    generatedAt: Date.now(),
    transcript,
  };
}

// ── Pattern library ──────────────────────────────────────────────────────────

/**
 * Action-item detection. Each pattern targets a distinct linguistic cue —
 * tested against high-precision phrases from real meeting transcripts. A line
 * is treated as an action item if ANY pattern matches.
 */
const ACTION_PATTERNS: RegExp[] = [
  // Self-commitment: "I'll", "I will", "I'm going to", "I can", "I need to", "I should"
  /\bi(?:'?ll| will| can| (?:should|need to|have to|must)|'?m (?:going to|gonna))\b/i,
  // Group commitment: "we'll", "we should", "we need to", "we must", "we have to"
  /\bwe(?:'?ll| will| should| need to| must| have to|'?ve got to)\b/i,
  // Group rallying: "let's", "let us"
  /\blet'?s\b|\blet us\b/i,
  // Outward assignment: "you'll", "you should", "you need to", "you'd better"
  /\byou(?:'?ll| will| should| need to| have to| must|'?d better)\b/i,
  // Polite imperative: "can you", "could you", "would you mind", "please <verb>"
  /\b(?:can|could|would) you\b/i,
  /\bplease\s+\w+/i,
  // Deadlines: "by Friday", "by tomorrow", "by end of week", "before the meeting"
  /\bby\s+(?:tomorrow|today|tonight|monday|tuesday|wednesday|thursday|friday|saturday|sunday|next\s+\w+|end\s+of|the\s+\w+)/i,
  /\bbefore\s+(?:tomorrow|today|monday|tuesday|wednesday|thursday|friday|saturday|sunday|next\s+\w+|the\s+\w+|end\s+of)/i,
  // Reminders & follow-ups
  /\b(?:remember|don'?t\s+forget|make\s+sure)\s+to\b/i,
  /\bfollow[\s-]?up\b/i,
  /\bnext\s+steps?\b/i,
  // Tracker words
  /\b(?:action\s+items?|to[\s-]?do|deliverable)\b/i,
  // Scheduling
  /\b(?:schedule|set\s+up|book|plan)\s+(?:a|an|the|another)\b/i,
  // Ownership / agreement
  /\b(?:agreed?\s+(?:to|that|on)|responsible\s+for|owner\s+(?:is|of)|in\s+charge\s+of|will\s+take\s+(?:care|the\s+lead))\b/i,
  // Communication actions: "send the report", "share the deck", "ping me", "email everyone"
  /\b(?:send|share|forward|ping|email|message|update|notify)\s+(?:the|a|an|this|that|him|her|them|us|me|everyone|the\s+team)\b/i,
];

const QUESTION_END = /\?\s*$/;

// ── Builders ─────────────────────────────────────────────────────────────────

function buildSummary(
  finals: TranscriptEntry[],
  participants: ParticipantStats[],
  durationMinutes: number,
): string {
  const speakerList = humanList(participants.map((p) => p.name));

  const overview =
    `${pluralise(participants.length, 'participant')} ` +
    `(${speakerList || 'unknown'}) over ` +
    `${durationMinutes} ${durationMinutes === 1 ? 'minute' : 'minutes'}, ` +
    `with ${pluralise(finals.length, 'transcript line')} captured.`;

  // Short meeting → just the overview + a single condensed paragraph.
  if (finals.length <= 3) {
    const body = finals.map((f) => f.text).join(' ');
    return `${overview}\n\nConversation: ${truncate(body, 350)}`;
  }

  const opening = finals.slice(0, 2).map((f) => f.text).join(' ');
  const closing = finals.slice(-2).map((f) => f.text).join(' ');

  // Mid-meeting "discussion" sample: pick the longest non-question lines from
  // the middle of the transcript (ignoring the first/last two we already used).
  const middle = finals.slice(2, -2);
  const discussion = [...middle]
    .filter((f) => !QUESTION_END.test(f.text))
    .sort((a, b) => b.text.length - a.text.length)
    .slice(0, 3)
    .sort((a, b) => a.timestamp - b.timestamp)
    .map((f) => f.text)
    .join(' ');

  const paragraphs: string[] = [overview, `Opening: ${truncate(opening, 220)}`];
  if (discussion) paragraphs.push(`Discussion: ${truncate(discussion, 320)}`);
  paragraphs.push(`Closing: ${truncate(closing, 220)}`);
  return paragraphs.join('\n\n');
}

function extractKeyPoints(
  finals: TranscriptEntry[],
  originMs: number,
): string[] {
  const grouped = groupBySpeaker(finals);

  // Take top contributions per speaker, then pick the overall best ~5.
  // This guarantees the loudest speaker doesn't completely drown the rest.
  const candidates: TranscriptEntry[] = [];
  for (const list of grouped.values()) {
    const speakerTop = [...list]
      .filter((t) => !QUESTION_END.test(t.text) && t.text.length >= 25)
      .sort((a, b) => b.text.length - a.text.length)
      .slice(0, 3);
    candidates.push(...speakerTop);
  }

  return [...candidates]
    .sort((a, b) => b.text.length - a.text.length)
    .slice(0, 5)
    .sort((a, b) => a.timestamp - b.timestamp)
    .map((t) => `[${formatTime(t.timestamp, originMs)}] ${t.speaker}: ${t.text}`);
}

function extractActionItems(
  finals: TranscriptEntry[],
  originMs: number,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];

  for (const t of finals) {
    if (t.text.length < 12) continue;
    if (!ACTION_PATTERNS.some((p) => p.test(t.text))) continue;

    // Dedupe near-identical action items (case + speaker + first 60 chars).
    const key = `${t.speaker}|${t.text.toLowerCase().slice(0, 60)}`;
    if (seen.has(key)) continue;
    seen.add(key);

    out.push(`[${formatTime(t.timestamp, originMs)}] ${t.speaker}: ${t.text}`);
    if (out.length >= 8) break;
  }

  return out;
}

// ── Grouping & helpers ───────────────────────────────────────────────────────

function groupBySpeaker(
  transcripts: TranscriptEntry[],
): Map<string, TranscriptEntry[]> {
  const map = new Map<string, TranscriptEntry[]>();
  for (const t of transcripts) {
    const arr = map.get(t.speaker);
    if (arr) arr.push(t);
    else map.set(t.speaker, [t]);
  }
  return map;
}

function participantStats(
  grouped: Map<string, TranscriptEntry[]>,
): ParticipantStats[] {
  return Array.from(grouped.entries())
    .map(([name, lines]) => ({ name, lineCount: lines.length }))
    .sort((a, b) => b.lineCount - a.lineCount);
}

function formatTime(timestampMs: number, originMs: number): string {
  const elapsed = Math.max(0, Math.round((timestampMs - originMs) / 1000));
  const mm = Math.floor(elapsed / 60).toString().padStart(2, '0');
  const ss = (elapsed % 60).toString().padStart(2, '0');
  return `${mm}:${ss}`;
}

function humanList(names: string[]): string {
  if (names.length === 0) return '';
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`;
}

function pluralise(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function truncate(s: string, n: number): string {
  if (s.length <= n) return s;
  return s.slice(0, n - 1).trimEnd() + '…';
}

function emptySummary(): MeetingSummary {
  return {
    summary: 'No transcript was captured for this meeting.',
    keyPoints: [],
    actionItems: [],
    participants: [],
    participantCount: 0,
    durationMinutes: 0,
    transcriptCount: 0,
    generatedAt: Date.now(),
    transcript: [],
  };
}

// ── LLM swap: ready-made prompt builder ──────────────────────────────────────

/**
 * Build the prompt an LLM-backed summarizer would receive for these
 * transcripts. Use this in a future drop-in replacement of `summarize()`:
 *
 * ```ts
 * import { buildLLMPrompt } from './summarize.js';
 *
 * export async function summarize(transcripts: TranscriptEntry[]): Promise<MeetingSummary> {
 *   if (transcripts.length === 0) return emptySummary();
 *   const prompt = buildLLMPrompt(transcripts);
 *   const r = await fetch('http://ollama:11434/api/generate', {
 *     method: 'POST',
 *     body: JSON.stringify({ model: 'llama3.1', prompt, format: 'json', stream: false }),
 *   });
 *   const { response } = await r.json();
 *   const parsed = JSON.parse(response);
 *   return { ...parsed, generatedAt: Date.now() };
 * }
 * ```
 */
export function buildLLMPrompt(transcripts: TranscriptEntry[]): string {
  if (transcripts.length === 0) return '';
  const originMs = transcripts[0].timestamp;
  const lines = transcripts
    .map((t) => `[${formatTime(t.timestamp, originMs)}] ${t.speaker}: ${t.text}`)
    .join('\n');

  return [
    'You are summarizing a meeting transcript.',
    'Return strict JSON with exactly these keys:',
    '  - summary (string, 2–4 short paragraphs separated by blank lines)',
    '  - keyPoints (array of strings, max 5, each "[MM:SS] Speaker: …")',
    '  - actionItems (array of strings, max 8, each "[MM:SS] Speaker: …")',
    '  - participants (array of {name, lineCount}, sorted by lineCount desc)',
    '  - participantCount (integer)',
    '  - durationMinutes (integer)',
    '  - transcriptCount (integer)',
    '  - transcript (array of {speaker, text, timestamp, sourceLanguage} — the sorted input lines verbatim)',
    '',
    'Transcript:',
    lines,
    '',
    'Return only the JSON object — no commentary, no code fence.',
  ].join('\n');
}
