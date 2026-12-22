// BLOCK RUSH game server: REST API + Socket.IO realtime + static client.
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server } from 'socket.io';
import { Store } from './store.ts';
import { createApi } from './api.ts';
import { RoomManager } from './rooms.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const PORT = Number(process.env.PORT ?? 3210);
const DB_FILE = process.env.BR_DB ?? path.join(root, 'data', 'blockrush.db');

const store = new Store(DB_FILE);
const app = express();
app.set('trust proxy', 'loopback');
app.disable('x-powered-by');

// The static client may live on another origin (e.g. GitHub Pages); auth is a bearer token, no cookies.
app.use('/api', (req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  if (req.method === 'OPTIONS') { res.status(204).end(); return; }
  next();
});

const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' }, pingInterval: 10_000, pingTimeout: 8_000, maxHttpBufferSize: 64_000 });
const rooms = new RoomManager(io, store);

app.use('/api', createApi(store, {
  onProfileChanged: (p) => rooms.refreshMember(p.id, p),
}));
app.get('/api/stats', (_req, res) => res.json({ ok: true, ...rooms.stats() }));

const dist = path.join(root, 'dist');
if (fs.existsSync(dist)) {
  app.use(express.static(dist, { index: 'index.html', maxAge: '1h' }));
  app.get(/^\/(?!api|socket\.io).*/, (_req, res) => res.sendFile(path.join(dist, 'index.html')));
} else {
  app.get('/', (_req, res) => res.type('text').send('BLOCK RUSH server is running. Build the client with "npm run build" or use the Vite dev server on :5173.'));
}

io.use((socket, next) => {
  const token = String(socket.handshake.auth?.token ?? '');
  const profile = store.userByToken(token);
  if (!profile) return next(new Error('unauthorized'));
  socket.data.userId = profile.id;
  next();
});

io.on('connection', (socket) => {
  const profile = store.getProfile(socket.data.userId);
  if (!profile) { socket.disconnect(true); return; }
  rooms.onConnect(socket, profile);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[block-rush] server listening on http://localhost:${PORT}  (db: ${DB_FILE})`);
  // print LAN addresses so friends on the same network can join
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.family === 'IPv4' && !a.internal) console.log(`[block-rush] same network: http://${a.address}:${PORT}`);
    }
  }
});

const shutdown = () => {
  rooms.stop();
  io.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
