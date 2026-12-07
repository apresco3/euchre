/* The browser renders the table. All rules and all bot choices run on the server. */
'use strict';
const $ = id => document.getElementById(id);
const symbols = {clubs:'♣', diamonds:'♦', hearts:'♥', spades:'♠'};
const names = ['South','West','North','East'];
const ranks = {11:'J',12:'Q',13:'K',14:'A'};
let state = null, session = null, paused = false, busy = false, timer = null;
let checkpoint = null;
const localTable = ['localhost','127.0.0.1'].includes(location.hostname);
document.querySelector('.local-badge').textContent=localTable?'LOCAL TABLE':'YOUR TABLE';
let pendingNew = false;
let presented = null, animating = false, collectedTrick = null, reviewTrick = false, dealPending = false;
let bidNotice=null, bidNoticeTimer=null, bidAlone=false;
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
let storedMotion = null;
try {storedMotion=localStorage.getItem('euchre-motion');} catch (_) { /* Storage can be disabled. */ }
$('motion').checked = !reducedMotion.matches && storedMotion!=='off';
$('motion').disabled = reducedMotion.matches;
$('motion').title = reducedMotion.matches?'Disabled by your reduced-motion preference':'Animate dealing, card play, and trick collection';
const trickKey = s => `${session}:${s.hand_number}:${s.tricks[0]+s.tricks[1]}`;
const motionEnabled = () => $('motion').checked && !reducedMotion.matches;
const esc = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const cardName = c => `${ranks[c.rank] || c.rank} of ${c.suit}`;
const red = c => c.suit === 'hearts' || c.suit === 'diamonds';

function cardHtml(card, classes='', action=null) {
  if (!card) return `<span class="card back ${classes}" role="img" aria-label="Hidden card"></span>`;
  const trump=state?.trump;
  const isTrump=!!trump && EuchreCards.effectiveSuit(card,trump)===trump;
  const isLeft=isTrump && card.suit!==trump;
  const description=cardName(card)+(isTrump?(isLeft?' · Left bower · Trump':' · Trump'):'');
  const corner=`<span class="card-corner"><span>${ranks[card.rank] || card.rank}</span><span class="suit">${symbols[card.suit]}</span></span>`;
  const content = `${corner}<span class="card-pip" aria-hidden="true">${symbols[card.suit]}</span><span class="card-reverse" aria-hidden="true">${corner}</span>${isTrump?'<span class="trump-ribbon" aria-hidden="true">TRUMP</span>':''}`;
  const cls = `card ${red(card)?'red':''} ${classes} ${isTrump?'trump-card':''}`;
  if (action) return `<button class="${cls}" data-card="${card.id}" data-trump="${isTrump}" data-action="${esc(action.key)}" aria-label="${esc(action.label)}${isTrump?' — trump':''}${isLeft?', left bower':''}" title="${esc(description)}" ${busy||animating||bidNotice?'disabled':''}>${content}</button>`;
  return `<span class="${cls}" data-card="${card.id}" data-trump="${isTrump}" role="img" aria-label="${esc(description)}" title="${esc(description)}">${content}</span>`;
}

function renderTableMarker(s) {
  const marker=$('table-marker');
  marker.hidden=false;
  marker.dataset.trump=s.trump || 'none';
  const label=s.trump?s.trump[0].toUpperCase()+s.trump.slice(1):'Not called';
  const ourTeam=s.mode==='play'?'YOU & NORTH':'SOUTH & NORTH';
  marker.setAttribute('aria-label',`Trump: ${label}. ${s.mode==='play'?'You and North':'South and North'} ${s.scores[0]}, West and East ${s.scores[1]}. First to 10.`);
  marker.innerHTML=`<div class="marker-team marker-us"><span>${ourTeam}</span><strong>${s.scores[0]}</strong><small>POINTS</small></div><div class="marker-trump"><span class="marker-heading">WHAT’S TRUMP?</span><div class="trump-dial" aria-hidden="true"><span class="dial-suit dial-spades">♠</span><span class="dial-suit dial-hearts">♥</span><span class="dial-suit dial-clubs">♣</span><span class="dial-suit dial-diamonds">♦</span><span class="dial-pointer"></span><span class="dial-pin"></span></div><strong>${label}</strong></div><div class="marker-team marker-them"><span>WEST & EAST</span><strong>${s.scores[1]}</strong><small>POINTS</small></div>`;
}

