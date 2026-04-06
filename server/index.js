const express = require('express');
const { createServer } = require('http');
const { WebSocketServer, WebSocket } = require('ws');
const { networkInterfaces } = require('os');
const QRCode = require('qrcode');
const path = require('path');
const game = require('./game');

const app = express();
const server = createServer(app);
const wss = new WebSocketServer({ server });

const PORT = 3000;

app.use('/host', express.static(path.join(__dirname, '../public/host')));
app.use('/player', express.static(path.join(__dirname, '../public/player')));

app.get('/qr', async (req, res) => {
  const ip = getLocalIP();
  const url = `http://${ip}:${PORT}/`;
  const qr = await QRCode.toDataURL(url, { width: 300, margin: 1 });
  res.json({ qr, url });
});

// Serve the player controller at the root so the join URL is just http://IP:3000/
app.use('/', express.static(path.join(__dirname, '../public/player')));

app.get('/state', (req, res) => {
  res.json(game.getPublicState());
});

function getLocalIP() {
  const nets = networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name]) {
      if (net.family === 'IPv4' && !net.internal) {
        return net.address;
      }
    }
  }
  return 'localhost';
}

function generateToken() {
  return Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 10);
}

const clients = new Map();   // clientId/token → ws
const sessions = new Map();  // token → { name, color }

wss.on('connection', (ws) => {
  let clientId = null;

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    if (msg.type === 'register_host') {
      clientId = 'host';
      clients.set('host', ws);
      ws.send(JSON.stringify({ type: 'registered', role: 'host' }));
      broadcastState();
    }

    if (msg.type === 'register_player') {
      const token = generateToken();
      clientId = token;
      clients.set(token, ws);
      sessions.set(token, { name: msg.name, color: msg.color });

      const result = game.addPlayer(token, msg.name, msg.color);
      if (result.error) {
        ws.send(JSON.stringify({ type: 'registered', role: 'player', error: result.error }));
        return;
      }
      ws.send(JSON.stringify({ type: 'registered', role: 'player', playerId: token, token, color: result.color }));
      broadcastState();
    }

    if (msg.type === 'resume_session') {
      const token = msg.token;
      const session = sessions.get(token);
      if (!session) {
        ws.send(JSON.stringify({ type: 'session_invalid' }));
        return;
      }
      clientId = token;
      clients.set(token, ws);

      // Re-adds the player if they somehow dropped from the map; no-op if they're already there.
      const result = game.addPlayer(token, session.name, session.color);
      const color = result.color || session.color;

      ws.send(JSON.stringify({
        type: 'registered', role: 'player',
        playerId: token, token,
        color, name: session.name,
      }));
      broadcastState();
    }

    if (msg.type === 'direction' && clientId) {
      game.setDirection(clientId, msg.direction);
    }

    if (msg.type === 'activate_powerup' && clientId) {
      game.activatePowerup(clientId);
      broadcastState();
    }

    if (msg.type === 'start_game' && (clientId === 'host' || clientId === game.getHostPlayerId())) {
      game.start(broadcastState, broadcastGameOver);
    }

    if (msg.type === 'reset_game' && (clientId === 'host' || clientId === game.getHostPlayerId())) {
      game.reset();
      broadcastState();
    }
  });

  ws.on('close', () => {
    if (clientId) {
      clients.delete(clientId);
      if (clientId !== 'host') {
        // Mark disconnected but keep the player in the game for reconnection.
        game.setConnected(clientId, false);
        broadcastState();
      }
    }
  });
});

function broadcastState() {
  const state = game.getPublicState();
  const msg = JSON.stringify({ type: 'state', state });
  for (const [, ws] of clients) {
    if (ws.readyState === WebSocket.OPEN) ws.send(msg);
  }
}

function broadcastGameOver(winnerId) {
  const state = game.getPublicState();
  const msg = JSON.stringify({ type: 'game_over', winnerId, state });
  for (const [, ws] of clients) {
    if (ws.readyState === WebSocket.OPEN) ws.send(msg);
  }
}

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Snake game running at http://localhost:${PORT}`);
  console.log(`Local network: http://${getLocalIP()}:${PORT}`);
});
