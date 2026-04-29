const { io } = require('socket.io-client');
const fs = require('fs');

const SERVER = 'http://localhost:3066';
const ROOM = 'bot-test2';
const logs = [];
function log(...a){ logs.push(a.join(' ')); console.log(...a); }

let latestGameState = null;
let latestRoomState = null;
let humanFolded = false;

function createClient(name) {
  return new Promise((resolve) => {
    const s = io(SERVER, { transports: ['websocket'] });
    s.on('connect', () => s.emit('joinRoom', { roomId: ROOM, playerName: name }));
    s.on('roomState', (st) => { latestRoomState = st; });
    s.on('gameState', (g) => { latestGameState = g; });
    s.on('error', (e) => log(name, 'error:', e.message));
    s.on('playerTurn', (t) => log('playerTurn', t.seatIndex));
    s.on('playerActionConfirm', (a) => log('confirm', a.seatIndex, a.action));
    s.on('phaseChange', (p) => log('phaseChange:', p.phase));
    s.on('showdown', () => log('showdown'));
    s.on('settleComplete', (sc) => log('settleComplete'));
    s.on('roomState', (st) => { if (st.roomId === ROOM) resolve(s); });
  });
}

async function sleep(ms){ return new Promise(r=>setTimeout(r,ms)); }

async function run() {
  log('=== Bot Test Start ===');
  const s = await createClient('Human');
  s.emit('sitDown', { seatIndex: 0 });
  await sleep(300);
  for (let i=0;i<4;i++) { s.emit('addBot'); await sleep(300); }
  log('Seated:', latestRoomState.seats.filter(x=>x&&x.status!=='empty').length);

  s.emit('startGame');
  await sleep(4000);
  log('Phase:', latestGameState.phase, 'current:', latestGameState.currentPlayerIndex);

  // Only fold once when it's human turn
  for (let round=0; round<60; round++) {
    if (latestGameState.phase === 'WAITING') { log('WAITING!'); break; }
    if (latestGameState.currentPlayerIndex === 0 && !humanFolded) {
      log('Human folding');
      s.emit('playerAction', { action: 'fold' });
      humanFolded = true;
    }
    log('tick', latestGameState.phase, 'current:', latestGameState.currentPlayerIndex);
    await sleep(800);
  }

  log('Final phase:', latestGameState ? latestGameState.phase : 'none');
  s.close();
  fs.writeFileSync('test/bot-debug.txt', logs.join('\n'), 'utf8');
  process.exit(0);
}

run().catch(e=>{ log(e); process.exit(1); });
