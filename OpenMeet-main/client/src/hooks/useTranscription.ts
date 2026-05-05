import { useEffect, useRef, useState } from 'react';

/**
 * Owns the transcription WebSocket end-to-end:
 *   • captures local mic → 16 kHz mono int16 PCM in 1 s chunks
 *   • streams chunks to the Whisper service while CC is enabled
 *   • normalizes inbound messages into { speaker, text, isFinal }
 *   • reconnects with exponential backoff on disconnect
 *   • suspends audio capture when CC is toggled off
 */

const TRANSCRIPTION_WS_URL: string =
  (import.meta as any).env?.VITE_TRANSCRIPTION_WS_URL ||
  'ws://localhost:8000';

const TARGET_SR = 16_000;
const CHUNK_SAMPLES = TARGET_SR;                 // 1 s chunks
const RECONNECT_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000];

export type TranscriptionStatus =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'reconnecting';

export interface NormalizedTranscript {
  speaker: string;
  text: string;
  isFinal: boolean;
}

interface UseTranscriptionArgs {
  localStream: MediaStream | null;
  displayName: string;
  enabled: boolean;
  /** ISO-639-1 of the user's preferred language. Used as a hint to Whisper. */
  language: string;
  onTranscript: (item: NormalizedTranscript) => void;
}

export function useTranscription({
  localStream,
  displayName,
  enabled,
  language,
  onTranscript,
}: UseTranscriptionArgs): { status: TranscriptionStatus } {
  const [status, setStatus] = useState<TranscriptionStatus>('idle');

  // Refs so inner closures see the latest values without re-running effects.
  const enabledRef = useRef(enabled);
  const displayNameRef = useRef(displayName);
  const onTranscriptRef = useRef(onTranscript);
  const languageRef = useRef(language);
  const ctxRef = useRef<AudioContext | null>(null);

  useEffect(() => { enabledRef.current = enabled; }, [enabled]);
  useEffect(() => { displayNameRef.current = displayName; }, [displayName]);
  useEffect(() => { onTranscriptRef.current = onTranscript; }, [onTranscript]);
  useEffect(() => { languageRef.current = language; }, [language]);

  // Suspend / resume the audio graph in response to the CC toggle.
  // The WS itself stays open — only the audio pipeline pauses.
  useEffect(() => {
    const ctx = ctxRef.current;
    if (!ctx) return;
    if (enabled) ctx.resume().catch(() => {});
    else ctx.suspend().catch(() => {});
  }, [enabled]);

  // Main connect/capture/reconnect lifecycle.
  useEffect(() => {
    if (!localStream) return;

    let ws: WebSocket | null = null;
    let proc: ScriptProcessorNode | null = null;
    let source: MediaStreamAudioSourceNode | null = null;
    let reconnectTimer: number | null = null;
    let attempt = 0;
    let cancelled = false;
    let pending: Float32Array[] = [];
    let pendingLen = 0;

    const setupAudio = () => {
      if (ctxRef.current) return;
      const audioTrack = localStream.getAudioTracks()[0];
      if (!audioTrack) return;

      const ctx = new AudioContext({ sampleRate: TARGET_SR });
      ctxRef.current = ctx;

      source = ctx.createMediaStreamSource(new MediaStream([audioTrack]));
      proc = ctx.createScriptProcessor(4096, 1, 1);

      proc.onaudioprocess = (ev) => {
        if (!enabledRef.current) return;                  // CC off → skip
        if (!ws || ws.readyState !== WebSocket.OPEN) return;

        const input = ev.inputBuffer.getChannelData(0);
        pending.push(new Float32Array(input));
        pendingLen += input.length;

        if (pendingLen >= CHUNK_SAMPLES) {
          const merged = mergeFloat32(pending, pendingLen);
          pending = [];
          pendingLen = 0;
          ws.send(floatTo16BitPCM(merged));
        }
      };

      source.connect(proc);
      proc.connect(ctx.destination);

      // Initial state: if CC was toggled off before audio booted, suspend now.
      if (!enabledRef.current) ctx.suspend().catch(() => {});
    };

    const connect = () => {
      if (cancelled) return;
      setStatus(attempt === 0 ? 'connecting' : 'reconnecting');

      ws = new WebSocket(
        `${TRANSCRIPTION_WS_URL}/ws/transcribe/${crypto.randomUUID()}`,
      );
      ws.binaryType = 'arraybuffer';

      ws.onopen = () => {
        if (cancelled) return;
        attempt = 0;
        setStatus('connected');
        try {
          ws!.send(JSON.stringify({
            action: 'start',
            sample_rate: TARGET_SR,
            language: languageRef.current,   // Whisper transcribes in this language
          }));
        } catch {}
        setupAudio();
      };

      ws.onmessage = (ev) => {
        let raw: unknown;
        try { raw = JSON.parse(ev.data); } catch { return; }
        for (const item of normalizeTranscript(raw, displayNameRef.current)) {
          onTranscriptRef.current(item);
        }
      };

      ws.onerror = () => { /* let onclose handle the retry */ };

      ws.onclose = () => {
        ws = null;
        if (cancelled) return;

        // Drop any half-buffered samples — they belong to the dead session.
        pending = [];
        pendingLen = 0;

        const delay =
          RECONNECT_DELAYS_MS[Math.min(attempt, RECONNECT_DELAYS_MS.length - 1)];
        attempt += 1;
        setStatus('reconnecting');
        reconnectTimer = window.setTimeout(connect, delay);
      };
    };

    connect();

    return () => {
      cancelled = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      try { ws?.send(JSON.stringify({ action: 'stop' })); } catch {}
      try { ws?.close(); } catch {}
      try { proc?.disconnect(); } catch {}
      try { source?.disconnect(); } catch {}
      try { ctxRef.current?.close(); } catch {}
      ctxRef.current = null;
      setStatus('idle');
    };
  }, [localStream]);

  return { status };
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Normalize any supported WS payload into a flat list.
 * Shape 1 (minimal):     { text, is_final? }
 * Shape 2 (full Whisper):{ type: "partial"|"final", is_final?, segments: [{text, ...}] }
 * Pong / error / malformed → [].
 */
function normalizeTranscript(
  raw: unknown,
  fallbackSpeaker: string,
): NormalizedTranscript[] {
  if (!raw || typeof raw !== 'object') return [];
  const msg = raw as Record<string, any>;

  if (Array.isArray(msg.segments)) {
    const isFinal = msg.type === 'final' || !!msg.is_final;
    const out: NormalizedTranscript[] = [];
    for (const s of msg.segments) {
      const text = typeof s?.text === 'string' ? s.text.trim() : '';
      if (!text) continue;
      out.push({ speaker: fallbackSpeaker, text, isFinal });
    }
    return out;
  }

  if (typeof msg.text === 'string') {
    const text = msg.text.trim();
    if (!text) return [];
    const speaker =
      typeof msg.speaker === 'string' && msg.speaker ? msg.speaker : fallbackSpeaker;
    const isFinal = msg.is_final === undefined ? true : !!msg.is_final;
    return [{ speaker, text, isFinal }];
  }

  return [];
}

function mergeFloat32(chunks: Float32Array[], total: number): Float32Array {
  const out = new Float32Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

function floatTo16BitPCM(input: Float32Array): ArrayBuffer {
  const buf = new ArrayBuffer(input.length * 2);
  const view = new DataView(buf);
  for (let i = 0; i < input.length; i++) {
    const s = Math.max(-1, Math.min(1, input[i]));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return buf;
}
