const express = require('express');
const { createServer } = require('http');
const { Server } = require('socket.io');
const path = require('path');
const {
  createRoom, startNewHand, playerAction, showdown,
  getPublicGameState, getPublicRoomState, getSeatedPlayers
} = require('./lib/game-engine');

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer, { cors: { origin: '*' } });

app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/rooms', (req, res) => {
  res.json(getLobbyState());
});

const rooms = new Map();
const playerSockets = new Map();
const disconnectBuffers = new Map();

function ensureRoom(id) {
  if (!rooms.has(id)) {
    rooms.set(id, createRoom(id));
  }
  return rooms.get(id);
}

function hasHumanPlayers(room) {
  if (!room || !room.players) return false;
  for (const p of room.players.values()) {
    if (!p.isBot) return true;
  }
  return false;
}

function maybeDestroyRoom(roomId) {
  const room = rooms.get(roomId);
  if (!room) return;
  if (!hasHumanPlayers(room)) {
    rooms.delete(roomId);
  }
}

function getLobbyState() {
  const list = [];
  for (const [id, room] of rooms) {
    const seated = getSeatedPlayers(room);
    list.push({
      roomId: id,
      playerCount: seated.length,
      maxPlayers: 8,
      status: room.status,
      blindLevel: room.blindLevel
    });
  }
  return list;
}

function broadcastRoomState(room) {
  const state = getPublicRoomState(room);
  const game = getPublicGameState(room);
  io.to(room.id).emit('roomState', state);
  io.to(room.id).emit('gameState', game);
}

function broadcastToRoom(room, event, data) {
  io.to(room.id).emit(event, data);
}

function emitError(socket, code, message) {
  socket.emit('error', { code, message });
}

function startTurnTimer(room) {
  if (room.timer) clearTimeout(room.timer);

  if (room.currentPlayerIndex == null) return;

  const botPlayer = room.seats[room.currentPlayerIndex];
  if (botPlayer && botPlayer.isBot) {
    scheduleBotAction(room);
    return;
  }

  room.timeoutRemaining = room.timeoutSeconds;
  room.lastActionTime = Date.now();

  const tick = () => {
    const elapsed = Math.floor((Date.now() - room.lastActionTime) / 1000);
    room.timeoutRemaining = Math.max(0, room.timeoutSeconds - elapsed);
    if (room.timeoutRemaining <= 0) {
      const idx = room.currentPlayerIndex;
      if (idx !== null && room.seats[idx]) {
        const p = room.seats[idx];
        if (room.currentBet === 0 || p.currentRoundBet === room.currentBet) {
          playerAction(room, idx, 'check');
          broadcastToRoom(room, 'playerActionConfirm', {
            seatIndex: idx, action: 'check', amount: 0, chipsRemaining: p.chips
          });
        } else {
          playerAction(room, idx, 'fold');
          broadcastToRoom(room, 'playerActionConfirm', {
            seatIndex: idx, action: 'fold', amount: 0, chipsRemaining: p.chips
          });
        }
        broadcastRoomState(room);
        if (room.status === 'SHOWDOWN') {
          handleShowdown(room);
        }
      }
    } else {
      broadcastToRoom(room, 'playerTurn', {
        seatIndex: room.currentPlayerIndex,
        timeoutSeconds: room.timeoutSeconds,
        timeoutRemaining: room.timeoutRemaining
      });
      room.timer = setTimeout(tick, 1000);
    }
  };

  room.timer = setTimeout(tick, 1000);
}

function stopTurnTimer(room) {
  if (room.timer) {
    clearTimeout(room.timer);
    room.timer = null;
  }
  if (room.botTimer) {
    clearTimeout(room.botTimer);
    room.botTimer = null;
  }
}

function executePlayerAction(room, seatIndex, action, amount) {
  const result = playerAction(room, seatIndex, action, amount);
  if (!result.success) return result;

  stopTurnTimer(room);
  const player = room.seats[seatIndex];
  broadcastToRoom(room, 'playerActionConfirm', {
    seatIndex: player.seatIndex,
    action,
    amount: amount || 0,
    chipsRemaining: player.chips
  });
  broadcastRoomState(room);

  if (room.status === 'SHOWDOWN') {
    handleShowdown(room);
  } else if (room.currentPlayerIndex !== null) {
    startTurnTimer(room);
    const p = room.seats[room.currentPlayerIndex];
    broadcastToRoom(room, 'playerTurn', {
      seatIndex: room.currentPlayerIndex,
      playerId: p ? p.id : null,
      timeoutSeconds: room.timeoutSeconds
    });
  }
  return { success: true };
}

