# OpenMeet

A production-ready open-source Zoom clone. 100% free and self-hostable.

## Features
- 🎥 WebRTC video and audio calls
- 👥 Multiple participants (up to 4 per room)
- 🖥️ Screen sharing
- 💬 Real-time text chat
- 🎨 Minimalist, Brutalist, responsive UI (Sharp edges, Pure Black & White)
- 🔒 Secure and private (WebRTC is peer-to-peer encrypted)

## Tech Stack
- **Frontend:** React 18, TypeScript, Vite
- **Backend (Signaling):** Node.js, Express, Socket.io
- **Styling:** Vanilla CSS (Minimalist Black & White theme, zero bloat)

## Project Structure
```
openmeet/
├── client/                 # React Frontend
│   ├── src/
│   │   ├── components/     # UI Components (VideoRoom, LobbyPage, Chat, etc.)
│   │   ├── hooks/          # Custom hooks (useWebRTC, useMediaDevices)
│   │   ├── types/          # Shared interfaces
│   │   ├── App.tsx         # Routing logic
│   │   ├── index.css       # Global design system & styles
│   │   └── main.tsx        # React entrypoint
│   ├── package.json
│   ├── vite.config.ts      # Vite config
│   └── Dockerfile          # Multi-stage build for Nginx deployment
├── server/                 # Node.js Signaling Server
│   ├── src/
│   │   ├── index.ts        # Express + Socket.io initialization
│   │   ├── signaling.ts    # WebRTC signaling logic (SDP, ICE, Room tracking)
│   │   └── types.ts        # Shared interfaces
│   ├── package.json
│   └── Dockerfile          # Multi-stage Node.js build
├── docker-compose.yml      # Ready-to-go deployment config
└── README.md
```

## How to Run Locally (Development)

We use a root `package.json` to run both the frontend and backend concurrently with a single command.

```bash
# In the root openmeet/ directory
npm install
npm run dev
```

- The React client will start on `http://localhost:5173`
- The signaling server will start in the background on `http://localhost:3001`

Open `http://localhost:5173` in multiple browser tabs to test the video call!

## How to Run with Docker (Production/Self-Hosting)

Make sure you have Docker and Docker Compose installed.

```bash
docker-compose up -d --build
```

- The app will be available on `http://localhost:80`
- The signaling server runs internally on `http://localhost:3001`

**Note for Production:** WebRTC requires a secure context (`HTTPS`) to access the camera and microphone. If you are deploying this to a remote server, you *must* configure an SSL certificate (e.g., using a reverse proxy like Caddy, Traefik, or Nginx with Let's Encrypt).
