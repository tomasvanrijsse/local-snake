const GRID_WIDTH = 60;
const GRID_HEIGHT = 40;
const BASE_TICK_MS = 120;
const POWERUP_SPAWN_INTERVAL = 5000;
const POWERUP_DURATION = 5000;
const JUMP_DISTANCE = 7;
const GROWTH_INTERVAL = 25; // grow 1 segment every 25 ticks (~3 seconds)

const COLORS = [
  '#FF4136', '#2ECC40', '#0074D9', '#FFDC00',
  '#FF69B4', '#FF8C00', '#7FDBFF', '#B10DC9'
];

let players = new Map();
let powerups = [];
let gameLoop = null;
let powerupLoop = null;
let phase = 'lobby';
let tickCallback = null;
let gameOverCallback = null;
let hostPlayerId = null;

function addPlayer(id, name, color) {
  // Reconnection: player already exists, just mark as connected again.
  if (players.has(id)) {
    const player = players.get(id);
    player.connected = true;
    if (!hostPlayerId) hostPlayerId = id;
    return { color: player.color };
  }

  if (players.size >= 8) return { error: 'Game full' };
  if (!hostPlayerId) hostPlayerId = id;

  const usedColors = [...players.values()].map(p => p.color);
  const finalColor = COLORS.includes(color) && !usedColors.includes(color)
    ? color
    : COLORS.find(c => !usedColors.includes(c)) || COLORS[0];

  // Players joining mid-game wait for the next round (alive: false, no segments).
  players.set(id, {
    id,
    name: name || `Speler ${players.size + 1}`,
    color: finalColor,
    alive: phase === 'lobby',
    score: 0,
    segments: [],
    direction: 'right',
    nextDirection: 'right',
    effects: {},
    pendingPowerup: null,
    tickCounter: 0,
    growthCounter: 0,
    connected: true,
  });

  return { color: finalColor };
}

function setConnected(id, connected) {
  const player = players.get(id);
  if (!player) return;
  player.connected = connected;

  // Hand host to another connected player if the host left.
  if (!connected && id === hostPlayerId) {
    const next = [...players.values()].find(p => p.connected && p.id !== id);
    hostPlayerId = next ? next.id : null;
  }
  // Reclaim host if no one else has it.
  if (connected && !hostPlayerId) {
    hostPlayerId = id;
  }

  // Kill the snake immediately when disconnecting mid-game.
  if (!connected && phase === 'playing' && player.alive) {
    player.alive = false;
    const stillAlive = [...players.values()].filter(p => p.alive);
    if (stillAlive.length <= 1) {
      endGame(stillAlive[0]?.id || null);
    }
  }
}

function removePlayer(id) {
  players.delete(id);
  if (hostPlayerId === id) {
    const next = [...players.values()].find(p => p.connected);
    hostPlayerId = next ? next.id : null;
  }
}

function setDirection(playerId, direction) {
  const player = players.get(playerId);
  if (!player || !player.alive) return;

  const opposites = { up: 'down', down: 'up', left: 'right', right: 'left' };
  if (opposites[direction] !== player.direction) {
    player.nextDirection = direction;
  }
}

function spawnPlayers() {
  // Only spawn players who are currently connected.
  const connected = [...players.values()].filter(p => p.connected);
  const positions = generateSpawnPositions(connected.length);
  const dirOptions = ['up', 'down', 'left', 'right'];
  let i = 0;
  for (const player of players.values()) {
    if (!player.connected) {
      player.alive = false;
      player.segments = [];
      continue;
    }
    const pos = positions[i++];
    const dir = dirOptions[Math.floor(Math.random() * dirOptions.length)];
    player.segments = [pos, { x: pos.x - dx(dir), y: pos.y - dy(dir) }];
    player.direction = dir;
    player.nextDirection = dir;
    player.alive = true;
    player.effects = {};
    player.pendingPowerup = null;
    player.tickCounter = 0;
    player.growthCounter = 0;
  }
}

function generateSpawnPositions(count) {
  const positions = [];
  const margin = 8;
  for (let i = 0; i < count; i++) {
    let pos;
    let attempts = 0;
    do {
      pos = {
        x: margin + Math.floor(Math.random() * (GRID_WIDTH - margin * 2)),
        y: margin + Math.floor(Math.random() * (GRID_HEIGHT - margin * 2)),
      };
      attempts++;
    } while (positions.some(p => Math.abs(p.x - pos.x) < 6 && Math.abs(p.y - pos.y) < 6) && attempts < 100);
    positions.push(pos);
  }
  return positions;
}

function dx(dir) { return dir === 'right' ? 1 : dir === 'left' ? -1 : 0; }
function dy(dir) { return dir === 'down' ? 1 : dir === 'up' ? -1 : 0; }

function spawnPowerup() {
  const types = ['speed_up', 'speed_down', 'jump'];
  const type = types[Math.floor(Math.random() * types.length)];
  const occupied = getAllSegments();

  let pos;
  let attempts = 0;
  do {
    pos = {
      x: 2 + Math.floor(Math.random() * (GRID_WIDTH - 4)),
      y: 2 + Math.floor(Math.random() * (GRID_HEIGHT - 4)),
    };
    attempts++;
  } while (occupied.some(s => s.x === pos.x && s.y === pos.y) && attempts < 100);

  powerups.push({ ...pos, type, id: Date.now() });
}

function getAllSegments() {
  const segs = [];
  for (const p of players.values()) segs.push(...p.segments);
  return segs;
}

