const { io } = require('socket.io-client');
const http = require('http');

const SERVER_URL = 'http://localhost:3066';
const ROOM_ID = 'test-room-001';

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

function createClient(name) {
  return new Promise((resolve) => {
    const socket = io(SERVER_URL, { transports: ['websocket'] });
    socket.on('connect', () => {
      socket.emit('joinRoom', { roomId: ROOM_ID, playerName: name });
    });
    socket.on('roomState', (state) => {
      if (state.roomId === ROOM_ID) {
        resolve({ socket, state });
      }
    });
  });
}

async function runTest() {
  console.log('=== Poker Room Integration Test ===');

  // Create 5 clients
  const clients = [];
  for (let i = 1; i <= 5; i++) {
    const c = await createClient('Player' + i);
    clients.push(c);
    console.log(`Player${i} joined room`);
    await sleep(200);
  }

  // Sit down each player to different seats
  for (let i = 0; i < 5; i++) {
    clients[i].socket.emit('sitDown', { seatIndex: i });
    await sleep(200);
  }
  console.log('All players seated');

  await sleep(500);

  // Start game
  clients[0].socket.emit('startGame');
  console.log('Start game requested');

  // Wait for game to start
  await sleep(4000);

  // Check game state
  const states = await Promise.all(clients.map(c => new Promise(resolve => {
    c.socket.once('gameState', resolve);
  })));

  const gameState = states[0];
  console.log('Game phase:', gameState.phase);
  console.log('Current player:', gameState.currentPlayerIndex);
  console.log('Pot:', gameState.pot);
  console.log('Community cards:', gameState.communityCards.length);

  if (gameState.phase !== 'PREFLOP') {
    console.error('ERROR: Expected PREFLOP, got', gameState.phase);
    process.exit(1);
  }

  // Simulate a few actions until showdown or waiting
  let rounds = 0;
  while (rounds < 30) {
    const gs = await new Promise(resolve => {
      clients[0].socket.once('gameState', resolve);
    });

    if (gs.phase === 'WAITING') {
      console.log('Game returned to WAITING - test passed!');
      break;
    }

    const rs = await new Promise(resolve => {
      clients[0].socket.once('roomState', resolve);
    });

    const currentIdx = gs.currentPlayerIndex;
    if (currentIdx == null) {
      await sleep(500);
      rounds++;
      continue;
    }

    const client = clients[currentIdx];
    if (!client) {
      await sleep(500);
      rounds++;
      continue;
    }

    const p = rs.seats[currentIdx];
    if (!p || p.status !== 'active') {
      await sleep(500);
      rounds++;
      continue;
    }

    const action = Math.random() > 0.3 ? 'call' : 'fold';
    console.log(`  Player${currentIdx+1} (${currentIdx}) does ${action}`);
    client.socket.emit('playerAction', { action });
    await sleep(600);
    rounds++;
  }

  if (rounds >= 30) {
    console.error('ERROR: Game did not finish in expected rounds');
    process.exit(1);
  }

  console.log('=== Test PASSED ===');
  clients.forEach(c => c.socket.close());
  process.exit(0);
}

runTest().catch(err => {
  console.error(err);
  process.exit(1);
});
