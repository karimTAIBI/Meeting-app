import express from 'express';
import { createServer } from 'http';
import { Server as SocketServer } from 'socket.io';
import cors from 'cors';
import {
  setupSignaling,
  getRoomStats,
  getSummary,
  getTranscripts,
} from './signaling.js';
import { summarize } from './summarize.js';

const PORT = parseInt(process.env.PORT || '3001', 10);
const CORS_ORIGIN = process.env.CORS_ORIGIN || '*';

const app = express();
app.use(cors({ origin: CORS_ORIGIN }));
app.use(express.json());

const httpServer = createServer(app);
const io = new SocketServer(httpServer, {
  cors: { origin: CORS_ORIGIN, methods: ['GET', 'POST'] },
  transports: ['websocket', 'polling'],
});

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', uptime: process.uptime() });
});

app.get('/api/rooms', (_req, res) => {
  res.json(getRoomStats());
});

app.get('/api/meetings/:roomId/summary', async (req, res) => {
  const { roomId } = req.params;

  // 1. Cached summary (set when the room emptied) — fastest path.
  const cached = getSummary(roomId);
  if (cached) return res.json(cached);

  // 2. Transcripts still in memory (room may still be active, or summary
  //    expired). Compute on demand.
  const trans = getTranscripts(roomId);
  if (trans && trans.length > 0) {
    const summary = await summarize(trans);
    return res.json(summary);
  }

  res.status(404).json({ error: 'No transcript or summary for this room.' });
});

setupSignaling(io);

httpServer.listen(PORT, () => {
  console.log(`\n🚀 OpenMeet Signaling Server running on port ${PORT}\n`);
});
