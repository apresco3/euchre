"""Plays the hands of own.ts `sample` again by euchre.c: the same choices, the same sight, the same points."""
import ctypes, json, sys
import numpy as np
lib = ctypes.CDLL(sys.argv[1]); lib.legal1.restype = ctypes.c_uint64
g = ctypes.create_string_buffer(1 << 14); size = lib.size_bits(); obs = np.zeros(lib.size_bytes(), np.uint8)
hands = moves = lone = r2 = 0
for line in open(sys.argv[2]):
    cards, dealer, played, points = json.loads(line)
    lib.set(g, np.array(cards, np.int8).ctypes.data_as(ctypes.c_void_p), dealer)
    for turn, legal, act, sight in played:
        at = f"hand {hands}, move {moves}"
        assert lib.state1(g, 1) == turn, at + ": whose turn"
        mask = lib.legal1(g); assert [a for a in range(33) if mask >> a & 1] == legal, at + f": legal {legal}"
        lib.see1(g, obs.ctypes.data_as(ctypes.c_void_p)); mine = np.flatnonzero(np.unpackbits(obs, bitorder="little")[:size]).tolist()
        assert mine == sight, at + f": sees {sorted(set(mine) ^ set(sight))}"
        lib.play1(g, act); moves += 1; lone += act == 26 or act >= 30; r2 += act >= 27
    assert lib.state1(g, 0) == 4 and lib.state1(g, 2) - lib.state1(g, 3) == points, f"hand {hands}: points"
    hands += 1
print(f"{hands} hands, {moves} moves the same ({lone} alone, {r2} named in round 2)")
