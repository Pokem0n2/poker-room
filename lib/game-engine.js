const { createDeck, shuffleDeck, evaluateSevenCards, compareHands, getHandRankName } = require('./hand-evaluator');

const STARTING_CHIPS = 1000;
const SB_BASE = 1;
const BB_BASE = 2;
const HAND_COUNT_PER_LEVEL = 10;

function createRoom(id) {
  return {
    id,
    status: 'WAITING',
    seats: Array(8).fill(null),
    deck: [],
    communityCards: [],
    pot: 0,
    sidePots: [],
    dealerIndex: 0,
    sbIndex: 1,
    bbIndex: 2,
    currentPlayerIndex: null,
    currentBet: 0,
    minRaise: BB_BASE,
    blindLevel: 0,
    handCount: 0,
    lastActionTime: null,
    timer: null,
    chatHistory: [],
    createdAt: Date.now(),
    actionHistory: [],
    timeoutSeconds: 60,
    timeoutRemaining: 0
  };
}

function getSeatedPlayers(room) {
  return room.seats.filter(p => p !== null && !p.sitOut);
}

function getActivePlayers(room) {
  return room.seats.filter(p => p !== null && !p.folded && !p.sitOut);
}

function getNonFoldedPlayers(room) {
  return room.seats.filter(p => p !== null && !p.folded);
}

function getSmallBlind(level) {
  return SB_BASE * Math.pow(2, level);
}

function getBigBlind(level) {
  return BB_BASE * Math.pow(2, level);
}

function resetPlayerForNewHand(player) {
  player.holeCards = [];
  player.folded = false;
  player.allIn = false;
  player.currentRoundBet = 0;
  player.totalHandBet = 0;
  player.disconnected = false;
}

function findNextSeat(room, fromIndex) {
  let idx = (fromIndex + 1) % 8;
  let attempts = 0;
  while (!room.seats[idx] && attempts < 16) {
    idx = (idx + 1) % 8;
    attempts++;
  }
  return idx;
}

function findNextActive(room, fromIndex) {
  let idx = (fromIndex + 1) % 8;
  let attempts = 0;
  while (attempts < 16) {
    const p = room.seats[idx];
    if (p && !p.folded && !p.allIn && !p.sitOut) {
      return idx;
    }
    idx = (idx + 1) % 8;
    attempts++;
  }
  return null;
}

function postBlind(player, amount, room) {
  const actual = Math.min(amount, player.chips);
  player.chips -= actual;
  player.currentRoundBet = actual;
  player.totalHandBet = actual;
  if (player.chips === 0) {
    player.allIn = true;
  }
  room.pot += actual;
}

function startNewHand(room) {
  const seated = getSeatedPlayers(room);
  if (seated.length < 5 || seated.length > 8) {
    return false;
  }

  room.handCount++;
  if (room.handCount % HAND_COUNT_PER_LEVEL === 1 && room.handCount > 1) {
    room.blindLevel++;
  }

  room.status = 'PREFLOP';
  room.deck = shuffleDeck(createDeck());
  room.communityCards = [];
  room.pot = 0;
  room.sidePots = [];
  room.currentBet = 0;
  room.minRaise = getBigBlind(room.blindLevel);
  room.actionHistory = [];
  room.lastActionTime = Date.now();

  for (const player of room.seats) {
    if (player) {
      resetPlayerForNewHand(player);
    }
  }

  let attempts = 0;
  do {
    room.dealerIndex = (room.dealerIndex + 1) % 8;
    attempts++;
  } while (!room.seats[room.dealerIndex] && attempts < 16);

  room.sbIndex = findNextSeat(room, room.dealerIndex);
  room.bbIndex = findNextSeat(room, room.sbIndex);

  for (const player of room.seats) {
    if (player && !player.sitOut) {
      player.holeCards = [room.deck.pop(), room.deck.pop()];
    }
  }

  const sbAmount = getSmallBlind(room.blindLevel);
  const bbAmount = getBigBlind(room.blindLevel);

  const sbPlayer = room.seats[room.sbIndex];
  const bbPlayer = room.seats[room.bbIndex];

  if (sbPlayer) postBlind(sbPlayer, sbAmount, room);
  if (bbPlayer) postBlind(bbPlayer, bbAmount, room);

  room.currentBet = bbAmount;
  room.minRaise = bbAmount;

  const firstAct = findNextActive(room, room.bbIndex);
  room.currentPlayerIndex = firstAct;

  return true;
}

