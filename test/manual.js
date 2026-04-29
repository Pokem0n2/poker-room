const { io } = require('socket.io-client');
const socket = io('http://localhost:3066', { transports: ['websocket'] });

socket.on('connect', () => {
  console.log('Connected');
  socket.emit('joinRoom', { roomId: 'test', playerName: 'Alice' });
});

socket.on('roomState', (s) => {
  console.log('roomState status:', s.status, 'seated:', s.seats.filter(x => x.status !== 'empty').length);
});

socket.on('gameState', (g) => {
  console.log('gameState phase:', g.phase, 'currentPlayer:', g.currentPlayerIndex, 'pot:', g.pot);
});

socket.on('yourCards', (c) => {
  console.log('yourCards:', c.cards.length, 'cards');
});

socket.on('error', (e) => console.log('error:', e));

socket.on('playerTurn', (t) => console.log('playerTurn:', t.seatIndex));

setTimeout(() => {
  socket.emit('sitDown', { seatIndex: 0 });
  console.log('sat down');
}, 500);

setTimeout(() => {
  socket.emit('startGame');
  console.log('start game');
}, 1000);

setTimeout(() => {
  socket.close();
  process.exit(0);
}, 6000);
