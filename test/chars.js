const fs = require('fs');
const { io } = require('socket.io-client');
const socket = io('http://localhost:3066', { transports: ['websocket'] });

socket.on('connect', () => {
  socket.emit('joinRoom', { roomId: 't', playerName: 'A' });
});

socket.on('error', (e) => {
  const codes = [];
  for (let i=0;i<e.message.length;i++) codes.push(e.message.charCodeAt(i).toString(16));
  fs.writeFileSync('test/chars.txt', 'message=' + e.message + '\ncodes=' + codes.join(','), 'utf8');
  socket.close();
  process.exit(0);
});

setTimeout(() => {
  socket.emit('sitDown', { seatIndex: 0 });
}, 300);
setTimeout(() => {
  socket.emit('startGame');
}, 600);