function isRoundComplete(room) {
  const active = getActivePlayers(room);
  if (active.length <= 1) return true;

  const nonFolded = getNonFoldedPlayers(room);
  const allAllIn = nonFolded.every(p => p.allIn);
  if (allAllIn) return true;

  for (const p of nonFolded) {
    if (!p.allIn && p.currentRoundBet !== room.currentBet) {
      return false;
    }
  }
  if (room.actionHistory.length === 0) return false;
  return true;
}

function recordAction(room, player, action, amount) {
  room.actionHistory.push({
    seatIndex: player.seatIndex,
    action,
    amount,
    timestamp: Date.now()
  });
}

function advanceTurn(room) {
  if (isRoundComplete(room)) {
    proceedPhase(room);
    return;
  }
  const next = findNextActive(room, room.currentPlayerIndex);
  room.currentPlayerIndex = next;
  if (next === null) {
    proceedPhase(room);
  }
}

function doFold(room, player) {
  player.folded = true;
  recordAction(room, player, 'fold', 0);
  advanceTurn(room);
  return { success: true };
}

function doCheck(room, player) {
  recordAction(room, player, 'check', 0);
  advanceTurn(room);
  return { success: true };
}

function doCall(room, player) {
  const toCall = room.currentBet - player.currentRoundBet;
  if (toCall <= 0) {
    return doCheck(room, player);
  }
  const actual = Math.min(toCall, player.chips);
  player.chips -= actual;
  player.currentRoundBet += actual;
  player.totalHandBet += actual;
  room.pot += actual;
  if (player.chips === 0) {
    player.allIn = true;
  }
  recordAction(room, player, 'call', actual);
  advanceTurn(room);
  return { success: true };
}

function doRaise(room, player, amount, bb) {
  const minRaiseTotal = room.currentBet + room.minRaise;
  const totalNeeded = amount - player.currentRoundBet;
  const isAllIn = totalNeeded === player.chips;

  if (amount < minRaiseTotal && !isAllIn) {
    return { success: false, error: 'INVALID_AMOUNT', message: `加注额至少为 ${minRaiseTotal}` };
  }

  if (totalNeeded > player.chips) {
    return { success: false, error: 'INSUFFICIENT_CHIPS', message: '筹码不足' };
  }

  const raiseSize = amount - room.currentBet;
  room.minRaise = raiseSize > 0 ? raiseSize : bb;
  room.currentBet = amount;

  player.chips -= totalNeeded;
  player.currentRoundBet += totalNeeded;
  player.totalHandBet += totalNeeded;
  room.pot += totalNeeded;
  if (player.chips === 0) {
    player.allIn = true;
  }
  recordAction(room, player, 'raise', amount);
  advanceTurn(room);
  return { success: true };
}

function doAllIn(room, player) {
  const amount = player.chips;
  const totalBet = player.currentRoundBet + amount;

  if (totalBet > room.currentBet) {
    const raiseSize = totalBet - room.currentBet;
    if (raiseSize > room.minRaise) {
      room.minRaise = raiseSize;
    }
    room.currentBet = totalBet;
  }

  player.chips = 0;
  player.currentRoundBet += amount;
  player.totalHandBet += amount;
  room.pot += amount;
  player.allIn = true;
  recordAction(room, player, 'allin', totalBet);
  advanceTurn(room);
  return { success: true };
}