function expireBidNotice() {
  clearTimeout(bidNoticeTimer);
  bidNoticeTimer=setTimeout(()=>{
    bidNoticeTimer=null;
    if(document.hidden) return;
    bidNotice=null;render();
  },Math.max(1400,Math.min(2400,Number($('speed').value))));
}

function updateBidNotice(previous,s) {
  if(!previous || previous.session!==session || previous.state.hand_number!==s.hand_number) {
    clearTimeout(bidNoticeTimer);bidNotice=null;bidAlone=false;
    return;
  }
  if(s.bids.length===previous.state.bids.length+1) {
    bidNotice=s.bids.at(-1);
    expireBidNotice();
  }
}

function bidNoticeHtml(s) {
  const bid=bidNotice;
  const [kind,suit,alone]=bid.action.split(':');
  const human=bid.seat===0 && s.mode==='play';
  const who=human?'You':names[bid.seat];
  const called=kind==='call';
  return `<div class="bid-notice ${called?'called':''}" role="status"><span class="eyebrow">${who}</span>${called?`<span class="bid-notice-suit ${['hearts','diamonds'].includes(suit)?'red':''}">${symbols[suit]}</span><strong>${human?'Call':'Calls'} ${suit[0].toUpperCase()+suit.slice(1)}</strong><small>${alone==='1'?'Going alone · partner sits out':'Trump is set'}</small>`:`<strong>${human?'PASS':'PASSES'}</strong><small>The bidding moves on</small>`}</div>`;
}

function bidPickerHtml(s) {
  const choices=s.actions.filter(a=>a.kind==='call' && a.alone===bidAlone);
  const pass=s.actions.find(a=>a.kind==='pass');
  const locked=busy || animating || !!bidNotice;
  return `<div class="bid-picker" role="group" aria-label="Choose trump"><h2>${s.round===1?'Order it up?':'Select Trump'}</h2>${pass?`<button class="bid-pass" data-action="pass" ${locked?'disabled':''}>Pass</button>`:'<p class="bid-forced">Dealer must call trump</p>'}<div class="bid-suit-choices">${s.round===1?`<div class="bid-upcard">${cardHtml(s.upcard,'upcard')}</div>`:''}${choices.map(a=>`<button data-action="${esc(a.key)}" aria-label="${esc(a.label)}" class="bid-suit ${red({suit:a.suit})?'red':''}" ${locked?'disabled':''}><strong>${symbols[a.suit]}</strong><span>${s.round===1?'Order up':a.suit[0].toUpperCase()+a.suit.slice(1)}</span></button>`).join('')}</div><label class="bid-alone"><input id="bid-alone" type="checkbox" ${bidAlone?'checked':''} ${locked?'disabled':''}> Go alone</label></div>`;
}

function snapshotTable() {
  return names.map((_, p) => {
    const seat = $('seat-'+p);
    return {rect:seat.getBoundingClientRect(), cards:[...seat.querySelectorAll('.hand .card')].map(el=>({id:el.dataset.card,rect:el.getBoundingClientRect()})).filter(c=>c.rect.width>0 && c.rect.height>0)};
  });
}

function winnerHtml(s) {
  return `<div class="winner-message"><span class="winner-symbol">${symbols[s.trump]}</span><strong>${names[s.last_winner]} takes the trick</strong><small>${s.tricks[0]}–${s.tricks[1]} tricks this hand</small><button class="quiet review-trick" id="review-trick">Review trick</button></div>`;
}

