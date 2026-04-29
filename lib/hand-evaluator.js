const { Hand } = require('pokersolver');

const SUIT_MAP = {
  spades: 's',
  hearts: 'h',
  diamonds: 'd',
  clubs: 'c'
};

const RANK_MAP = {
  '2': '2', '3': '3', '4': '4', '5': '5', '6': '6', '7': '7',
  '8': '8', '9': '9', '10': 'T', 'J': 'J', 'Q': 'Q', 'K': 'K', 'A': 'A'
};

function cardToString(card) {
  return RANK_MAP[card.rank] + SUIT_MAP[card.suit];
}

function createDeck() {
  const suits = ['spades', 'hearts', 'diamonds', 'clubs'];
  const ranks = ['2','3','4','5','6','7','8','9','10','J','Q','K','A'];
  const deck = [];
  for (const suit of suits) {
    for (const rank of ranks) {
      deck.push({ rank, suit });
    }
  }
  return deck;
}

function shuffleDeck(deck) {
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

function evaluateSevenCards(cards) {
  const strs = cards.map(cardToString);
  return Hand.solve(strs);
}

function compareHands(handResults) {
  return Hand.winners(handResults);
}

function getHandRankName(hand) {
  return hand.name;
}

module.exports = {
  cardToString,
  createDeck,
  shuffleDeck,
  evaluateSevenCards,
  compareHands,
  getHandRankName
};
