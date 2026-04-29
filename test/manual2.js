const fs = require('fs');
const { io } = require('socket.io-client');
const socket = io('http://localhost:3066', { transports: ['websocket'] });
const logs = [];
function log(...args) { logs.push(args.map(a => typeof a === 'string' ? a : JSON.stringify(a)).join(' ')); }

socket.on('connect', () => {
  log('Connected');
  socket.emit('joinRoom', { roomId: 'test', playerName: 'Alice' });
});

socket.on('roomState', (s) => {
  log('roomState status:', s.status, 'seated:', s.seats.filter(x => x.status !== 'empty').length);
});

socket.on('gameState', (g) => {
  log('gameState phase:', g.phase, 'currentPlayer:', g.currentPlayerIndex, 'pot:', g.pot);
});

socket.on('error', (e) => log('error:', JSON.stringify(e)));

setTimeout(() => {
  socket.emit('sitDown', { seatIndex: 0 });
  log('sat down');
}, 500);

setTimeout(() => {
  socket.emit('startGame');
  log('start game');
}, 1000);

setTimeout(() => {
  fs.writeFileSync('test/manual-out.txt', logs.join('\n'), 'utf8');
  socket.close();
  process.exit(0);
}, 2000);
