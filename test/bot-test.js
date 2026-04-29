const { io } = require('socket.io-client');
const fs = require('fs');

const SERVER = 'http://localhost:3066';
const ROOM = 'bot-test';
const logs = [];
function log(...a){ logs.push(a.join(' ')); console.log(...a); }

let latestGameState = null;
let latestRoomState = null;

function createClient(name) {
  return new Promise((resolve) => {
    const s = io(SERVER, { transports: ['websocket'] });
    s.on('connect', () => s.emit('joinRoom', { roomId: ROOM, playerName: name }));
    s.on('roomState', (st) => { latestRoomState = st; });
    s.on('gameState', (g) => { latestGameState = g; });
    s.on('error', (e) => log(name, 'error:', e.message));
    s.on('playerTurn', (t) => { s.turn = t; });
    s.on('phaseChange', (p) => log(name, 'phaseChange:', p.phase));
    s.on('showdown', () => log(name, 'showdown'));
    s.on('settleComplete', (sc) => log(name, 'settleComplete winners:', JSON.stringify(sc.winners)));
    s.on('roomState', (st) => { if (st.roomId === ROOM) resolve(s); });
  });
}

async function sleep(ms){ return new Promise(r=>setTimeout(r,ms)); }

async function run() {
  log('=== Bot Test Start ===');
  const s = await createClient('Human');
  log('Human joined');
  await sleep(300);

  s.emit('sitDown', { seatIndex: 0 });
  await sleep(300);

  // Add 4 bots
  for (let i=0;i<4;i++) {
    s.emit('addBot');
    await sleep(300);
  }

  const seated = latestRoomState ? latestRoomState.seats.filter(x => x && x.status !== 'empty').length : 0;
  log('Seated:', seated);

  s.emit('startGame');
  log('Start game');
  await sleep(4000);

  log('Phase after start:', latestGameState ? latestGameState.phase : 'none');

  // Let bots play, human just checks/folds when its turn
  for (let round=0; round<100; round++) {
    if (latestGameState && latestGameState.phase === 'WAITING') {
      log('Back to WAITING!');
      break;
    }
    const idx = latestGameState ? latestGameState.currentPlayerIndex : null;
    if (idx === 0) {
      log('Human turn, folding');
      s.emit('playerAction', { action: 'fold' });
    }
    await sleep(500);
  }

  if (!latestGameState || latestGameState.phase !== 'WAITING') {
    log('FAIL: did not finish');
    process.exit(1);
  }

  log('=== Bot Test PASSED ===');
  s.close();
  fs.writeFileSync('test/bot-log.txt', logs.join('\n'), 'utf8');
  process.exit(0);
}

run().catch(e=>{ log(e); process.exit(1); });
