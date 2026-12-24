// Many euchre hands at once, for a network that teaches itself (train.py). Rules as in src/engine (checked against
// it move by move: check.ts and check.py). Stick the dealer; a hand is played for its points.
//
// Cards: suit * 6 + rank; suits S H C D (the other of a colour is s ^ 2), ranks 9 10 J Q K A.
// Actions a network chooses from, 33: 0-23 a card, 24 pass, 25 order up, 26 order up alone, 27-29 name the suit of
// the upcard's colour or one of the other two, 30-32 the same alone. Cards are numbered from trump (from the
// upcard's suit while bidding), so that what is learned in one suit holds in all.
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

enum { BID1, BID2, DISCARD, PLAY, DONE };
enum { F_PHASE = 0, F_DEALER = 4, F_UP = 8, F_PICKED = 32, F_HAND = 33, F_ALT = 57, F_BIDS = 129, F_TRUMPREL = 153, F_MAKER = 156, F_ALONE = 160, F_OUT = 161, F_DISC = 165, F_PLAYED = 189, F_TRICK = 285, F_LED = 381, F_LEADER = 385, F_WHEN = 389, F_LEADERS = 509, F_WINNERS = 525, F_VOIDS = 541, F_US = 553, F_THEM = 559, F_NO = 565, F_UNSEEN = 570, F_SIZE = 594 };
#define BYTES ((F_SIZE + 7) / 8)
#define MOST 32

typedef struct {
  uint32_t hand[4], played[4];
  int8_t up, dealer, phase, turn, trump, maker, alone, out, picked, disc, led, leader, ntrick, done, res[2], won[2];
  int8_t trick[4], when[24], leaders[5], winners[5], bids[2][4];
  uint8_t voids[4];
  int n;
  uint8_t obs[MOST][BYTES];
  int8_t act[MOST], who[MOST];
} Game;

static uint8_t CANON[4][24], CARD[4][24], EFF[4][24], POWER[4][4][24];
static const int8_t DOWN[6] = {5, 4, 3, 2, 1, 0};
static void frame(int t, int f[4]) {
  f[0] = t, f[1] = t ^ 2;
  int k = 2;
  for (int s = 0; s < 4; s++) if (s != t && s != (t ^ 2)) f[k++] = s;
}
static int ready = 0;
static void tables(void) {
  if (ready) return;
  ready = 1;
  for (int t = 0; t < 4; t++) {
    int f[4], k = 0;
    frame(t, f);
    CARD[t][k++] = t * 6 + 2, CARD[t][k++] = (t ^ 2) * 6 + 2;
    for (int b = 0; b < 4; b++) for (int i = 0; i < 6; i++) if (b > 1 || DOWN[i] != 2) CARD[t][k++] = f[b] * 6 + DOWN[i];
    for (int i = 0; i < 24; i++) CANON[t][CARD[t][i]] = i;
    for (int c = 0; c < 24; c++) {
      EFF[t][c] = c == (t ^ 2) * 6 + 2 ? t : c / 6;
      for (int led = 0; led < 4; led++) POWER[t][led][c] = c == t * 6 + 2 ? 40 : c == (t ^ 2) * 6 + 2 ? 39 : c / 6 == t ? 20 + c % 6 : c / 6 == led ? 1 + c % 6 : 0;
    }
  }
}

static uint64_t rng_state = 88172645463325252ull;
static inline uint32_t rnd(void) {
  rng_state ^= rng_state << 13, rng_state ^= rng_state >> 7, rng_state ^= rng_state << 17;
  return (uint32_t)(rng_state >> 32);
}

static void start(Game *g, const int8_t deck[24], int dealer) {
  memset(g, 0, offsetof(Game, obs));
  for (int i = 0; i < 20; i++) g->hand[i / 5] |= 1u << deck[i];
  g->up = deck[20], g->dealer = dealer, g->turn = (dealer + 1) & 3;
  g->trump = g->maker = g->out = g->disc = g->led = g->leader = -1;
  memset(g->trick, -1, 4), memset(g->when, -1, 24), memset(g->leaders, -1, 5), memset(g->winners, -1, 5);
}
static void deal(Game *g) {
  int8_t deck[24];
  for (int i = 0; i < 24; i++) deck[i] = i;
  for (int i = 23; i > 0; i--) { int j = (int)(((uint64_t)rnd() * (i + 1)) >> 32); int8_t x = deck[i]; deck[i] = deck[j], deck[j] = x; }
  start(g, deck, rnd() & 3);
}
static inline int next(const Game *g, int s) { s = (s + 1) & 3; return s == g->out ? (s + 1) & 3 : s; }
static inline int ref(const Game *g) { return g->trump >= 0 ? g->trump : g->up / 6; }

