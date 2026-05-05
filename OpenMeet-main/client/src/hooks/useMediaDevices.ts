import { useState, useRef, useCallback, useEffect } from 'react';

export function useMediaDevices() {
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [isCameraOn, setIsCameraOn] = useState(true);
  const [isMicOn, setIsMicOn] = useState(true);
  const [isScreenSharing, setIsScreenSharing] = useState(false);
  const cameraStreamRef = useRef<MediaStream | null>(null);

  const startMedia = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' },
        audio: { echoCancellation: true, noiseSuppression: true },
      });
      cameraStreamRef.current = stream;
      setLocalStream(stream);
      return stream;
    } catch (err) {
      console.error('[Media] Failed to access devices:', err);
      // Try audio only
      try {
        const audioStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        cameraStreamRef.current = audioStream;
        setLocalStream(audioStream);
        setIsCameraOn(false);
        return audioStream;
      } catch {
        console.error('[Media] No media devices available');
        return null;
      }
    }
  }, []);

  const toggleCamera = useCallback(() => {
    if (!localStream) return;
    const videoTrack = localStream.getVideoTracks()[0];
    if (videoTrack) {
      videoTrack.enabled = !videoTrack.enabled;
      setIsCameraOn(videoTrack.enabled);
    }
  }, [localStream]);

  const toggleMic = useCallback(() => {
    if (!localStream) return;
    const audioTrack = localStream.getAudioTracks()[0];
    if (audioTrack) {
      audioTrack.enabled = !audioTrack.enabled;
      setIsMicOn(audioTrack.enabled);
    }
  }, [localStream]);

  const toggleScreenShare = useCallback(async () => {
    if (isScreenSharing) {
      // Switch back to camera
      if (cameraStreamRef.current) {
        const camVideo = cameraStreamRef.current.getVideoTracks()[0];
        if (camVideo && localStream) {
          const screenTrack = localStream.getVideoTracks()[0];
          if (screenTrack) screenTrack.stop();
          localStream.removeTrack(localStream.getVideoTracks()[0]);
          localStream.addTrack(camVideo);
          setLocalStream(new MediaStream(localStream.getTracks()));
        }
      }
      setIsScreenSharing(false);
    } else {
      try {
        const screenStream = await navigator.mediaDevices.getDisplayMedia({
          video: { cursor: 'always' } as any,
          audio: false,
        });
        const screenTrack = screenStream.getVideoTracks()[0];
        if (localStream) {
          const currentVideo = localStream.getVideoTracks()[0];
          if (currentVideo) {
            localStream.removeTrack(currentVideo);
          }
          localStream.addTrack(screenTrack);
          setLocalStream(new MediaStream(localStream.getTracks()));
        }
        screenTrack.onended = () => {
          // User stopped sharing via browser UI
          if (cameraStreamRef.current && localStream) {
            const camVideo = cameraStreamRef.current.getVideoTracks()[0];
            if (camVideo) {
              localStream.removeTrack(screenTrack);
              localStream.addTrack(camVideo);
              setLocalStream(new MediaStream(localStream.getTracks()));
            }
          }
          setIsScreenSharing(false);
        };
        setIsScreenSharing(true);
      } catch (err) {
        console.error('[Media] Screen share failed:', err);
      }
    }
  }, [isScreenSharing, localStream]);

  const cleanup = useCallback(() => {
    localStream?.getTracks().forEach(t => t.stop());
    cameraStreamRef.current?.getTracks().forEach(t => t.stop());
    setLocalStream(null);
    cameraStreamRef.current = null;
  }, [localStream]);

  useEffect(() => {
    return () => {
      localStream?.getTracks().forEach(t => t.stop());
      cameraStreamRef.current?.getTracks().forEach(t => t.stop());
    };
  }, []);

  return {
    localStream, isCameraOn, isMicOn, isScreenSharing,
    startMedia, toggleCamera, toggleMic, toggleScreenShare, cleanup,
  };
}