function botDecision(room, player) {
  const toCall = room.currentBet - player.currentRoundBet;
  const minRaiseTotal = room.currentBet + room.minRaise;
  const rand = Math.random();

  if (player.chips <= toCall) {
    return { action: 'allin', amount: 0 };
  }

  function randomRaise() {
    const r = Math.random();
    let amount = minRaiseTotal;
    if (r < 0.4) amount = minRaiseTotal + room.minRaise;
    else if (r < 0.7) amount = minRaiseTotal + room.minRaise * 2;
    else if (r < 0.9) amount = minRaiseTotal + room.minRaise * 3;
    amount = Math.min(amount, player.chips + player.currentRoundBet);
    if (amount <= player.currentRoundBet) return { action: 'call', amount: 0 };
    return { action: 'raise', amount };
  }

  if (toCall <= 0) {
    if (rand < 0.85) return { action: 'check', amount: 0 };
    if (rand < 0.90) return randomRaise();
    return { action: 'allin', amount: 0 };
  }

  if (rand < 0.60) return { action: 'call', amount: 0 };
  if (rand < 0.85) return { action: 'fold', amount: 0 };
  if (rand < 0.90) return randomRaise();
  return { action: 'allin', amount: 0 };
}

function scheduleBotAction(room) {
  const idx = room.currentPlayerIndex;
  if (idx == null) return;
  const p = room.seats[idx];
  if (!p || !p.isBot || p.folded || p.allIn || p.sitOut) return;

  const delay = 800 + Math.floor(Math.random() * 1500);
  room.botTimer = setTimeout(() => {
    if (room.status === 'WAITING' || room.currentPlayerIndex !== idx) return;
    const decision = botDecision(room, p);
    const result = executePlayerAction(room, idx, decision.action, decision.amount);
    if (!result.success && room.currentPlayerIndex === idx) {
      executePlayerAction(room, idx, 'fold', 0);
    }
  }, delay);
}

function handleShowdown(room) {
  stopTurnTimer(room);
  room.status = 'SHOWDOWN';
  const { winners, results } = showdown(room);

  broadcastToRoom(room, 'showdown', { results });
  broadcastToRoom(room, 'settleComplete', {
    winners,
    nextGameInSeconds: 3
  });

  setTimeout(() => {
    room.status = 'WAITING';
    for (const p of room.seats) {
      if (p) {
        p.holeCards = [];
        p.folded = false;
        p.allIn = false;
        p.currentRoundBet = 0;
        p.totalHandBet = 0;
      }
    }
    room.communityCards = [];
    room.pot = 0;
    room.sidePots = [];
    room.currentPlayerIndex = null;
    room.currentBet = 0;
    broadcastRoomState(room);

    for (let i = 0; i < 8; i++) {
      const p = room.seats[i];
      if (p && p.chips <= 0) {
        const wasBot = p.isBot;
        room.seats[i] = null;
        room.players.delete(p.id);
        io.to(room.id).emit('seatUpdate', { seatIndex: i, status: 'empty' });
        io.to(room.id).emit('systemMessage', {
          type: 'warning',
          text: `${p.name} 筹码耗尽，已离开房间`
        });
        if (!wasBot) {
          io.to(room.id).emit('playerLeft', {
            seatIndex: i,
            playerId: p.id,
            reason: 'bankrupt'
          });
        }
      }
    }
    maybeDestroyRoom(room.id);
  }, 3000);
}