// What may be done, as a mask over the 33.
static uint64_t legal(const Game *g) {
  uint32_t h = g->hand[g->turn];
  if (g->phase == BID1) return 7ull << 24;
  if (g->phase == BID2) return (g->turn == g->dealer ? 0 : 1ull << 24) | 63ull << 27;
  const uint8_t *eff = EFF[g->trump], *can = CANON[g->trump];
  uint64_t all = 0, follow = 0;
  for (uint32_t m = h; m; m &= m - 1) { int c = __builtin_ctz(m); all |= 1ull << can[c]; if (g->phase == PLAY && g->ntrick && eff[c] == g->led) follow |= 1ull << can[c]; }
  return follow ? follow : all;
}
static void begin(Game *g) { g->phase = PLAY, g->leader = g->turn = next(g, g->dealer), g->leaders[0] = g->leader; }
static void call(Game *g, int trump, int alone) {
  g->trump = trump, g->maker = g->turn, g->alone = alone;
  if (alone) g->out = (g->turn + 2) & 3;
}
static void step(Game *g, int a) {
  int s = g->turn;
  if (g->phase == BID1) {
    g->bids[0][s] = a - 23;
    if (a == 24) { if (s == g->dealer) g->phase = BID2; g->turn = (s + 1) & 3; return; }
    call(g, g->up / 6, a == 26);
    if (g->out == g->dealer) return begin(g);
    g->picked = 1, g->hand[g->dealer] |= 1u << g->up, g->phase = DISCARD, g->turn = g->dealer;
    return;
  }
  if (g->phase == BID2) {
    if (a == 24) { g->bids[1][s] = 1, g->turn = (s + 1) & 3; return; }
    int f[4]; frame(g->up / 6, f);
    int alone = a >= 30;
    g->bids[1][s] = alone ? 3 : 2;
    call(g, f[(a - 27) % 3 + 1], alone);
    return begin(g);
  }
  int c = CARD[g->trump][a];
  g->hand[s] &= ~(1u << c);
  if (g->phase == DISCARD) { g->disc = c; return begin(g); }
  int e = EFF[g->trump][c];
  if (!g->ntrick) g->led = e; else if (e != g->led) g->voids[s] |= 1 << g->led;
  g->trick[s] = c, g->played[s] |= 1u << c, g->when[c] = g->done, g->ntrick++;
  if (g->ntrick < (g->out >= 0 ? 3 : 4)) { g->turn = next(g, s); return; }
  int best = -1, w = 0;
  for (int i = 0; i < 4; i++) if (g->trick[i] >= 0 && POWER[g->trump][g->led][g->trick[i]] > best) best = POWER[g->trump][g->led][g->trick[i]], w = i;
  g->winners[g->done] = w, g->won[w & 1]++, g->done++;
  memset(g->trick, -1, 4), g->ntrick = 0, g->led = -1;
  if (g->done < 5) { g->leader = g->turn = w, g->leaders[g->done] = w; return; }
  int m = g->maker & 1, n = g->won[m];
  g->phase = DONE, g->res[0] = g->res[1] = 0;
  if (n >= 3) g->res[m] = n == 5 ? (g->alone ? 4 : 2) : 1; else g->res[m ^ 1] = 2;
}

#define SET(i) (o[(i) >> 3] |= 1 << ((i) & 7))
// What the player to act can see, one bit each. Seats count from them: 0 themselves, 1 their left, 2 partner, 3 right.
static void see(const Game *g, uint8_t *o) {
  memset(o, 0, BYTES);
  int me = g->turn, r = ref(g), f[4];
  const uint8_t *can = CANON[r];
  frame(r, f);
  SET(F_PHASE + g->phase), SET(F_DEALER + ((g->dealer - me) & 3)), SET(F_UP + can[g->up]);
  if (g->picked) SET(F_PICKED);
  for (uint32_t m = g->hand[me]; m; m &= m - 1) {
    int c = __builtin_ctz(m);
    SET(F_HAND + can[c]);
    if (g->phase <= BID2) for (int k = 1; k < 4; k++) SET(F_ALT + 24 * (k - 1) + CANON[f[k]][c]);
  }
  for (int k = 0; k < 2; k++) for (int s = 0; s < 4; s++) if (g->bids[k][s]) SET(F_BIDS + 12 * k + 3 * ((s - me) & 3) + g->bids[k][s] - 1);
  uint32_t seen = g->hand[me];
  if (!g->picked || me == g->dealer || g->phase < PLAY) seen |= 1u << g->up;
  if (g->trump >= 0) {
    int u[4]; frame(g->up / 6, u);
    SET(F_TRUMPREL + (g->trump == u[0] ? 0 : g->trump == u[1] ? 1 : 2)), SET(F_MAKER + ((g->maker - me) & 3));
    if (g->alone) SET(F_ALONE), SET(F_OUT + ((g->out - me) & 3));
    if (me == g->dealer && g->disc >= 0) SET(F_DISC + can[g->disc]), seen |= 1u << g->disc;
  }
  if (g->phase == PLAY) {
    for (int s = 0; s < 4; s++) {
      int rel = (s - me) & 3;
      seen |= g->played[s];
      for (uint32_t m = g->played[s]; m; m &= m - 1) { int c = __builtin_ctz(m); SET(F_PLAYED + 24 * rel + can[c]), SET(F_WHEN + 24 * g->when[c] + can[c]); }
      if (g->trick[s] >= 0) SET(F_TRICK + 24 * rel + can[g->trick[s]]);
      if (s != me) for (int k = 0; k < 4; k++) if (g->voids[s] >> f[k] & 1) SET(F_VOIDS + 4 * (rel - 1) + k);
    }
    if (g->ntrick) for (int k = 0; k < 4; k++) if (f[k] == g->led) SET(F_LED + k);
    SET(F_LEADER + ((g->leader - me) & 3));
    for (int t = 0; t < g->done; t++) SET(F_LEADERS + 4 * t + ((g->leaders[t] - me) & 3)), SET(F_WINNERS + 4 * t + ((g->winners[t] - me) & 3));
    SET(F_US + g->won[me & 1]), SET(F_THEM + g->won[me & 1 ^ 1]), SET(F_NO + g->done);
  }
  for (int c = 0; c < 24; c++) if (!(seen >> c & 1)) SET(F_UNSEEN + can[c]);
}