function playerAction(room, seatIndex, action, amount = 0) {
  const player = room.seats[seatIndex];
  if (!player || player.folded || player.allIn || player.sitOut) {
    return { success: false, error: 'INVALID_ACTION', message: '玩家无法行动' };
  }
  if (room.currentPlayerIndex !== seatIndex) {
    return { success: false, error: 'NOT_YOUR_TURN', message: '未轮到你的回合' };
  }

  const bb = getBigBlind(room.blindLevel);

  switch (action) {
    case 'fold':
      return doFold(room, player);
    case 'check':
      if (room.currentBet > 0 && player.currentRoundBet < room.currentBet) {
        return { success: false, error: 'INVALID_ACTION', message: '有人下注，不能过牌' };
      }
      return doCheck(room, player);
    case 'call':
      return doCall(room, player);
    case 'raise':
      return doRaise(room, player, amount, bb);
    case 'allin':
      return doAllIn(room, player);
    default:
      return { success: false, error: 'INVALID_ACTION', message: '未知操作' };
  }
}

function proceedPhase(room) {
  for (const p of room.seats) {
    if (p) {
      p.currentRoundBet = 0;
    }
  }
  room.currentBet = 0;
  room.minRaise = getBigBlind(room.blindLevel);

  const nonFolded = getNonFoldedPlayers(room);
  if (nonFolded.length === 1) {
    room.status = 'SHOWDOWN';
    return;
  }

  switch (room.status) {
    case 'PREFLOP':
      room.communityCards.push(room.deck.pop(), room.deck.pop(), room.deck.pop());
      room.status = 'FLOP';
      break;
    case 'FLOP':
      room.communityCards.push(room.deck.pop());
      room.status = 'TURN';
      break;
    case 'TURN':
      room.communityCards.push(room.deck.pop());
      room.status = 'RIVER';
      break;
    case 'RIVER':
      room.status = 'SHOWDOWN';
      break;
    default:
      return;
  }

  if (room.status !== 'SHOWDOWN') {
    const first = findNextActive(room, room.dealerIndex);
    room.currentPlayerIndex = first;
    if (first === null) {
      // All remaining players are all-in, auto-proceed to next phase
      proceedPhase(room);
    }
  }
}

function calculateSidePots(room) {
  const players = room.seats
    .filter(p => p !== null && !p.folded)
    .sort((a, b) => a.totalHandBet - b.totalHandBet);

  const pots = [];
  let processed = 0;

  while (players.length > 0) {
    const minBet = players[0].totalHandBet - processed;
    if (minBet <= 0) {
      players.shift();
      continue;
    }

    const eligible = players.map(p => p.seatIndex);
    let actualPot = 0;
    for (const p of room.seats) {
      if (!p) continue;
      const contribution = Math.min(Math.max(p.totalHandBet - processed, 0), minBet);
      actualPot += contribution;
    }

    if (actualPot > 0) {
      pots.push({ amount: actualPot, eligible });
    }
    processed += minBet;
    players.shift();
  }

  return pots;
}

