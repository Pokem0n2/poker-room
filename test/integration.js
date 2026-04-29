const { io } = require('socket.io-client');
const fs = require('fs');

const SERVER = 'http://localhost:3066';
const ROOM = 'integration-test';
const logs = [];
function log(...a){ logs.push(a.join(' ')); console.log(...a); }

let latestRoomState = null;
let latestGameState = null;

function createClient(name) {
  return new Promise((resolve) => {
    const s = io(SERVER, { transports: ['websocket'] });
    s.on('connect', () => {
      s.emit('joinRoom', { roomId: ROOM, playerName: name });
    });
    s.on('roomState', (st) => { latestRoomState = st; });
    s.on('gameState', (g) => { latestGameState = g; });
    s.on('yourCards', (c) => { s.myCards = c.cards; });
    s.on('error', (e) => log(name, 'error:', e.message));
    s.on('playerTurn', (t) => { s.turn = t; });
    s.on('phaseChange', (p) => log(name, 'phaseChange:', p.phase));
    s.on('showdown', (r) => log(name, 'showdown'));
    s.on('settleComplete', (sc) => log(name, 'settleComplete winners:', JSON.stringify(sc.winners)));
    s.on('roomState', (st) => { if (st.roomId === ROOM) resolve(s); });
  });
}

async function sleep(ms){ return new Promise(r=>setTimeout(r,ms)); }

async function run() {
  log('=== Integration Test Start ===');
  const sockets = [];
  for (let i=1;i<=5;i++) {
    const s = await createClient('P'+i);
    sockets.push(s);
    log('P'+i, 'joined');
    await sleep(200);
  }

  for (let i=0;i<5;i++) {
    sockets[i].emit('sitDown', { seatIndex: i });
    await sleep(200);
  }
  log('All seated');
  await sleep(500);

  sockets[0].emit('startGame');
  log('Start game emitted');
  await sleep(4000);

  log('Phase:', latestGameState ? latestGameState.phase : 'no gameState');
  if (!latestGameState || latestGameState.phase !== 'PREFLOP') {
    log('FAIL: not in PREFLOP');
    process.exit(1);
  }

  for (let round=0; round<80; round++) {
    if (latestGameState && latestGameState.phase === 'WAITING') {
      log('Back to WAITING, test passed!');
      break;
    }

    const idx = latestGameState ? latestGameState.currentPlayerIndex : null;
    if (idx == null) { await sleep(300); continue; }

    const seat = latestRoomState ? latestRoomState.seats[idx] : null;
    if (!seat || seat.status !== 'active') { await sleep(300); continue; }

    const action = (Math.random() > 0.7) ? 'raise' : ((Math.random() > 0.3) ? 'call' : 'fold');
    let amount = 0;
    if (action === 'raise') {
      amount = (latestGameState.currentBet || 0) + (latestGameState.minRaise || 2);
    }
    log('Action:', seat.playerName, action, amount, 'seat', idx);
    sockets[idx].emit('playerAction', { action, amount });
    await sleep(700);
  }

  if (!latestGameState || latestGameState.phase !== 'WAITING') {
    log('FAIL: did not return to WAITING');
    process.exit(1);
  }

  log('=== Integration Test PASSED ===');
  sockets.forEach(s=>s.close());
  fs.writeFileSync('test/integration-log.txt', logs.join('\n'), 'utf8');
  process.exit(0);
}

run().catch(e=>{ log(e); process.exit(1); });
