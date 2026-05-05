import { useEffect, useState } from 'react';

// ── Types ────────────────────────────────────────────────────────────────────

interface TranscriptLine {
  speaker: string;
  text: string;
  timestamp: number;
  sourceLanguage: string;
}

interface ParticipantStats {
  name: string;
  lineCount: number;
}

interface MeetingData {
  summary: string;
  keyPoints: string[];
  actionItems: string[];
  participants?: ParticipantStats[];
  participantCount: number;
  durationMinutes: number;
  transcriptCount: number;
  generatedAt: number;
  transcript?: TranscriptLine[];
}

interface Props {
  roomId: string;
  onClose: () => void;
}

// ── Constants ────────────────────────────────────────────────────────────────

const SIGNALING_URL =
  (import.meta as any).env?.VITE_SIGNALING_URL ||
  window.location.origin.replace(/:\d+$/, ':3001');

type TabId = 'dialogue' | 'summary' | 'notes' | 'actions';

/** Thin left-border accent colors, one per speaker (up to 6). */
const SPEAKER_COLORS = [
  '#ffffff',
  '#4a90d9',
  '#5cb85c',
  '#e8943a',
  '#9b59b6',
  '#e74c3c',
];

// ── Helpers ──────────────────────────────────────────────────────────────────

function relativeTime(timestampMs: number, originMs: number): string {
  const elapsed = Math.max(0, Math.round((timestampMs - originMs) / 1000));
  const mm = Math.floor(elapsed / 60).toString().padStart(2, '0');
  const ss = (elapsed % 60).toString().padStart(2, '0');
  return `${mm}:${ss}`;
}

/**
 * Parse "[MM:SS] Speaker: text" strings produced by the backend.
 * Falls back gracefully if the format doesn't match.
 */
function parseAnnotated(line: string): { time: string; speaker: string; text: string } {
  const m = line.match(/^\[(\d{2}:\d{2})\]\s+(.+?):\s+(.+)$/s);
  if (m) return { time: m[1], speaker: m[2], text: m[3] };
  return { time: '', speaker: '', text: line };
}

function splitParagraphs(s: string): string[] {
  return s.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
}

function buildSpeakerIndex(participants: ParticipantStats[]): Map<string, number> {
  const map = new Map<string, number>();
  participants.forEach((p, i) => map.set(p.name, i));
  return map;
}

function copyText(text: string, onDone: () => void): void {
  navigator.clipboard.writeText(text).then(onDone).catch(onDone);
}