// Adds a new head, applying growth logic (every GROWTH_INTERVAL moves, keep tail).
function advanceSegments(player, newHead) {
  player.segments.unshift(newHead);
  player.growthCounter++;
  if (player.growthCounter >= GROWTH_INTERVAL) {
    player.growthCounter = 0; // grow: keep tail this tick
  } else {
    player.segments.pop();
  }
}

function tick() {
  // Only process players who are alive and have a snake on the board.
  const alivePlayers = [...players.values()].filter(p => p.alive && p.segments.length > 0);
  if (alivePlayers.length <= 1) return;

  const newHeads = new Map();

  for (const player of alivePlayers) {
    player.direction = player.nextDirection;
    player.tickCounter++;

    const speedMultiplier = player.effects.speed_up ? 2 : player.effects.speed_down ? 0.5 : 1;
    if (speedMultiplier < 1 && player.tickCounter % 2 !== 0) continue;
    if (speedMultiplier > 1 && player.tickCounter % 2 === 0) {
      const extraHead = moveHead(player);
      newHeads.set(player.id + '_extra', { player, head: extraHead });
    }

    const head = moveHead(player);
    newHeads.set(player.id, { player, head });
  }

  const allSegmentsBeforeMove = getAllSegments();

  for (const [, { player, head }] of newHeads) {
    if (!player.alive) continue;

    head.x = (head.x + GRID_WIDTH) % GRID_WIDTH;
    head.y = (head.y + GRID_HEIGHT) % GRID_HEIGHT;

    const hitsBody = allSegmentsBeforeMove.some(s => s.x === head.x && s.y === head.y);
    if (hitsBody) {
      player.alive = false;
      continue;
    }

    advanceSegments(player, head);

    const puIndex = powerups.findIndex(p => p.x === head.x && p.y === head.y);
    if (puIndex !== -1) {
      const pu = powerups[puIndex];
      powerups.splice(puIndex, 1);
      player.pendingPowerup = pu.type;
    }
  }

  tickCallback && tickCallback();

  const stillAlive = [...players.values()].filter(p => p.alive && p.segments.length > 0);
  if (stillAlive.length <= 1) {
    endGame(stillAlive[0]?.id || null);
  }
}

function moveHead(player) {
  const head = player.segments[0];
  return {
    x: head.x + dx(player.direction),
    y: head.y + dy(player.direction),
  };
}

function applyPowerup(player, type) {
  if (player.effects[type]) clearTimeout(player.effects[type]);
  player.effects[type] = setTimeout(() => {
    delete player.effects[type];
    tickCallback && tickCallback();
  }, POWERUP_DURATION);
}

function activatePowerup(playerId) {
  const player = players.get(playerId);
  if (!player || !player.alive || !player.pendingPowerup) return;

  const type = player.pendingPowerup;
  player.pendingPowerup = null;

  if (type === 'jump') {
    // Teleport head forward JUMP_DISTANCE steps, preserving snake length.
    const head = player.segments[0];
    const newHead = {
      x: (head.x + dx(player.direction) * JUMP_DISTANCE + GRID_WIDTH * 2) % GRID_WIDTH,
      y: (head.y + dy(player.direction) * JUMP_DISTANCE + GRID_HEIGHT * 2) % GRID_HEIGHT,
    };

    const allSegs = getAllSegments();
    if (allSegs.some(s => s.x === newHead.x && s.y === newHead.y)) {
      player.alive = false;
      const stillAlive = [...players.values()].filter(p => p.alive);
      if (stillAlive.length <= 1) endGame(stillAlive[0]?.id || null);
    } else {
      advanceSegments(player, newHead);
    }
  } else {
    applyPowerup(player, type);
  }
}

function endGame(winnerId) {
  clearInterval(gameLoop);
  clearInterval(powerupLoop);
  gameLoop = null;
  powerupLoop = null;
  phase = 'ended';

  if (winnerId) {
    const winner = players.get(winnerId);
    if (winner) winner.score++;
  }

  gameOverCallback && gameOverCallback(winnerId);
}

function start(onTick, onGameOver) {
  const connectedCount = [...players.values()].filter(p => p.connected).length;
  if (phase !== 'lobby' || connectedCount < 2) return;

  tickCallback = onTick;
  gameOverCallback = onGameOver;
  phase = 'playing';
  powerups = [];

  spawnPlayers();

  gameLoop = setInterval(tick, BASE_TICK_MS);
  powerupLoop = setInterval(spawnPowerup, POWERUP_SPAWN_INTERVAL);

  onTick();
}

function reset() {
  clearInterval(gameLoop);
  clearInterval(powerupLoop);
  gameLoop = null;
  powerupLoop = null;
  phase = 'lobby';
  powerups = [];

  for (const player of players.values()) {
    player.alive = true;
    player.segments = [];
    player.effects = {};
    player.pendingPowerup = null;
    player.growthCounter = 0;
  }
}

function getHostPlayerId() {
  return hostPlayerId;
}

function getPublicState() {
  return {
    phase,
    gridWidth: GRID_WIDTH,
    gridHeight: GRID_HEIGHT,
    hostPlayerId,
    players: [...players.values()].map(p => ({
      id: p.id,
      name: p.name,
      color: p.color,
      alive: p.alive,
      score: p.score,
      segments: p.segments,
      effects: Object.keys(p.effects),
      pendingPowerup: p.pendingPowerup,
      connected: p.connected,
    })),
    powerups,
  };
}

module.exports = { addPlayer, removePlayer, setConnected, setDirection, activatePowerup, start, reset, getPublicState, getHostPlayerId };
