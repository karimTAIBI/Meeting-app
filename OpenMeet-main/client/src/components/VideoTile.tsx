import { useEffect, useRef } from 'react';

interface Props {
  stream: MediaStream | null;
  muted?: boolean;
  mirror?: boolean;
  displayName: string;
  isLocal?: boolean;
  isMicOff?: boolean;
}

export default function VideoTile({ stream, muted = false, mirror = false, displayName, isLocal, isMicOff }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);

  const hasVideo = stream && stream.getVideoTracks().length > 0 && stream.getVideoTracks()[0].enabled;

  useEffect(() => {
    if (videoRef.current && stream) {
      videoRef.current.srcObject = stream;
    }
  }, [stream, hasVideo]);

  const initials = displayName
    .split(' ')
    .map((w) => w[0])
    .join('')
    .toUpperCase()
    .slice(0, 2);

  return (
    <div className={`video-tile${mirror ? ' mirror' : ''}`}>
      <video ref={videoRef} autoPlay playsInline muted={muted} style={{ display: hasVideo ? 'block' : 'none' }} />
      
      {!hasVideo && (
        <div className="avatar-placeholder">
          <div className="avatar-circle">{initials || '?'}</div>
        </div>
      )}
      <span className="tile-name">{isLocal ? `${displayName} (You)` : displayName}</span>
      {isMicOff && <span className="tile-muted-icon">🔇</span>}
    </div>
  );
}