async function animateTable(previous, s, before) {
  const fresh=dealPending;
  dealPending=false;
  if (!motionEnabled() || (!fresh && (!previous || previous.session!==session || previous.state.revision===s.revision))) return;
  const old = previous?.state;
  const deal = fresh || old.hand_number!==s.hand_number;
  const won = !deal && s.tricks[0]+s.tricks[1]>old.tricks[0]+old.tricks[1];
  const oldIds = new Set(old?.trick.map(p=>p.card.id) || []);
  const incoming = (won?s.last_trick:s.trick).filter(p=>!oldIds.has(p.card.id));
  if (!deal && !incoming.length) return;
  animating = true;
  clearTimeout(timer);
  const flightTime = Math.max(380, Math.min(560, Number($('speed').value)*.65));
  const flights = [];
  // Flight coordinates belong to the viewport, independently of table transforms.
  const layer=document.createElement('div');
  layer.className='card-flight-layer';layer.setAttribute('aria-hidden','true');
  document.body.append(layer);
  const fly = (el, source, duration, delay=0) => {
    const target=el.getBoundingClientRect();
    if(!target.width || !source.width) return;
    const clone=el.cloneNode(true);
    clone.removeAttribute('data-action');clone.removeAttribute('id');
    clone.disabled=false;
    const width=el.offsetWidth, height=el.offsetHeight;
    Object.assign(clone.style,{
      position:'fixed',left:`${target.left+target.width/2-width/2}px`,top:`${target.top+target.height/2-height/2}px`,
      right:'auto',bottom:'auto',width:`${width}px`,height:`${height}px`,margin:'0',
      fontSize:getComputedStyle(el).fontSize,transformOrigin:'50% 50%',transition:'none',opacity:'1',
    });
    layer.append(clone);
    const base=getComputedStyle(el).transform;
    const dx=source.left+source.width/2-target.left-target.width/2;
    const dy=source.top+source.height/2-target.top-target.height/2;
    el.style.visibility='hidden';
    const animation=clone.animate([
      {transform:`translate(${dx}px, ${dy}px) scale(${Math.min(1.5,source.width/target.width)}) ${base==='none'?'':base}`},
      {transform:base},
    ],{duration,delay,easing:'cubic-bezier(.22,.61,.36,1)',fill:'both'});
    flights.push(animation.finished.catch(()=>{}).finally(()=>{el.style.visibility='';clone.remove();}));
  };
  if (deal) {
    const dealer=before[s.dealer].rect.width?before[s.dealer].rect:$('seat-'+s.dealer).getBoundingClientRect();
    const source={left:dealer.left+dealer.width/2-25,top:dealer.top+dealer.height/2-36,width:50,height:72};
    for (let p=0;p<4;p++) [...$('seat-'+p).querySelectorAll('.hand .card')].forEach((el,i)=>fly(el,source,flightTime,i*65+p*20));
  } else {
    if(won) {
      $('table-center').querySelector('.trick-display')?.classList.remove('last-trick');
      const caption=$('table-center').querySelector('.trick-caption');
      if(caption) caption.textContent='TRICK '+(old.tricks[0]+old.tricks[1]+1);
    }
    // Keep the acting seat highlighted until its card reaches the trick.
    names.forEach((_,p)=>$('seat-'+p).classList.toggle('turn',p===old.turn));
    $('turn-status').textContent=`${old.turn===0 && s.mode==='play'?'You':names[old.turn]} playing`;
    for (const play of incoming) {
      const el=$('table-center').querySelector(`[data-card="${play.card.id}"]`);
      const visible=before[play.seat].cards.find(c=>c.id===play.card.id)?.rect || before[play.seat].cards.at(-1)?.rect;
      const seat=before[play.seat].rect;
      // Other Play-mode hands are display:none: their zero-sized cards are not origins.
      const source=visible || {left:seat.left+seat.width/2-25,top:seat.top+seat.height/2-36,width:50,height:72};
      if(el) fly(el,source,flightTime);
    }
    // Ease the remaining cards into their new fan instead of snapping sideways.
    for(let p=0;p<4;p++) for(const el of $('seat-'+p).querySelectorAll('.hand .card')) {
      const from=before[p].cards.find(c=>c.id && c.id===el.dataset.card)?.rect;
      const to=el.getBoundingClientRect();
      if(!from || !to.width) continue;
      const dx=from.left+from.width/2-to.left-to.width/2;
      const dy=from.top+from.height/2-to.top-to.height/2;
      if(Math.abs(dx)+Math.abs(dy)<1) continue;
      const base=getComputedStyle(el).transform;
      flights.push(el.animate([
        {transform:`translate(${dx}px,${dy}px) ${base==='none'?'':base}`},
        {transform:base},
      ],{duration:flightTime,easing:'cubic-bezier(.22,.61,.36,1)'}).finished.catch(()=>{}));
    }
  }
  // Keep card actions locked until visible cards have arrived.
  document.querySelectorAll('.card.legal').forEach(el=>{el.disabled=true;});
  document.querySelectorAll('#actions button,.bid-picker button,.bid-picker input').forEach(el=>{el.disabled=true;});
  $('step').disabled=true;$('new-open').disabled=true;
  try {
    await Promise.all(flights);
    if (won && motionEnabled()) {
      const pile=$('table-center').querySelector('.trick-display');
      if (pile) {
        const target=$('seat-'+s.last_winner).getBoundingClientRect();
        const origin=pile.getBoundingClientRect();
        const base=getComputedStyle(pile).transform;
        const rest=base==='none'?'':base;
        await pile.animate([
          {transform:`translate(0,0) ${rest}`,opacity:1,offset:0},
          {transform:`translate(0,0) ${rest}`,opacity:1,offset:.5},
          {transform:`translate(${target.left+target.width/2-origin.left-origin.width/2}px,${target.top+target.height/2-origin.top-origin.height/2}px) scale(.15) ${rest}`,opacity:0,offset:1},
        ],{duration:Math.max(700,flightTime*2.5),easing:'ease-in-out'}).finished.catch(()=>{});
        collectedTrick=trickKey(s);reviewTrick=false;
      }
    }
  } finally {layer.remove();animating=false;render();}
}