// Moves there is no choice about are made here and never shown to the network.
static void settle(Game *g) {
  while (g->phase != DONE) {
    uint64_t l = legal(g);
    if (l & (l - 1)) return;
    step(g, __builtin_ctzll(l));
  }
}

// ---- For train.py -------------------------------------------------------------------------------------------------
int size_bits(void) { return F_SIZE; }
int size_bytes(void) { return BYTES; }
void seed(uint64_t s) { tables(); rng_state = s * 0x9E3779B97F4A7C15ull | 1; for (int i = 0; i < 20; i++) rnd(); }
Game *make(int n) { tables(); Game *g = malloc(sizeof(Game) * n); for (int i = 0; i < n; i++) { deal(&g[i]); g[i].n = 0; settle(&g[i]); } return g; }
void drop(Game *g) { free(g); }
void look(const Game *g, int n, uint8_t *obs, uint8_t *mask) {
  for (int i = 0; i < n; i++) {
    see(&g[i], obs + (size_t)i * BYTES);
    uint64_t l = legal(&g[i]);
    for (int a = 0; a < 33; a++) mask[i * 33 + a] = l >> a & 1;
  }
}
// Makes everyone's move. Hands that end hand over what was decided in them with what came of it (points for that
// player's side less points against), and a new hand is dealt in their place. Returns how many decisions came out.
int go(Game *g, int n, const int64_t *acts, uint8_t *obs, int64_t *out_act, float *out_val, int most, int64_t *hands, int64_t *stats) {
  int out = 0;
  for (int i = 0; i < n; i++) {
    Game *x = &g[i];
    see(x, x->obs[x->n]), x->act[x->n] = acts[i], x->who[x->n] = x->turn, x->n++;
    step(x, (int)acts[i]);
    settle(x);
    if (x->phase != DONE) continue;
    int v = x->res[0] - x->res[1];
    for (int k = 0; k < x->n && out < most; k++, out++) memcpy(obs + (size_t)out * BYTES, x->obs[k], BYTES), out_act[out] = x->act[k], out_val[out] = x->who[k] & 1 ? -v : v;
    ++*hands, stats[0] += x->alone, stats[1] += x->res[x->maker & 1] == 0, stats[2] += x->alone && x->won[x->maker & 1] == 5;
    deal(x), x->n = 0, settle(x);
  }
  return out;
}
// The same deals for two networks: table i and table i + n/2 have the same cards. `side`: which team of table i is A's.
void pairs(Game *g, int n) { for (int i = 0; i < n / 2; i++) { deal(&g[i]); g[i].n = 0; g[i + n / 2] = g[i]; settle(&g[i]), settle(&g[i + n / 2]); } }
void turns(const Game *g, int n, int8_t *who) { for (int i = 0; i < n; i++) who[i] = g[i].phase == DONE ? -1 : g[i].turn; }
void move(Game *g, int n, const int64_t *acts) { for (int i = 0; i < n; i++) if (g[i].phase != DONE) step(&g[i], (int)acts[i]), settle(&g[i]); }
void points(const Game *g, int n, int8_t *v) { for (int i = 0; i < n; i++) v[i] = g[i].res[0] - g[i].res[1]; }
// One hand by hand, for the checks.
void set(Game *g, const int8_t *deck, int dealer) { tables(); start(g, deck, dealer); g->n = 0; }
void play1(Game *g, int a) { step(g, a); }
uint64_t legal1(const Game *g) { return legal(g); }
void see1(const Game *g, uint8_t *o) { see(g, o); }
int state1(const Game *g, int what) { return what == 0 ? g->phase : what == 1 ? g->turn : what == 2 ? g->res[0] : g->res[1]; }
