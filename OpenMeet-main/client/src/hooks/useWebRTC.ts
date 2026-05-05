import { useCallback, useEffect, useRef, useState } from 'react';
import { io, Socket } from 'socket.io-client';
import { RemotePeer, ChatMessage } from '../types';

const ICE_SERVERS: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
};

interface PeerData {
  connection: RTCPeerConnection;
  displayName: string;
  stream: MediaStream | null;
}

export function useWebRTC(
  roomId: string,
  displayName: string,
  localStream: MediaStream | null,
) {
  const socketRef = useRef<Socket | null>(null);
  const peersRef = useRef<Map<string, PeerData>>(new Map());
  const localStreamRef = useRef<MediaStream | null>(localStream);
  const [remotePeers, setRemotePeers] = useState<RemotePeer[]>([]);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [isConnected, setIsConnected] = useState(false);

  // Keep local stream ref in sync and update existing peer tracks
  useEffect(() => {
    localStreamRef.current = localStream;
    if (!localStream) return;

    peersRef.current.forEach((peer) => {
      const senders = peer.connection.getSenders();
      localStream.getTracks().forEach((track) => {
        const sender = senders.find((s) => s.track?.kind === track.kind);
        if (sender) {
          sender.replaceTrack(track).catch(console.error);
        } else {
          peer.connection.addTrack(track, localStream);
        }
      });
    });
  }, [localStream]);

  const syncRemotePeers = useCallback(() => {
    const peers: RemotePeer[] = [];
    peersRef.current.forEach((data, socketId) => {
      peers.push({ socketId, displayName: data.displayName, stream: data.stream });
    });
    setRemotePeers([...peers]);
  }, []);

  const createPeerConnection = useCallback(
    (targetId: string, targetName: string): RTCPeerConnection => {
      const pc = new RTCPeerConnection(ICE_SERVERS);

      // Add local tracks
      if (localStreamRef.current) {
        localStreamRef.current.getTracks().forEach((track) => {
          pc.addTrack(track, localStreamRef.current!);
        });
      }

      // Send ICE candidates to remote peer
      pc.onicecandidate = (e) => {
        if (e.candidate) {
          socketRef.current?.emit('ice-candidate', {
            targetId,
            candidate: e.candidate.toJSON(),
          });
        }
      };

      // Receive remote tracks
      pc.ontrack = (e) => {
        const peerData = peersRef.current.get(targetId);
        if (peerData) {
          peerData.stream = e.streams[0] || null;
          syncRemotePeers();
        }
      };

      pc.oniceconnectionstatechange = () => {
        const state = pc.iceConnectionState;
        if (state === 'failed') {
          console.warn(`[ICE] Connection to ${targetName} failed, restarting...`);
          pc.restartIce();
        }
      };

      peersRef.current.set(targetId, { connection: pc, displayName: targetName, stream: null });
      return pc;
    },
    [syncRemotePeers],
  );

  const connect = useCallback(() => {
    const serverUrl =
      (import.meta as any).env?.VITE_SIGNALING_URL ||
      window.location.origin.replace(/:\d+$/, ':3001');

    const socket = io(serverUrl, { transports: ['websocket', 'polling'] });
    socketRef.current = socket;

    socket.on('connect', () => {
      setIsConnected(true);
      socket.emit('join-room', { roomId, displayName });
    });

    socket.on('disconnect', () => setIsConnected(false));

    socket.on('room-full', () => {
      alert('Room is full (max 4 participants)');
      socket.disconnect();
    });

    // New user receives list of existing participants — send offers to each
    socket.on(
      'existing-participants',
      async (participants: { socketId: string; displayName: string }[]) => {
        for (const p of participants) {
          const pc = createPeerConnection(p.socketId, p.displayName);
          try {
            const offer = await pc.createOffer();
            await pc.setLocalDescription(offer);
            socket.emit('offer', { targetId: p.socketId, sdp: offer });
          } catch (err) {
            console.error('[WebRTC] Offer creation failed:', err);
          }
        }
        syncRemotePeers();
      },
    );

    // Existing user is notified a new user joined — prepare peer connection
    socket.on(
      'user-joined',
      ({ socketId, displayName: name }: { socketId: string; displayName: string }) => {
        createPeerConnection(socketId, name);
        syncRemotePeers();
      },
    );

    // Receive offer from new user → send answer
    socket.on(
      'offer',
      async ({ senderId, sdp }: { senderId: string; sdp: RTCSessionDescriptionInit }) => {
        let peerData = peersRef.current.get(senderId);
        const pc = peerData ? peerData.connection : createPeerConnection(senderId, 'Peer');
        try {
          await pc.setRemoteDescription(new RTCSessionDescription(sdp));
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          socket.emit('answer', { targetId: senderId, sdp: answer });
        } catch (err) {
          console.error('[WebRTC] Answer creation failed:', err);
        }
      },
    );

    socket.on(
      'answer',
      async ({ senderId, sdp }: { senderId: string; sdp: RTCSessionDescriptionInit }) => {
        const peerData = peersRef.current.get(senderId);
        if (peerData) {
          try {
            await peerData.connection.setRemoteDescription(new RTCSessionDescription(sdp));
          } catch (err) {
            console.error('[WebRTC] Set remote answer failed:', err);
          }
        }
      },
    );

    socket.on(
      'ice-candidate',
      async ({ senderId, candidate }: { senderId: string; candidate: RTCIceCandidateInit }) => {
        const peerData = peersRef.current.get(senderId);
        if (peerData) {
          try {
            await peerData.connection.addIceCandidate(new RTCIceCandidate(candidate));
          } catch (err) {
            console.error('[WebRTC] ICE candidate failed:', err);
          }
        }
      },
    );

    socket.on(
      'user-left',
      ({ socketId }: { socketId: string; displayName: string }) => {
        const peerData = peersRef.current.get(socketId);
        if (peerData) {
          peerData.connection.close();
          peersRef.current.delete(socketId);
          syncRemotePeers();
        }
      },
    );

    socket.on('chat-message', (msg: ChatMessage) => {
      setChatMessages((prev) => [...prev, msg]);
    });
  }, [roomId, displayName, createPeerConnection, syncRemotePeers]);

  const disconnect = useCallback(() => {
    peersRef.current.forEach((d) => d.connection.close());
    peersRef.current.clear();
    setRemotePeers([]);
    setChatMessages([]);
    socketRef.current?.disconnect();
    socketRef.current = null;
    setIsConnected(false);
  }, []);

  const sendChatMessage = useCallback(
    (content: string) => {
      socketRef.current?.emit('chat-message', { roomId, content });
    },
    [roomId],
  );

  const emit = useCallback((event: string, payload: unknown) => {
    socketRef.current?.emit(event, payload);
  }, []);

  /**
   * Subscribe to a server-pushed event. Returns an unsubscribe fn so
   * callers can clean up cleanly from inside a useEffect.
   */
  const subscribe = useCallback(
    <T = unknown>(event: string, handler: (payload: T) => void) => {
      const sock = socketRef.current;
      sock?.on(event, handler as (...args: unknown[]) => void);
      return () => {
        sock?.off(event, handler as (...args: unknown[]) => void);
      };
    },
    [],
  );

  return {
    remotePeers,
    chatMessages,
    isConnected,
    connect,
    disconnect,
    sendChatMessage,
    emit,
    subscribe,
    socketId: socketRef.current?.id || null,
  };
}