function actionName(key) {
  const [kind,suit,n] = key.split(':');
  if (kind === 'pass') return 'Pass';
  if (kind === 'call') return `${symbols[suit]} ${suit[0].toUpperCase()+suit.slice(1)}${n==='1'?' · Alone':''}`;
  return `${kind[0].toUpperCase()+kind.slice(1)} ${ranks[n] || n}${symbols[suit] || ''}`;
}

async function api(path, data) {
  if(checkpoint && path!=='/api/new') data={...data,checkpoint};
  const response = await fetch(path, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data)});
  const result = await response.json();
  if (!response.ok) {
    if (result.state) acceptState(result.state);
    throw new Error(result.error || 'Could not reach the table.');
  }
  return result;
}

function acceptState(next) {
  state=next;
  checkpoint=next.checkpoint || null;
  try {sessionStorage.setItem('euchre-session',JSON.stringify({session,checkpoint}));} catch (_) { /* Recovery is optional. */ }
}

function error(message) { $('error').textContent = message; $('error').hidden = !message; }

function schedule() {
  clearTimeout(timer);
  if (!state || busy || animating || bidNotice || paused || document.hidden || state.phase === 'game_over' || state.human_turn || $('new-dialog').open || $('rules-dialog').open) return;
  const delay = Number($('speed').value) * (state.phase === 'hand_over'?2:1);
  timer = setTimeout(() => step(), delay);
}