function showdown(room) {
  const nonFolded = getNonFoldedPlayers(room);
  if (nonFolded.length === 1) {
    const winner = nonFolded[0];
    winner.chips += room.pot;
    return {
      winners: [{ seatIndex: winner.seatIndex, wonAmount: room.pot, handName: '其他玩家弃牌' }],
      results: room.seats.map((p, idx) => p ? {
        seatIndex: idx,
        playerId: p.id,
        cards: p.holeCards,
        handRank: '',
        handName: p.folded ? '弃牌' : '其他玩家弃牌',
        wonPot: p.folded ? 0 : room.pot,
        isWinner: !p.folded
      } : null).filter(Boolean)
    };
  }

  const evaluated = [];
  for (const p of nonFolded) {
    const cards = [...p.holeCards, ...room.communityCards];
    const hand = evaluateSevenCards(cards);
    evaluated.push({ player: p, hand, seatIndex: p.seatIndex });
  }

  const sidePots = calculateSidePots(room);
  const potWinners = {};

  for (let i = sidePots.length - 1; i >= 0; i--) {
    const pot = sidePots[i];
    const eligiblePlayers = evaluated.filter(e => pot.eligible.includes(e.seatIndex));
    if (eligiblePlayers.length === 0) continue;

    const hands = eligiblePlayers.map(e => e.hand);
    const winners = compareHands(hands);
    const winningIndices = new Set();
    for (const w of winners) {
      const idx = eligiblePlayers.find(e => e.hand === w).seatIndex;
      winningIndices.add(idx);
    }

    const share = Math.floor(pot.amount / winningIndices.size);
    for (const idx of winningIndices) {
      if (!potWinners[idx]) potWinners[idx] = 0;
      potWinners[idx] += share;
    }
  }

  if (sidePots.length === 0) {
    const hands = evaluated.map(e => e.hand);
    const winners = compareHands(hands);
    const share = Math.floor(room.pot / winners.length);
    for (const w of winners) {
      const idx = evaluated.find(e => e.hand === w).seatIndex;
      potWinners[idx] = share;
    }
  }

  for (const [seatIdx, amount] of Object.entries(potWinners)) {
    const p = room.seats[seatIdx];
    if (p) {
      p.chips += amount;
    }
  }

  const results = room.seats.map((p, idx) => {
    if (!p) return null;
    const ev = evaluated.find(e => e.seatIndex === idx);
    return {
      seatIndex: idx,
      playerId: p.id,
      cards: p.holeCards,
      handRank: ev ? ev.hand.rank : 0,
      handName: ev ? getHandRankName(ev.hand) : (p.folded ? '弃牌' : ''),
      wonPot: potWinners[idx] || 0,
      isWinner: (potWinners[idx] || 0) > 0
    };
  }).filter(Boolean);

  return {
    winners: Object.entries(potWinners).map(([seatIdx, amount]) => ({
      seatIndex: parseInt(seatIdx),
      wonAmount: amount
    })),
    results
  };
}

function getPublicGameState(room) {
  return {
    phase: room.status,
    communityCards: room.communityCards,
    pot: room.pot,
    mainPot: room.pot,
    sidePots: room.sidePots,
    currentBet: room.currentBet,
    currentPlayerIndex: room.currentPlayerIndex,
    minRaise: room.minRaise,
    timeoutSeconds: room.timeoutSeconds,
    timeoutRemaining: room.timeoutRemaining,
    dealerIndex: room.dealerIndex,
    sbIndex: room.sbIndex,
    bbIndex: room.bbIndex,
    blindLevel: room.blindLevel,
    handCount: room.handCount
  };
}

function getPublicRoomState(room) {
  return {
    roomId: room.id,
    status: room.status,
    seats: room.seats.map((p, idx) => p ? {
      seatIndex: idx,
      playerId: p.id,
      playerName: p.name,
      chips: p.chips,
      status: p.sitOut ? 'sitout' : (p.folded ? 'folded' : (p.allIn ? 'allin' : 'active')),
      disconnected: p.disconnected,
      currentRoundBet: p.currentRoundBet,
      totalHandBet: p.totalHandBet
    } : { seatIndex: idx, status: 'empty' }),
    dealerIndex: room.dealerIndex,
    sbIndex: room.sbIndex,
    bbIndex: room.bbIndex,
    blindLevel: room.blindLevel,
    handCount: room.handCount
  };
}

module.exports = {
  createRoom,
  startNewHand,
  playerAction,
  showdown,
  getSeatedPlayers,
  getActivePlayers,
  getNonFoldedPlayers,
  getPublicGameState,
  getPublicRoomState,
  getSmallBlind,
  getBigBlind,
  findNextSeat,
  findNextActive,
  isRoundComplete,
  proceedPhase,
  calculateSidePots
};
