interface Props {
  isMicOn: boolean;
  isCameraOn: boolean;
  isScreenSharing: boolean;
  isChatOpen: boolean;
  isCcOn: boolean;
  isTtsOn: boolean;
  onToggleMic: () => void;
  onToggleCamera: () => void;
  onToggleScreenShare: () => void;
  onToggleChat: () => void;
  onToggleCc: () => void;
  onToggleTts: () => void;
  onLeave: () => void;
}

export default function Controls({
  isMicOn, isCameraOn, isScreenSharing, isChatOpen, isCcOn, isTtsOn,
  onToggleMic, onToggleCamera, onToggleScreenShare, onToggleChat,
  onToggleCc, onToggleTts, onLeave,
}: Props) {
  return (
    <div className="controls-bar">
      <button
        className={`control-btn${!isMicOn ? ' muted' : ''}`}
        onClick={onToggleMic}
        id="btn-mic"
      >
        {isMicOn ? 'MIC ON' : 'MIC OFF'}
      </button>

      <button
        className={`control-btn${!isCameraOn ? ' muted' : ''}`}
        onClick={onToggleCamera}
        id="btn-camera"
      >
        {isCameraOn ? 'CAM ON' : 'CAM OFF'}
      </button>

      <button
        className={`control-btn${isScreenSharing ? ' active' : ''}`}
        onClick={onToggleScreenShare}
        id="btn-screen"
      >
        SHARE
      </button>

      <button
        className={`control-btn${isCcOn ? ' active' : ''}`}
        onClick={onToggleCc}
        id="btn-cc"
        title={isCcOn ? 'Captions on' : 'Captions off'}
      >
        CC
      </button>

      <button
        className={`control-btn${isTtsOn ? ' active' : ''}`}
        onClick={onToggleTts}
        id="btn-tts"
        title={isTtsOn ? 'Voice translation on' : 'Voice translation off'}
      >
        TTS
      </button>

      <button
        className={`control-btn${isChatOpen ? ' active' : ''}`}
        onClick={onToggleChat}
        id="btn-chat"
      >
        CHAT
      </button>

      <button className="control-btn danger" onClick={onLeave} id="btn-leave">
        LEAVE
      </button>
    </div>
  );
}