function render() {
  // Preserve the DOM while cards are in flight (e.g. a visibility or UI change).
  if (!state || animating) return;
  const s = state;
  document.body.classList.toggle('play-mode',s.mode==='play');
  document.body.classList.toggle('watch-mode',s.mode==='watch');
  const previous=presented;
  const before=snapshotTable();
  const changed=previous && (previous.session!==session || previous.state.revision!==s.revision);
  updateBidNotice(previous,s);
  if(changed) reviewTrick=false;
  presented={session,state:s};
  $('mode-label').textContent = s.mode === 'play'?'YOU & NORTH VS WEST & EAST':'FOUR BOTS. AN OPEN TABLE.';
  $('table-title').textContent = s.phase==='game_over'?'A game well played.':s.mode==='play'?'Your seat. Your call.':'Watch the hand unfold.';
  $('hand-label').textContent = `HAND ${s.hand_number} · ${s.strength.toUpperCase()} SEARCH`;
  $('bot-note').textContent=s.strategy==='opponent'?'Opponent inference weights possible hidden hands using opponents’ bids and passes. These are uncertain estimates, never access to actual hidden cards. This experimental strategy is not proven optimal.':s.strategy==='equity'?'Score-aware beta estimates match win chances with a fitted model. It has not shown a reliable gain over Validated search at UI depths.':'Search estimates are approximate, not a guarantee of optimal play. Late-hand search is exact within each sampled deal.';
  $('our-team').textContent = s.mode==='play'?'You & North':'South & North';
  $('score-0').textContent = s.scores[0]; $('score-1').textContent = s.scores[1];
  for (let p=0;p<2;p++) $('tricks-'+p).textContent = `${s.tricks[p]} trick${s.tricks[p]===1?'':'s'} this hand`;
  $('trump-label').textContent = s.trump?`${symbols[s.trump]} ${s.trump[0].toUpperCase()+s.trump.slice(1)}`:'Not yet called';
  $('caller-label').textContent = s.caller===null?'':`${names[s.caller]}${s.alone?' · alone':''}`;
  $('table-status').hidden=false;
  renderTableMarker(s);
  $('table-hand').textContent=`Hand ${s.hand_number}`;
  $('dealer-status').textContent=`Dealer · ${names[s.dealer]}${s.dealer===0 && s.mode==='play'?' (you)':''}`;
  $('turn-status').textContent=['hand_over','game_over'].includes(s.phase)?(s.phase==='game_over'?'Game complete':'Hand complete'):`${s.human_turn?'Your':names[s.turn]+'’s'} turn`;
  $('contract-status').textContent=s.trump?`${symbols[s.trump]} ${names[s.caller]} ${s.alone?'alone':'called'}`:`Trump bidding · round ${s.round}`;
  $('transport').hidden = false;
  $('reveal-label').hidden = s.mode!=='watch';
  $('pause').textContent = paused?'Resume':'Pause';
  $('pause').disabled = busy || s.phase==='game_over';
  $('step').disabled = busy || animating || !!bidNotice || s.human_turn || s.phase==='game_over';
  $('new-open').disabled = busy || animating || !!bidNotice;
  $('thinking').hidden = !busy;
  $('footer-status').textContent = paused?'Table paused · Your moves are still available':'Standard Euchre · Stick the dealer';
  for (let seat=0;seat<4;seat++) {
    const el = $('seat-'+seat);
    const sittingOut=s.inactive===seat && !(s.phase==='discard' && s.turn===seat);
    el.classList.toggle('turn',s.turn===seat && !['hand_over','game_over'].includes(s.phase));
    el.classList.toggle('inactive',sittingOut);
    const name = seat===0 && s.mode==='play'?'You · South':names[seat];
    const role = sittingOut?'SITTING OUT':seat===s.caller?(s.alone?'CALLER · ALONE':'CALLER'):seat===0 && s.mode==='play'?'YOUR HAND':seat===2 && s.mode==='play'?'YOUR PARTNER':seat%2===1?'OPPONENT':'SEARCH BOT';
    const hand = EuchreCards.sortHand(s.hands[seat],s.trump);
    const cards = hand.map((c,index) => {
      if (s.mode==='watch' && !$('reveal').checked) return cardHtml(null);
      const action = s.human_turn && seat===0 && c?s.actions.find(a=>a.card && a.card.id===c.id):null;
      const active = s.human_turn && seat===0 && ['play','discard'].includes(s.phase);
      const suit=c?EuchreCards.effectiveSuit(c,s.trump):null;
      const previous=index && hand[index-1]?EuchreCards.effectiveSuit(hand[index-1],s.trump):null;
      const classes=[active?(action?'legal':'illegal'):'',index && suit!==previous?'suit-start':''].join(' ');
      return cardHtml(c,classes,action);
    }).join('');
    const bid=s.bids.filter(b=>b.seat===seat).at(-1);
    const bubble=s.phase==='bid' && bid?`<span class="bid-bubble">${esc(actionName(bid.action))}</span>`:'';
    el.innerHTML = `<div class="seat-name"><span class="seat-avatar team-${seat%2}" aria-hidden="true">${seat===0 && s.mode==='play'?'Y':names[seat][0]}</span>${name}<span class="seat-tricks" title="Tricks this hand">${s.seat_tricks?.[seat] || 0}</span>${seat===s.dealer?'<span class="dealer-chip" title="Dealer">DEALER</span>':''}</div><div class="hand" data-count="${hand.length}">${cards}</div><span class="seat-role">${role}</span>${bubble}`;
  }
  const selecting=s.human_turn && s.phase==='bid' && !bidNotice;
  $('table-center').classList.toggle('bid-selecting',selecting);
  $('table-center').classList.toggle('bid-noticing',!!bidNotice);
  document.body.classList.toggle('auction-active',selecting || !!bidNotice);
  let center;
  if(bidNotice) center=bidNoticeHtml(s);
  else if(selecting) center=bidPickerHtml(s);
  else if (s.phase==='bid' || s.phase==='discard') {
    center = `<span class="upcard-label">${s.round===1?'THE UPCARD':'TURNED DOWN'}</span>${cardHtml(s.upcard,'upcard')}<p class="bid-caption">${s.phase==='discard'?`${names[s.dealer]} discards`:s.round===1?'Order up or pass.':'Choose a different suit.'}</p>`;
  } else {
    const current = s.trick.length>0;
    const plays = current?s.trick:s.last_trick;
    if (!current && plays.length && collectedTrick===trickKey(s) && !reviewTrick) center=winnerHtml(s);
    else if (plays.length) center = `<div class="trick-display ${current?'':'last-trick'}">${plays.map(p=>cardHtml(p.card,`trick-card position-${p.seat}`)).join('')}</div><span class="trick-caption">${current?'TRICK '+(s.tricks[0]+s.tricks[1]+1):`LAST TRICK · ${names[s.last_winner]} WINS`}</span>`;
    else center = `<div class="welcome-spade">${symbols[s.trump] || '♠'}</div><p>${names[s.turn]} leads the first trick.</p>`;
  }
  $('table-center').innerHTML = center;
  let prompt,detail,phase;
  if (s.phase==='game_over') {
    const winner = s.scores[0]>=10?0:1;
    prompt = s.mode==='play'?(winner===0?'Your partnership wins.':'West & East take the game.'):(winner===0?'South & North win.':'West & East win.');
    detail = `Final score: ${s.scores[0]}–${s.scores[1]}. Start a fresh table to play again.`; phase='GAME COMPLETE';
  } else if (s.phase==='hand_over') {
    const winner = s.last_points[0]?0:1;
    prompt = `${winner===0?'South & North':'West & East'} score ${s.last_points[winner]}.`;
    detail = `Tricks: ${s.tricks[0]}–${s.tricks[1]}. ${names[(s.dealer+1)%4]} deals next.`; phase='HAND COMPLETE';
  } else if (s.human_turn) {
    if (s.phase==='bid') {
      prompt=s.round===1?'Would you order it up?':s.turn===s.dealer?'Dealer’s choice. You must call.':'What will you call?';
      detail=s.round===1?`Trump would be ${s.upcard.suit}. ${names[s.dealer]} picks up ${cardName(s.upcard)} if you order it up.`:`Choose any suit except ${s.upcard.suit}. You may call alone and sit your partner out.`;
      phase=`YOUR CALL · ROUND ${s.round}`;
    } else if (s.phase==='discard') {
      prompt='One card has to go.';detail='Click a card from your hand to discard. Your discard stays private.';phase='YOUR DISCARD';
    } else {
      prompt=s.trick.length?'Your play.':'You lead.';detail='Click a highlighted card. You must follow the led suit if you can; the left bower counts as trump.';phase='YOUR TURN';
    }
  } else {
    prompt=`${names[s.turn]} ${s.phase==='bid'?'is considering trump.':s.phase==='discard'?'chooses a discard.':s.trick.length?'is up next.':'leads.'}`;
    detail=paused?'Paused. Step through the next decision, or resume the table.':s.mode==='watch'?'Watch the cards and compare the bot’s estimated choices.':'Your partner and opponents use the same search bot. Their cards stay private.';
    phase=s.phase==='bid'?`BIDDING · ROUND ${s.round}`:s.phase==='discard'?'DEALER DISCARD':`TRICK ${s.tricks[0]+s.tricks[1]+1} OF 5`;
  }
  $('phase-label').textContent=phase;$('prompt').textContent=prompt;$('prompt-detail').textContent=detail;
  const controls=[];
  if (s.phase==='hand_over') controls.push(`<button class="primary" id="next-hand" ${busy||animating?'disabled':''}>Next hand</button>`);
  if (s.phase==='game_over') controls.push('<button class="primary" id="play-again">New table</button>');
  $('actions').innerHTML=controls.join('');
  const d=s.decision;
  if (d) {
    $('decision-title').textContent=`${names[d.seat]} · ${d.action}`;
    $('decision-text').textContent=d.text;
    $('decision-stats').textContent=d.samples?`${d.samples} sampled deals · ${d.seconds.toFixed(2)}s`:'Forced action';
    const matchValues=d.value_kind==='match_equity';
    $('estimates').innerHTML=d.estimates.slice(0,6).map(e=>`<div class="estimate-row"><span>${esc(actionName(e.key))}</span><span>${matchValues?((e.value+1)*50).toFixed(1)+'%':(e.value>=0?'+':'')+e.value.toFixed(2)}</span></div>`).join('');
    if (d.estimates.length) $('estimates').insertAdjacentHTML('beforeend',`<p class="fineprint">${matchValues?'Estimated match win chance under a fitted future-hand model.':'Estimated team point difference; ±12 represents a game-winning outcome.'}</p>`);
  } else {
    $('decision-title').textContent='A new hand, new possibilities.';
    $('decision-text').textContent=s.mode==='watch'?'The next bot decision will appear here, with its estimated alternatives.':'The next bot decision will appear here. Candidate cards and hidden discards stay private.';
    $('decision-stats').textContent='';$('estimates').innerHTML='';
  }
  $('search-badge').textContent=`${{fast:32,standard:96,deep:256}[s.strength]} samples`;
  $('events').innerHTML=s.events.slice().reverse().map(e=>`<li>${esc(e)}</li>`).join('');
  $('seed-label').textContent=s.seed==null?'Private deal':`Seed ${s.seed}`;
  if((changed || dealPending) && !animating) void animateTable(previous,s,before);
  schedule();
}

