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
app.get('/', (req, res) => res.redirect('/host'));

app.get('/qr', async (req, res) => {
  const ip = getLocalIP();
  const url = `http://${ip}:${PORT}/player`;
  const qr = await QRCode.toDataURL(url, { width: 300, margin: 1 });
  res.json({ qr, url });
});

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

const clients = new Map();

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
      clientId = `player_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      clients.set(clientId, ws);
      const result = game.addPlayer(clientId, msg.name, msg.color);
      ws.send(JSON.stringify({ type: 'registered', role: 'player', playerId: clientId, ...result }));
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
        game.removePlayer(clientId);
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
