import { Server as SocketServer, Socket } from 'socket.io';
import {
  Room,
  RoomParticipant,
  ChatMessage,
  TranscriptEntry,
  MeetingSummary,
} from './types.js';
import { summarize } from './summarize.js';

const rooms = new Map<string, Room>();
const transcripts = new Map<string, TranscriptEntry[]>();
const summaries = new Map<string, MeetingSummary>();

const MAX_PARTICIPANTS = 4;
const SUMMARY_TTL_MS = 60 * 60 * 1000; // 1h
const MAX_TRANSCRIPTS_PER_ROOM = 5_000; // safety cap
const MAX_TRANSCRIPT_CHARS = 1000;     // per-line cap to bound memory
const SUPPORTED_LANGUAGES = new Set(['en', 'fr', 'ar']);
const DEFAULT_LANGUAGE = 'en';

export function setupSignaling(io: SocketServer): void {
  io.on('connection', (socket: Socket) => {
    console.log(`[Connect] ${socket.id}`);

    socket.on('join-room', ({ roomId, displayName }: { roomId: string; displayName: string }) => {
      let room = rooms.get(roomId);

      if (!room) {
        room = {
          id: roomId,
          participants: new Map(),
          createdAt: Date.now(),
          maxParticipants: MAX_PARTICIPANTS,
        };
        rooms.set(roomId, room);
        // A new meeting wipes any stale summary/transcript from a previous use of this id.
        transcripts.delete(roomId);
        summaries.delete(roomId);
        console.log(`[Room Created] ${roomId}`);
      }

      if (room.participants.size >= room.maxParticipants) {
        socket.emit('room-full');
        return;
      }

      const participant: RoomParticipant = {
        socketId: socket.id,
        displayName,
        roomId,
        joinedAt: Date.now(),
      };

      const existingParticipants = Array.from(room.participants.values()).map(p => ({
        socketId: p.socketId,
        displayName: p.displayName,
      }));

      room.participants.set(socket.id, participant);
      socket.join(roomId);

      socket.emit('existing-participants', existingParticipants);
      socket.to(roomId).emit('user-joined', {
        socketId: socket.id,
        displayName,
      });

      console.log(`[Join] ${displayName} (${socket.id}) -> ${roomId} (${room.participants.size}/${MAX_PARTICIPANTS})`);
    });

    socket.on('offer', ({ targetId, sdp }: { targetId: string; sdp: RTCSessionDescriptionInit }) => {
      socket.to(targetId).emit('offer', { senderId: socket.id, sdp });
    });

    socket.on('answer', ({ targetId, sdp }: { targetId: string; sdp: RTCSessionDescriptionInit }) => {
      socket.to(targetId).emit('answer', { senderId: socket.id, sdp });
    });

    socket.on('ice-candidate', ({ targetId, candidate }: { targetId: string; candidate: RTCIceCandidateInit }) => {
      socket.to(targetId).emit('ice-candidate', { senderId: socket.id, candidate });
    });

    socket.on('chat-message', ({ roomId, content }: { roomId: string; content: string }) => {
      const room = rooms.get(roomId);
      if (!room) return;
      const participant = room.participants.get(socket.id);
      if (!participant) return;

      const message: ChatMessage = {
        id: `${socket.id}-${Date.now()}`,
        senderId: socket.id,
        senderName: participant.displayName,
        content,
        timestamp: Date.now(),
      };
      io.to(roomId).emit('chat-message', message);
    });

    // ── Transcripts ────────────────────────────────────────────────────────
    // Browsers emit ONE event per finalized transcript line. The `speaker`
    // is always derived server-side from the socket's room membership — any
    // `speaker` field the client sends is intentionally ignored to prevent
    // impersonation. The text is then fanned out to OTHER peers in the room
    // (sender excluded) so each listener can translate it locally.
    socket.on(
      'transcript:final',
      (payload: { text?: string; sourceLanguage?: string }) => {
        const ctx = findParticipantContext(socket.id);
        if (!ctx) return;

        // Bound input size BEFORE any further processing (cheap defence vs. OOM).
        let text = typeof payload?.text === 'string' ? payload.text : '';
        if (text.length > MAX_TRANSCRIPT_CHARS) {
          text = text.slice(0, MAX_TRANSCRIPT_CHARS);
        }
        text = text.trim();
        if (!text) return;

        const sourceLanguage =
          typeof payload?.sourceLanguage === 'string' &&
          SUPPORTED_LANGUAGES.has(payload.sourceLanguage)
            ? payload.sourceLanguage
            : DEFAULT_LANGUAGE;

        const entry: TranscriptEntry = {
          speaker: ctx.displayName,
          text,
          sourceLanguage,
          timestamp: Date.now(),
        };

        const list = transcripts.get(ctx.roomId) || [];
        if (list.length < MAX_TRANSCRIPTS_PER_ROOM) {
          list.push(entry);
          transcripts.set(ctx.roomId, list);
        }

        // Fan out to OTHER peers (excludes sender → no echo on speaker's own UI).
        socket.to(ctx.roomId).emit('transcript:final', {
          speaker: entry.speaker,
          text: entry.text,
          sourceLanguage: entry.sourceLanguage,
          isFinal: true,
          timestamp: entry.timestamp,
        });
      },
    );

    socket.on('disconnect', async () => {
      for (const [roomId, room] of rooms.entries()) {
        if (!room.participants.has(socket.id)) continue;

        const participant = room.participants.get(socket.id)!;
        room.participants.delete(socket.id);

        socket.to(roomId).emit('user-left', {
          socketId: socket.id,
          displayName: participant.displayName,
        });

        console.log(`[Leave] ${participant.displayName} (${socket.id}) <- ${roomId} (${room.participants.size}/${MAX_PARTICIPANTS})`);

        if (room.participants.size === 0) {
          rooms.delete(roomId);
          console.log(`[Room Deleted] ${roomId}`);
          await finalizeMeeting(roomId);
        }
        break;
      }
    });
  });
}

// ── Lifecycle helpers ─────────────────────────────────────────────────────────

async function finalizeMeeting(roomId: string): Promise<void> {
  const captured = transcripts.get(roomId);
  if (!captured || captured.length === 0) {
    transcripts.delete(roomId);
    return;
  }

  try {
    const summary = await summarize(captured);
    summaries.set(roomId, summary);
    console.log(
      `[Summary] Generated for ${roomId} ` +
      `(${captured.length} lines, ${summary.actionItems.length} actions)`,
    );
  } catch (err) {
    console.error(`[Summary] Failed for ${roomId}:`, err);
  }

  setTimeout(() => {
    summaries.delete(roomId);
    transcripts.delete(roomId);
  }, SUMMARY_TTL_MS);
}

function findParticipantContext(
  socketId: string,
): { roomId: string; displayName: string } | null {
  for (const [roomId, room] of rooms.entries()) {
    const p = room.participants.get(socketId);
    if (p) return { roomId, displayName: p.displayName };
  }
  return null;
}

// ── Public getters (used by the HTTP layer) ───────────────────────────────────

export function getSummary(roomId: string): MeetingSummary | undefined {
  return summaries.get(roomId);
}

export function getTranscripts(roomId: string): TranscriptEntry[] | undefined {
  return transcripts.get(roomId);
}

export function getRoomStats() {
  const stats: Record<string, number> = {};
  for (const [roomId, room] of rooms.entries()) {
    stats[roomId] = room.participants.size;
  }
  return stats;
}