async function move(action) {
  if (busy || animating || bidNotice || !state) return;
  clearTimeout(timer);busy=true;error('');render();
  try {acceptState(await api('/api/action',{session,revision:state.revision,action}));}
  catch(e) {error(e.message);paused=true;}
  finally {busy=false;render();}
}

async function step(manual=false) {
  if (busy || animating || bidNotice || !state || state.human_turn || state.phase==='game_over') return;
  clearTimeout(timer);
  if (manual) paused=true;
  busy=true;error('');render();
  try {acceptState(await api('/api/step',{session,revision:state.revision}));}
  catch(e) {error(e.message);paused=true;}
  finally {busy=false;render();}
}

function openNew(mode=null) {
  if (busy || animating || bidNotice) return;
  clearTimeout(timer);
  $('new-error').hidden=true;
  if(state) {
    $('strength').value=state.strength;
    $('strategy').value=state.strategy || 'validated';
    if(!mode) mode=state.mode;
  }
  if (mode) document.querySelector(`input[name="mode"][value="${mode}"]`).checked=true;
  $('new-dialog').showModal();
}

async function newGame(event) {
  event.preventDefault();
  if (busy || pendingNew) return;
  // Fullscreen must be requested within the click's user activation, before fetch.
  if(document.querySelector('input[name="mode"]:checked').value==='play') void enterFullscreen();
  pendingNew=true;
  const submit=$('new-form').querySelector('[type=submit]');submit.disabled=true;
  error('');
  $('new-error').hidden=true;
  try {
    const result=await api('/api/new',{mode:document.querySelector('input[name="mode"]:checked').value,strength:$('strength').value,strategy:$('strategy').value,seed:$('seed').value});
    if(result.state.strategy!==$('strategy').value) throw new Error('Restart the local server to enable the selected strategy, then refresh this page.');
    session=result.session;acceptState(result.state);paused=false;dealPending=true;
    $('new-dialog').close();render();
  } catch(e) {$('new-error').textContent=e.message;$('new-error').hidden=false;}
  finally {pendingNew=false;submit.disabled=false;}
}

