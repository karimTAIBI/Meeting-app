export interface ChatMessage {
  id: string;
  senderId: string;
  senderName: string;
  content: string;
  timestamp: number;
}

export interface RemotePeer {
  socketId: string;
  displayName: string;
  stream: MediaStream | null;
}
