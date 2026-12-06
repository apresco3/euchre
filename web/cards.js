/* Euchre display order. The left bower belongs to trump, including in a hand. */
'use strict';
const EuchreCards = (() => {
  const suits = ['spades','hearts','clubs','diamonds'];
  const next = {spades:'clubs',clubs:'spades',hearts:'diamonds',diamonds:'hearts'};
  const effectiveSuit = (card, trump) => card.rank===11 && card.suit===next[trump]?trump:card.suit;
  const strength = (card, trump) => effectiveSuit(card,trump)===trump && card.rank===11?(card.suit===trump?16:15):card.rank;
  function suitOrder(trump, cards=[]) {
    if(!trump) return suits;
    const opposite=suits.filter(s=>s!==trump && s!==next[trump]);
    // When only one opposite-color suit is held, put it between trump and next.
    const held=new Set(cards.filter(Boolean).map(c=>effectiveSuit(c,trump)));
    if(!held.has(opposite[0]) && held.has(opposite[1])) opposite.reverse();
    return [trump,opposite[0],next[trump],opposite[1]];
  }
  function sortHand(cards, trump) {
    const order=suitOrder(trump,cards);
    return cards.slice().sort((a,b)=>{
      if(!a || !b) return a?-1:b?1:0;
      return order.indexOf(effectiveSuit(a,trump))-order.indexOf(effectiveSuit(b,trump)) || strength(b,trump)-strength(a,trump);
    });
  }
  return {effectiveSuit,strength,suitOrder,sortHand};
})();
if(typeof module!=='undefined') module.exports=EuchreCards;