$('new-open').addEventListener('click',()=>openNew());
function syncFullscreen() {
  const active=!!(document.fullscreenElement || document.webkitFullscreenElement);
  $('fullscreen-toggle').textContent=active?'Exit fullscreen':'Fullscreen';
  $('fullscreen-toggle').setAttribute('aria-label',active?'Exit fullscreen':'Enter fullscreen');
}
async function enterFullscreen() {
  if(document.fullscreenElement || document.webkitFullscreenElement) return;
  try {
    const request=document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen;
    if(request) await request.call(document.documentElement);
  } catch (_) { /* The viewport-filling table also works without browser fullscreen. */ }
  syncFullscreen();
}
$('fullscreen-toggle').addEventListener('click',async()=>{
  if(document.fullscreenElement || document.webkitFullscreenElement) {
    try {await (document.exitFullscreen || document.webkitExitFullscreen).call(document);} catch (_) {}
  } else await enterFullscreen();
  syncFullscreen();
});
document.addEventListener('fullscreenchange',syncFullscreen);
document.addEventListener('webkitfullscreenchange',syncFullscreen);
function closeInsights() {
  document.body.classList.remove('insights-open');
  $('insights-toggle').setAttribute('aria-expanded','false');
}
$('insights-toggle').addEventListener('click',()=>{
  const opened=document.body.classList.toggle('insights-open');
  $('insights-toggle').setAttribute('aria-expanded',String(opened));
});
$('insights-scrim').addEventListener('click',closeInsights);
document.addEventListener('keydown',event=>{if(event.key==='Escape') closeInsights();});
$('welcome-play').addEventListener('click',()=>openNew('play'));
$('welcome-watch').addEventListener('click',()=>openNew('watch'));
$('new-close').addEventListener('click',()=>$('new-dialog').close());
$('new-form').addEventListener('submit',newGame);
$('new-dialog').addEventListener('close',schedule);
$('rules-open').addEventListener('click',()=>{clearTimeout(timer);$('rules-dialog').showModal();});
$('rules-close').addEventListener('click',()=>$('rules-dialog').close());
$('rules-dialog').addEventListener('close',schedule);
$('pause').addEventListener('click',()=>{
  paused=!paused;
  if(animating) {$('pause').textContent=paused?'Resume':'Pause';clearTimeout(timer);}
  else render();
});
$('step').addEventListener('click',()=>step(true));
$('speed').addEventListener('change',schedule);
$('reveal').addEventListener('change',render);
$('motion').addEventListener('change',()=>{
  try {localStorage.setItem('euchre-motion',$('motion').checked?'on':'off');} catch (_) { /* Optional preference. */ }
  if(!motionEnabled()) document.getAnimations().forEach(a=>a.finish());
});
reducedMotion.addEventListener('change',()=>{$('motion').disabled=reducedMotion.matches;if(reducedMotion.matches) {$('motion').checked=false;document.getAnimations().forEach(a=>a.finish());}});
document.addEventListener('click',event=>{
  const target=event.target.closest('[data-action]');
  if (target) move(target.dataset.action);
  if (event.target.id==='next-hand') {if (state.mode==='play') move('next');else step(true);}
  if (event.target.id==='play-again') openNew();
  if (event.target.id==='review-trick') {reviewTrick=true;render();}
});
document.addEventListener('change',event=>{
  if(event.target.id==='bid-alone') {
    bidAlone=event.target.checked;render();
    $('bid-alone')?.focus({preventScroll:true});
  }
});
document.addEventListener('visibilitychange',()=>{
  if(document.hidden){clearTimeout(timer);}
  else if(bidNotice) expireBidNotice();
  else schedule();
});

(async function restore(){
  let saved;
  try {saved=sessionStorage.getItem('euchre-session');} catch (_) {return;}
  if(!saved)return;
  try {
    let stored;
    try {stored=JSON.parse(saved);} catch (_) {stored={session:saved};}
    if(!stored || typeof stored.session!=='string') return;
    const response=await fetch('/api/state',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({session:stored.session,checkpoint:stored.checkpoint})});
    if(!response.ok){try {sessionStorage.removeItem('euchre-session');} catch (_) {} return;}
    session=stored.session;acceptState(await response.json());paused=true;render();
  }catch(e){error(localTable?'The local server is unavailable. Start it with python3 app.py, then refresh.':'Could not restore the table. Check your connection and refresh.');}
})();
