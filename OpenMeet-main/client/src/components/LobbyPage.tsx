import { useState, useEffect, useRef } from 'react';
import { SUPPORTED_LANGUAGES } from '../lib/translate';

interface Props {
  onJoin: (roomId: string, displayName: string, language: string) => void;
  initialRoomId?: string;
}

const LANGUAGE_STORAGE_KEY = 'openmeet:preferredLanguage';

export default function LobbyPage({ onJoin, initialRoomId }: Props) {
  const [displayName, setDisplayName] = useState('');
  const [roomId, setRoomId] = useState(initialRoomId || '');
  const [language, setLanguage] = useState<string>(
    () => localStorage.getItem(LANGUAGE_STORAGE_KEY) || 'en',
  );
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);

  useEffect(() => {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, language);
  }, [language]);

  useEffect(() => {
    navigator.mediaDevices
      .getUserMedia({ video: true, audio: false })
      .then((stream) => {
        streamRef.current = stream;
        if (videoRef.current) videoRef.current.srcObject = stream;
      })
      .catch(() => {});

    return () => {
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const generateRoomId = () => {
    const chars = 'abcdefghijklmnopqrstuvwxyz';
    const seg = () => Array.from({ length: 3 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
    return `${seg()}-${seg()}-${seg()}`;
  };

  const handleNewMeeting = () => {
    const id = generateRoomId();
    setRoomId(id);
  };

  const handleJoin = (e: React.FormEvent) => {
    e.preventDefault();
    if (!displayName.trim() || !roomId.trim()) return;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    onJoin(roomId.trim(), displayName.trim(), language);
  };

  return (
    <div className="lobby">
      <div className="lobby-card">
        <div className="lobby-logo">
          <div className="icon">CAM</div>
          <span>OpenMeet</span>
        </div>

        <div className="lobby-preview">
          <video ref={videoRef} autoPlay playsInline muted />
          <div className="no-cam" style={{ display: streamRef.current ? 'none' : undefined }}>
            CAMERA OFF
          </div>
        </div>

        <form className="lobby-form" onSubmit={handleJoin}>
          <input
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder="NAME"
            autoFocus
            required
            id="input-name"
          />
          <input
            value={roomId}
            onChange={(e) => setRoomId(e.target.value)}
            placeholder="ROOM ID"
            required
            id="input-room"
          />
          <select
            value={language}
            onChange={(e) => setLanguage(e.target.value)}
            id="input-language"
            className="lobby-language"
            aria-label="Preferred language"
          >
            {SUPPORTED_LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>
                {l.label.toUpperCase()}
              </option>
            ))}
          </select>
          <button type="submit" className="btn btn-primary" id="btn-join">
            JOIN
          </button>
        </form>

        <div className="lobby-divider">OR</div>

        <button className="btn btn-secondary" onClick={handleNewMeeting} id="btn-new-meeting">
          NEW MEETING
        </button>
      </div>
    </div>
  );
}
