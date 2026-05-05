import { useCallback, useEffect, useRef, useState } from 'react';
import { useMediaDevices } from '../hooks/useMediaDevices';
import { useWebRTC } from '../hooks/useWebRTC';
import { useSubtitles } from '../hooks/useSubtitles';
import { useTranscription, NormalizedTranscript } from '../hooks/useTranscription';
import { translate } from '../lib/translate';
import { speak, stopAllTts } from '../lib/tts';
import VideoTile from './VideoTile';
import Controls from './Controls';
import Chat from './Chat';
import Subtitles from './Subtitles';

interface Props {
  roomId: string;
  displayName: string;
  language: string;
  onLeave: () => void;
}

interface RemoteTranscript {
  speaker: string;
  text: string;
  sourceLanguage: string;
  isFinal: boolean;
  timestamp: number;
}

export default function VideoRoom({ roomId, displayName, language, onLeave }: Props) {
  const {
    localStream, isCameraOn, isMicOn, isScreenSharing,
    startMedia, toggleCamera, toggleMic, toggleScreenShare, cleanup,
  } = useMediaDevices();

  const {
    remotePeers, chatMessages, isConnected,
    connect, disconnect, sendChatMessage, emit, subscribe, socketId,
  } = useWebRTC(roomId, displayName, localStream);

  const [isChatOpen, setIsChatOpen] = useState(false);
  const [isCcOn, setIsCcOn] = useState(true);
  const [isTtsOn, setIsTtsOn] = useState(false);
  const isTtsOnRef = useRef(isTtsOn);
  useEffect(() => { isTtsOnRef.current = isTtsOn; }, [isTtsOn]);

  const { lines: subtitleLines, push: pushSubtitle, updateTranslation } = useSubtitles({
    maxLines: 3,
    autoHideMs: 6000,
    enabled: isCcOn,
  });

  useEffect(() => {
    startMedia().then(() => {
      connect();
    });

    return () => {
      stopAllTts();
      disconnect();
      cleanup();
    };
  }, []);

  // ── Local captions ──────────────────────────────────────────────────────
  // Speaker's own captions: push raw text (no translation needed — same lang).
  // Forward only finals to the signaling server, including source language.
  const handleTranscript = useCallback(
    (item: NormalizedTranscript) => {
      pushSubtitle({
        speaker: item.speaker,
        text: item.text,
        sourceLanguage: language,
        isFinal: item.isFinal,
      });
      if (item.isFinal) {
        emit('transcript:final', { text: item.text, sourceLanguage: language });
      }
    },
    [pushSubtitle, emit, language],
  );

  const { status: captionStatus } = useTranscription({
    localStream,
    displayName,
    enabled: isCcOn,
    language,
    onTranscript: handleTranscript,
  });

  // ── Remote captions ─────────────────────────────────────────────────────
  // Each `transcript:final` from the server is another peer's finalized line.
  // 1. Push immediately with whatever original text we got (so listeners see
  //    something fast even before translation resolves).
  // 2. Translate async; patch the line in place when it lands.
  // 3. If TTS is on, speak the translated text once it's ready.
  useEffect(() => {
    const handler = (msg: RemoteTranscript) => {
      if (!msg || !msg.text) return;

      const id = pushSubtitle({
        speaker: msg.speaker,
        text: msg.text,
        sourceLanguage: msg.sourceLanguage,
        isFinal: !!msg.isFinal,
      });

      if (!id) return;
      if (msg.sourceLanguage === language) return; // no translation needed

      translate(msg.text, msg.sourceLanguage, language).then((translated) => {
        if (translated && translated !== msg.text) {
          updateTranslation(id, translated);
        }
        if (isTtsOnRef.current && translated) {
          speak(translated, language);
        }
      });
    };

    return subscribe<RemoteTranscript>('transcript:final', handler);
  }, [subscribe, pushSubtitle, updateTranslation, language]);

  const handleLeave = () => {
    stopAllTts();
    disconnect();
    cleanup();
    onLeave();
  };

  const totalParticipants = 1 + remotePeers.length;
  const gridClass = `video-grid count-${Math.min(totalParticipants, 4)}`;

  const copyRoomLink = () => {
    const url = `${window.location.origin}/${roomId}`;
    navigator.clipboard.writeText(url).catch(() => {});
  };

  return (
    <div className="room">
      <div className="room-header">
        <div className="room-header-left">
          <div className="lobby-logo" style={{ fontSize: '18px', gap: '8px' }}>
            <div className="icon" style={{ width: '32px', height: '32px', fontSize: '16px' }}>CAM</div>
            <span>OpenMeet</span>
          </div>
          <span className="room-id" onClick={copyRoomLink} title="Click to copy invite link">
            🔗 {roomId}
          </span>
          <span className="room-lang-badge" title="Your language">
            {language.toUpperCase()}
          </span>
        </div>
        <span className="participant-count">
          👥 {totalParticipants} participant{totalParticipants !== 1 ? 's' : ''}
          {!isConnected && ' • Connecting...'}
        </span>
      </div>

      <div className="room-body">
        <div className={gridClass}>
          <VideoTile
            stream={localStream}
            muted
            mirror={!isScreenSharing}
            displayName={displayName}
            isLocal
            isMicOff={!isMicOn}
          />
          {remotePeers.map((peer) => (
            <VideoTile
              key={peer.socketId}
              stream={peer.stream}
              displayName={peer.displayName}
            />
          ))}
        </div>

        {isChatOpen && (
          <Chat
            messages={chatMessages}
            onSend={sendChatMessage}
            onClose={() => setIsChatOpen(false)}
            currentUserId={socketId}
          />
        )}
      </div>

      <Subtitles
        lines={subtitleLines}
        status={captionStatus}
        enabled={isCcOn}
        viewerLanguage={language}
      />

      <Controls
        isMicOn={isMicOn}
        isCameraOn={isCameraOn}
        isScreenSharing={isScreenSharing}
        isChatOpen={isChatOpen}
        isCcOn={isCcOn}
        isTtsOn={isTtsOn}
        onToggleMic={toggleMic}
        onToggleCamera={toggleCamera}
        onToggleScreenShare={toggleScreenShare}
        onToggleChat={() => setIsChatOpen((o) => !o)}
        onToggleCc={() => setIsCcOn((o) => !o)}
        onToggleTts={() => {
          setIsTtsOn((o) => {
            const next = !o;
            if (!next) stopAllTts();
            return next;
          });
        }}
        onLeave={handleLeave}
      />
    </div>
  );
}