function downloadJSON(data: MeetingData, roomId: string): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `meeting-${roomId}-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

// ── Main component ───────────────────────────────────────────────────────────

export default function MeetingSummary({ roomId, onClose }: Props) {
  const [data, setData] = useState<MeetingData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<TabId>('dialogue');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let attempt = 0;
    const MAX_ATTEMPTS = 5;
    const url = `${SIGNALING_URL}/api/meetings/${encodeURIComponent(roomId)}/summary`;

    const fetchOnce = async () => {
      try {
        const res = await fetch(url);
        if (cancelled) return;

        if (res.status === 404 && attempt < MAX_ATTEMPTS) {
          attempt += 1;
          setTimeout(fetchOnce, 600);
          return;
        }
        if (!res.ok) {
          setError(`No summary available (HTTP ${res.status}).`);
          setLoading(false);
          return;
        }
        const json: MeetingData = await res.json();
        setData(json);
        setLoading(false);
        // Default to summary tab when there is no dialogue yet
        if (!json.transcript || json.transcript.length === 0) {
          setActiveTab('summary');
        }
      } catch (e: any) {
        if (cancelled) return;
        setError(e?.message || 'Network error');
        setLoading(false);
      }
    };

    fetchOnce();
    return () => { cancelled = true; };
  }, [roomId]);

  const speakerIndex = buildSpeakerIndex(data?.participants ?? []);
  const originMs = data?.transcript?.[0]?.timestamp ?? 0;

  const handleCopyDialogue = () => {
    if (!data?.transcript?.length) return;
    const text = data.transcript
      .map((t) => `[${relativeTime(t.timestamp, originMs)}] ${t.speaker}: ${t.text}`)
      .join('\n');
    copyText(text, () => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };

  const tabs: { id: TabId; label: string; count?: number }[] = [
    { id: 'dialogue',  label: 'Full Dialogue',    count: data?.transcriptCount },
    { id: 'summary',   label: 'Summary' },
    { id: 'notes',     label: 'Important Notes',  count: data?.keyPoints.length },
    { id: 'actions',   label: 'Action Items',     count: data?.actionItems.length },
  ];

  return (
    <div className="summary-screen">
      <div className="summary-card">

        {/* ── Header ── */}
        <div className="summary-header">
          <div>
            <h1>Meeting Intelligence</h1>
            <span className="summary-room-id">{roomId}</span>
          </div>
          {data && (
            <div className="summary-export-row">
              <button
                className="summary-export-btn"
                onClick={handleCopyDialogue}
                disabled={!data.transcript?.length}
                title="Copy full dialogue to clipboard"
              >
                {copied ? '✓ COPIED' : 'COPY DIALOGUE'}
              </button>
              <button
                className="summary-export-btn"
                onClick={() => downloadJSON(data, roomId)}
                title="Download meeting data as JSON"
              >
                DOWNLOAD JSON
              </button>
            </div>
          )}
        </div>

        {/* ── States ── */}
        {loading && (
          <div className="summary-loading">Generating meeting intelligence…</div>
        )}

        {error && !loading && (
          <div className="summary-empty">
            <p>{error}</p>
            <p className="summary-empty-hint">
              No transcript was captured, or the summary has already expired.
            </p>
          </div>
        )}

        {/* ── Content ── */}
        {data && !loading && (
          <>
            {/* Meta strip */}
            <div className="summary-meta">
              <span>{data.participantCount} participant{data.participantCount !== 1 ? 's' : ''}</span>
              <span>·</span>
              <span>{data.durationMinutes} min</span>
              <span>·</span>
              <span>{data.transcriptCount} lines</span>
              {data.generatedAt ? (
                <>
                  <span>·</span>
                  <span>{new Date(data.generatedAt).toLocaleTimeString()}</span>
                </>
              ) : null}
            </div>

            {/* Speaker strip */}
            {data.participants && data.participants.length > 0 && (
              <div className="summary-participants">
                {data.participants.map((p, i) => (
                  <span
                    key={p.name}
                    className="summary-participant"
                    style={{ borderLeftColor: SPEAKER_COLORS[i % SPEAKER_COLORS.length] }}
                  >
                    {p.name} <em>({p.lineCount} lines)</em>
                  </span>
                ))}
              </div>
            )}

            {/* Tabs */}
            <div className="summary-tabs" role="tablist">
              {tabs.map((tab) => (
                <button
                  key={tab.id}
                  role="tab"
                  aria-selected={activeTab === tab.id}
                  className={`summary-tab${activeTab === tab.id ? ' active' : ''}`}
                  onClick={() => setActiveTab(tab.id)}
                >
                  {tab.label}
                  {tab.count !== undefined && (
                    <span className="summary-tab-badge">{tab.count}</span>
                  )}
                </button>
              ))}
            </div>

            {/* Tab panels */}
            <div className="summary-tab-content" role="tabpanel">

              {/* ── Full Dialogue ── */}
              {activeTab === 'dialogue' && (
                <div className="transcript-list">
                  {!data.transcript || data.transcript.length === 0 ? (
                    <p className="summary-muted">No transcript lines were captured.</p>
                  ) : (
                    data.transcript.map((line, i) => {
                      const idx = speakerIndex.get(line.speaker) ?? 0;
                      const color = SPEAKER_COLORS[idx % SPEAKER_COLORS.length];
                      return (
                        <div
                          key={i}
                          className="transcript-entry"
                          style={{ borderLeftColor: color }}
                        >
                          <div className="transcript-meta">
                            <span className="transcript-speaker">{line.speaker}</span>
                            <span className="transcript-time">
                              {relativeTime(line.timestamp, originMs)}
                            </span>
                            {line.sourceLanguage && line.sourceLanguage !== 'en' && (
                              <span className="transcript-lang">
                                {line.sourceLanguage.toUpperCase()}
                              </span>
                            )}
                          </div>
                          <p className="transcript-text">{line.text}</p>
                        </div>
                      );
                    })
                  )}
                </div>
              )}

              {/* ── Summary ── */}
              {activeTab === 'summary' && (
                <div className="summary-body">
                  {splitParagraphs(data.summary).map((p, i) => (
                    <p key={i} className="summary-text">{p}</p>
                  ))}
                </div>
              )}

              {/* ── Important Notes ── */}
              {activeTab === 'notes' && (
                <div>
                  {data.keyPoints.length === 0 ? (
                    <p className="summary-muted">No key points detected.</p>
                  ) : (
                    <ul className="annotated-list">
                      {data.keyPoints.map((raw, i) => {
                        const { time, speaker, text } = parseAnnotated(raw);
                        const idx = speakerIndex.get(speaker) ?? 0;
                        const color = SPEAKER_COLORS[idx % SPEAKER_COLORS.length];
                        return (
                          <li key={i} className="annotated-item" style={{ borderLeftColor: color }}>
                            <div className="annotated-meta">
                              {time && <span className="annotated-time">[{time}]</span>}
                              {speaker && <span className="annotated-speaker">{speaker}</span>}
                            </div>
                            <p className="annotated-text">{text}</p>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              )}

              {/* ── Action Items ── */}
              {activeTab === 'actions' && (
                <div>
                  {data.actionItems.length === 0 ? (
                    <p className="summary-muted">No action items detected.</p>
                  ) : (
                    <ul className="action-list">
                      {data.actionItems.map((raw, i) => {
                        const { time, speaker, text } = parseAnnotated(raw);
                        const idx = speakerIndex.get(speaker) ?? 0;
                        const color = SPEAKER_COLORS[idx % SPEAKER_COLORS.length];
                        return (
                          <li key={i} className="action-item" style={{ borderLeftColor: color }}>
                            <div className="action-header">
                              {speaker && (
                                <span
                                  className="action-speaker"
                                  style={{ borderColor: color, color }}
                                >
                                  {speaker}
                                </span>
                              )}
                              {time && <span className="action-time">[{time}]</span>}
                            </div>
                            <p className="action-text">{text}</p>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              )}

            </div>
          </>
        )}

        {/* ── Footer ── */}
        <div className="summary-actions">
          <button className="btn btn-primary" onClick={onClose} id="btn-summary-close">
            BACK TO LOBBY
          </button>
        </div>
      </div>
    </div>
  );
}
