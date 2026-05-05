import { useState, useRef, useEffect } from 'react';
import { ChatMessage } from '../types';

interface Props {
  messages: ChatMessage[];
  onSend: (content: string) => void;
  onClose: () => void;
  currentUserId: string | null;
}

export default function Chat({ messages, onSend, onClose, currentUserId }: Props) {
  const [input, setInput] = useState('');
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const handleSend = () => {
    const trimmed = input.trim();
    if (!trimmed) return;
    onSend(trimmed);
    setInput('');
  };

  const formatTime = (ts: number) => {
    const d = new Date(ts);
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  };

  return (
    <div className="chat-panel">
      <div className="chat-header">
        <span>Chat</span>
        <button onClick={onClose} aria-label="Close chat">X</button>
      </div>

      {messages.length === 0 ? (
        <div className="chat-empty">No messages</div>
      ) : (
        <div className="chat-messages">
          {messages.map((msg) => (
            <div key={msg.id} className={`chat-msg${msg.senderId === currentUserId ? ' self' : ''}`}>
              <div className="chat-msg-header">
                <span className="chat-msg-name">
                  {msg.senderId === currentUserId ? 'You' : msg.senderName}
                </span>
                <span className="chat-msg-time">{formatTime(msg.timestamp)}</span>
              </div>
              <div className="chat-msg-body">{msg.content}</div>
            </div>
          ))}
          <div ref={bottomRef} />
        </div>
      )}

      <div className="chat-input-area">
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && handleSend()}
          placeholder="Type..."
          id="chat-input"
        />
        <button onClick={handleSend} id="chat-send">SEND</button>
      </div>
    </div>
  );
}