io.on('connection', (socket) => {
  socket.on('joinRoom', ({ roomId, playerName }) => {
    const room = ensureRoom(roomId);
    if (room.status !== 'WAITING') {
      emitError(socket, 'ROOM_IN_PROGRESS', '本局进行中，请等待下一局');
      return;
    }
    const seated = getSeatedPlayers(room);
    if (seated.length >= 8) {
      emitError(socket, 'ROOM_FULL', '房间已满');
      return;
    }

    const name = playerName || `玩家${socket.id.slice(0, 4)}`;
    const player = {
      id: socket.id,
      name,
      socketId: socket.id,
      seatIndex: null,
      chips: 1000,
      holeCards: [],
      folded: false,
      allIn: false,
      currentRoundBet: 0,
      totalHandBet: 0,
      disconnected: false,
      disconnectTime: null,
      sitOut: false,
      consecutiveTimeouts: 0
    };

    room.players = room.players || new Map();
    room.players.set(socket.id, player);
    playerSockets.set(socket.id, { roomId, player });

    socket.join(roomId);
    socket.emit('roomState', getPublicRoomState(room));
    broadcastToRoom(room, 'playerJoined', {
      playerId: socket.id,
      playerName: name,
      isSpectator: false
    });
  });

  socket.on('sitDown', ({ seatIndex }) => {
    const info = playerSockets.get(socket.id);
    if (!info) return;
    const room = rooms.get(info.roomId);
    if (!room) return;
    if (room.status !== 'WAITING') {
      emitError(socket, 'GAME_IN_PROGRESS_CANNOT_STAND', '游戏中不能操作座位');
      return;
    }
    if (seatIndex < 0 || seatIndex > 7) return;
    if (room.seats[seatIndex]) {
      emitError(socket, 'SEAT_OCCUPIED', '座位已被占用');
      return;
    }

    const player = room.players.get(socket.id);
    if (player.seatIndex !== null) {
      room.seats[player.seatIndex] = null;
    }

    player.seatIndex = seatIndex;
    room.seats[seatIndex] = player;

    io.to(room.id).emit('seatUpdate', {
      seatIndex,
      playerId: player.id,
      playerName: player.name,
      chips: player.chips,
      status: 'occupied'
    });
    broadcastRoomState(room);
  });

  socket.on('standUp', () => {
    const info = playerSockets.get(socket.id);
    if (!info) return;
    const room = rooms.get(info.roomId);
    if (!room) return;
    if (room.status !== 'WAITING') {
      emitError(socket, 'GAME_IN_PROGRESS_CANNOT_STAND', '游戏中不能站起');
      return;
    }

    const player = room.players.get(socket.id);
    if (player && player.seatIndex !== null) {
      room.seats[player.seatIndex] = null;
      const idx = player.seatIndex;
      player.seatIndex = null;
      io.to(room.id).emit('seatUpdate', {
        seatIndex: idx,
        status: 'empty'
      });
      broadcastRoomState(room);
    }
  });

  socket.on('addBot', () => {
    const info = playerSockets.get(socket.id);
    if (!info) return;
    const room = rooms.get(info.roomId);
    if (!room) return;
    if (room.status !== 'WAITING') {
      emitError(socket, 'GAME_IN_PROGRESS', '游戏中不能添加电脑');
      return;
    }
    const seated = getSeatedPlayers(room);
    if (seated.length >= 8) {
      emitError(socket, 'ROOM_FULL', '房间已满');
      return;
    }

    const emptySeat = room.seats.findIndex(s => !s);
    if (emptySeat === -1) {
      emitError(socket, 'ROOM_FULL', '没有空座位');
      return;
    }

    const botId = `bot-${room.id}-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    const botName = `电脑${room.seats.filter(s => s && s.isBot).length + 1}`;
    const bot = {
      id: botId,
      name: botName,
      socketId: botId,
      seatIndex: emptySeat,
      chips: 1000,
      holeCards: [],
      folded: false,
      allIn: false,
      currentRoundBet: 0,
      totalHandBet: 0,
      disconnected: false,
      disconnectTime: null,
      sitOut: false,
      isBot: true,
      consecutiveTimeouts: 0
    };

    room.players = room.players || new Map();
    room.players.set(botId, bot);
    room.seats[emptySeat] = bot;

    io.to(room.id).emit('seatUpdate', {
      seatIndex: emptySeat,
      playerId: botId,
      playerName: botName,
      chips: 1000,
      status: 'occupied'
    });
    broadcastRoomState(room);
  });

  socket.on('setName', ({ name }) => {
    const info = playerSockets.get(socket.id);
    if (!info) return;
    const room = rooms.get(info.roomId);
    if (!room) return;
    const player = room.players.get(socket.id);
    if (!player) return;
    const newName = (name || '').toString().trim().slice(0, 12) || player.name;
    player.name = newName;
    if (player.seatIndex !== null && room.seats[player.seatIndex]) {
      room.seats[player.seatIndex].name = newName;
      io.to(room.id).emit('seatUpdate', {
        seatIndex: player.seatIndex,
        playerId: player.id,
        playerName: newName,
        chips: player.chips,
        status: 'occupied'
      });
    }
    broadcastRoomState(room);
  });

  socket.on('startGame', () => {
    const info = playerSockets.get(socket.id);
    if (!info) return;
    const room = rooms.get(info.roomId);
    if (!room) return;
    if (room.status !== 'WAITING') return;

    const seated = getSeatedPlayers(room);
    if (seated.length < 5) {
      emitError(socket, 'NOT_ENOUGH_PLAYERS', '至少需要5人才能开始');
      return;
    }

    if (startNewHand(room)) {
      broadcastRoomState(room);
      for (const player of room.seats) {
        if (player && !player.isBot && player.holeCards.length > 0) {
          const sock = io.sockets.sockets.get(player.socketId);
          if (sock) {
            sock.emit('yourCards', { cards: player.holeCards });
          }
        }
      }
      broadcastToRoom(room, 'phaseChange', {
        phase: 'PREFLOP',
        message: '发牌完成，请行动'
      });
      if (room.currentPlayerIndex !== null) {
        startTurnTimer(room);
        const p = room.seats[room.currentPlayerIndex];
        broadcastToRoom(room, 'playerTurn', {
          seatIndex: room.currentPlayerIndex,
          playerId: p ? p.id : null,
          timeoutSeconds: room.timeoutSeconds
        });
      }
    }
  });

  socket.on('playerAction', ({ action, amount }) => {
    const info = playerSockets.get(socket.id);
    if (!info) return;
    const room = rooms.get(info.roomId);
    if (!room) return;
    const player = room.players.get(socket.id);
    if (!player || player.seatIndex === null) return;

    const result = executePlayerAction(room, player.seatIndex, action, amount);
    if (!result.success) {
      emitError(socket, result.error, result.message);
    }
  });

  socket.on('chatMessage', ({ text }) => {
    const info = playerSockets.get(socket.id);
    if (!info) return;
    const room = rooms.get(info.roomId);
    if (!room) return;
    const t = (text || '').toString().slice(0, 200);
    const filtered = t.replace(/(他妈的|傻逼|草泥马|狗日)/g, '***');
    room.chatHistory.push({ from: info.player.name, text: filtered, timestamp: Date.now() });
    broadcastToRoom(room, 'chatBroadcast', { from: info.player.name, text: filtered, timestamp: Date.now() });
  });

  socket.on('leaveRoom', () => {
    const info = playerSockets.get(socket.id);
    if (!info) return;
    const room = rooms.get(info.roomId);
    if (!room) return;
    const player = room.players.get(socket.id);
    if (player) {
      if (player.seatIndex !== null) {
        room.seats[player.seatIndex] = null;
        io.to(room.id).emit('seatUpdate', { seatIndex: player.seatIndex, status: 'empty' });
      }
      room.players.delete(socket.id);
      playerSockets.delete(socket.id);
      io.to(room.id).emit('playerLeft', {
        seatIndex: player.seatIndex,
        playerId: player.id,
        reason: 'manual'
      });
      broadcastRoomState(room);
      maybeDestroyRoom(room.id);
    }
  });

  socket.on('disconnect', () => {
    const info = playerSockets.get(socket.id);
    if (!info) return;
    const room = rooms.get(info.roomId);
    if (!room) return;
    const player = room.players.get(socket.id);
    if (player) {
      player.disconnected = true;
      player.disconnectTime = Date.now();
      disconnectBuffers.set(socket.id, { roomId: room.id, seatIndex: player.seatIndex, time: Date.now() });

      if (room.status === 'WAITING') {
        if (player.seatIndex !== null) {
          room.seats[player.seatIndex] = null;
          io.to(room.id).emit('seatUpdate', { seatIndex: player.seatIndex, status: 'empty' });
        }
        room.players.delete(socket.id);
        playerSockets.delete(socket.id);
        broadcastToRoom(room, 'playerLeft', {
          seatIndex: player.seatIndex,
          playerId: player.id,
          reason: 'disconnect'
        });
        broadcastRoomState(room);
        maybeDestroyRoom(room.id);
      } else {
        broadcastToRoom(room, 'systemMessage', {
          type: 'warning',
          text: `${player.name} 已断线，座位保留5分钟`
        });
        broadcastRoomState(room);
        if (room.currentPlayerIndex === player.seatIndex) {
          executePlayerAction(room, player.seatIndex, 'fold', 0);
        }
      }
    }
  });
});

setInterval(() => {
  const now = Date.now();
  for (const [socketId, buf] of disconnectBuffers) {
    if (now - buf.time > 5 * 60 * 1000) {
      const room = rooms.get(buf.roomId);
      if (room && room.players) {
        const player = room.players.get(socketId);
        if (player && player.disconnected && !player.isBot) {
          if (player.seatIndex !== null && room.status === 'WAITING') {
            room.seats[player.seatIndex] = null;
            io.to(room.id).emit('seatUpdate', { seatIndex: player.seatIndex, status: 'empty' });
          }
          room.players.delete(socketId);
        }
        maybeDestroyRoom(buf.roomId);
      }
      playerSockets.delete(socketId);
      disconnectBuffers.delete(socketId);
    }
  }
}, 30000);

const PORT = 3066;
httpServer.listen(PORT, () => {
  console.log(`Poker server listening on http://localhost:${PORT}`);
});
