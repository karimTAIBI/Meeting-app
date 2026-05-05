import Anthropic from "@anthropic-ai/sdk";

// ── Types ────────────────────────────────────────────────────────────────────

export interface TranscriptEntry {
  speaker: string;
  text: string;
  timestamp: number; // milliseconds from meeting start
}

export interface MeetingReport {
  dialogue: string[];   // ["[MM:SS] SPEAKER: text", ...]
  summary: string;      // short paragraph
  notes: string[];      // key discussion points
  actions: string[];    // "Person → Task"
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function formatTimestamp(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function buildDialogue(transcripts: TranscriptEntry[]): string[] {
  const sorted = [...transcripts].sort((a, b) => a.timestamp - b.timestamp);

  // Remove consecutive duplicate lines from the same speaker
  const deduped: TranscriptEntry[] = [];
  for (const entry of sorted) {
    const prev = deduped[deduped.length - 1];
    if (prev && prev.speaker === entry.speaker && prev.text === entry.text) {
      continue;
    }
    deduped.push(entry);
  }

  return deduped.map(
    ({ timestamp, speaker, text }) =>
      `[${formatTimestamp(timestamp)}] ${speaker}: ${text}`
  );
}

// ── Main function ─────────────────────────────────────────────────────────────

export async function generateMeetingReport(
  transcripts: TranscriptEntry[]
): Promise<MeetingReport> {
  if (transcripts.length === 0) {
    return { dialogue: [], summary: "No content.", notes: [], actions: [] };
  }

  const client = new Anthropic();

  const dialogue = buildDialogue(transcripts);
  const dialogueText = dialogue.join("\n");

  const response = await client.messages.create({
    model: "claude-opus-4-7",
    max_tokens: 2048,
    thinking: { type: "adaptive" },
    system: `You are a meeting analyst. Given a meeting transcript, return a JSON object with exactly three keys:
- "summary": a 2–3 sentence paragraph describing what the meeting was about.
- "notes": an array of strings, each a concise key discussion point.
- "actions": an array of strings, each formatted as "Person → Task".

Return only valid JSON. No markdown, no code fences.`,
    messages: [
      {
        role: "user",
        content: `Analyse this meeting transcript:\n\n${dialogueText}`,
      },
    ],
  });

  // Extract the text block (thinking blocks appear first — skip them)
  const textBlock = response.content.find((b) => b.type === "text");
  if (!textBlock || textBlock.type !== "text") {
    throw new Error("Claude returned no text content.");
  }

  let parsed: { summary: string; notes: string[]; actions: string[] };
  try {
    parsed = JSON.parse(textBlock.text);
  } catch {
    throw new Error(`Failed to parse Claude response as JSON:\n${textBlock.text}`);
  }

  return {
    dialogue,
    summary: parsed.summary ?? "",
    notes: parsed.notes ?? [],
    actions: parsed.actions ?? [],
  };
}

// ── Demo ──────────────────────────────────────────────────────────────────────

async function main() {
  const transcripts: TranscriptEntry[] = [
    { speaker: "Ali",  text: "we should start the project",      timestamp: 1000 },
    { speaker: "Sara", text: "I will design the UI",             timestamp: 2000 },
    { speaker: "Ali",  text: "I'll handle the backend API",      timestamp: 4000 },
    { speaker: "Sara", text: "when is the deadline?",            timestamp: 6000 },
    { speaker: "Ali",  text: "we target end of next sprint",     timestamp: 8000 },
    { speaker: "Sara", text: "I'll also write the test suite",   timestamp: 10000 },
  ];

  console.log("Generating meeting report…\n");
  const report = await generateMeetingReport(transcripts);

  console.log("=== FULL DIALOGUE ===");
  report.dialogue.forEach((line) => console.log(line));

  console.log("\n=== SUMMARY ===");
  console.log(report.summary);

  console.log("\n=== IMPORTANT NOTES ===");
  report.notes.forEach((note) => console.log(`• ${note}`));

  console.log("\n=== ACTION ITEMS ===");
  report.actions.forEach((action) => console.log(`• ${action}`));
}

main().catch(console.error);
