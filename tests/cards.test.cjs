const test=require('node:test');
const assert=require('node:assert/strict');
const {sortHand,effectiveSuit,suitOrder}=require('../web/cards.js');
const suits=['spades','hearts','clubs','diamonds'];
const next={spades:'clubs',clubs:'spades',hearts:'diamonds',diamonds:'hearts'};
const card=(suit,rank)=>({suit,rank,id:`${suit}:${rank}`});
const deck=suits.flatMap(s=>[9,10,11,12,13,14].map(r=>card(s,r)));

const alternating={spades:['spades','hearts','clubs','diamonds'],clubs:['clubs','hearts','spades','diamonds'],hearts:['hearts','spades','diamonds','clubs'],diamonds:['diamonds','spades','hearts','clubs']};

for(const trump of suits) test(`${trump}: bowers lead trump, suit colors alternate, all suits descend`,()=>{
  const sorted=sortHand(deck,trump);
  const expectedTrump=[card(trump,11),card(next[trump],11),...[14,13,12,10,9].map(r=>card(trump,r))];
  assert.deepEqual(sorted.slice(0,7),expectedTrump);
  assert.deepEqual(suitOrder(trump),alternating[trump]);
  const remaining=alternating[trump].slice(1).flatMap(s=>(s===next[trump]?[14,13,12,10,9]:[14,13,12,11,10,9]).map(r=>card(s,r)));
  assert.deepEqual(sorted.slice(7),remaining);
  assert.equal(effectiveSuit(card(next[trump],11),trump),trump);
  for(let offset=0;offset<24;offset++) {
    const shuffled=[...deck.slice(offset),...deck.slice(0,offset)].reverse();
    assert.deepEqual(sortHand(shuffled,trump),sorted);
  }
});

test('before trump is called, group natural suits high to low without moving the input',()=>{
  const original=deck.slice();
  assert.deepEqual(sortHand(deck,null),suits.flatMap(s=>[14,13,12,11,10,9].map(r=>card(s,r))));
  assert.deepEqual(deck,original);
});

test('six-card pickup and hidden hands preserve card identities and counts',()=>{
  const hand=[card('diamonds',14),card('hearts',9),card('diamonds',11),card('clubs',13),card('hearts',11),card('spades',14)];
  assert.deepEqual(sortHand(hand,'hearts').map(c=>c.id),['hearts:11','diamonds:11','hearts:9','spades:14','diamonds:14','clubs:13']);
  assert.deepEqual(sortHand([null,null,null,null,null],'hearts'),[null,null,null,null,null]);
});

test('a lone opposite-color suit separates trump and next even when the default separator is absent',()=>{
  for(const trump of suits) {
    const opposite=alternating[trump][3];
    const hand=[card(next[trump],14),card(opposite,14),card(trump,14)];
    assert.deepEqual(sortHand(hand,trump).map(c=>c.suit),[trump,opposite,next[trump]]);
  }
});
