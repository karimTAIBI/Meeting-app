import { useState } from 'react';
import LobbyPage from './components/LobbyPage';
import VideoRoom from './components/VideoRoom';
import MeetingSummary from './components/MeetingSummary';

interface RoomState {
  roomId: string;
  displayName: string;
  language: string;
}

export default function App() {
  const [roomState, setRoomState] = useState<RoomState | null>(null);
  const [endedRoomId, setEndedRoomId] = useState<string | null>(null);

  const pathRoomId = window.location.pathname.slice(1).trim() || undefined;

  if (endedRoomId) {
    return (
      <MeetingSummary
        roomId={endedRoomId}
        onClose={() => setEndedRoomId(null)}
      />
    );
  }

  if (!roomState) {
    return (
      <LobbyPage
        initialRoomId={pathRoomId}
        onJoin={(roomId, displayName, language) =>
          setRoomState({ roomId, displayName, language })
        }
      />
    );
  }

  return (
    <VideoRoom
      roomId={roomState.roomId}
      displayName={roomState.displayName}
      language={roomState.language}
      onLeave={() => {
        const id = roomState.roomId;
        setRoomState(null);
        setEndedRoomId(id);
        window.history.replaceState(null, '', '/');
      }}
    />
  );
}
