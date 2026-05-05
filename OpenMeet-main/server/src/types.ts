export interface RoomParticipant {
  socketId: string;
  displayName: string;
  roomId: string;
  joinedAt: number;
}

export interface Room {
  id: string;
  participants: Map<string, RoomParticipant>;
  createdAt: number;
  maxParticipants: number;
}

export interface ChatMessage {
  id: string;
  senderId: string;
  senderName: string;
  content: string;
  timestamp: number;
}

export interface TranscriptEntry {
  speaker: string;
  text: string;
  /** ISO-639-1 code of the language the speaker spoke in (e.g. "en", "fr", "ar"). */
  sourceLanguage: string;
  timestamp: number;
}

export interface ParticipantStats {
  name: string;
  lineCount: number;
}

/** A single finalized transcript line, as stored and returned by the API. */
export interface TranscriptLine {
  speaker: string;
  text: string;
  timestamp: number;
  sourceLanguage: string;
}

export interface MeetingSummary {
  /** Multi-paragraph plain text. Paragraphs are separated by `\n\n`. */
  summary: string;
  /** Format: "[MM:SS] Speaker: text" */
  keyPoints: string[];
  /** Format: "[MM:SS] Speaker: text" */
  actionItems: string[];
  /** Per-speaker contribution stats, sorted by lineCount desc. */
  participants: ParticipantStats[];
  participantCount: number;
  durationMinutes: number;
  transcriptCount: number;
  generatedAt: number;
  /** Full chronological dialogue, one entry per finalized transcript line. */
  transcript: TranscriptLine[];
}
