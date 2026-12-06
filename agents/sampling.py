"""Uniform constrained card allocation by exact integer completion counts.

Cards are distinct; destination order inside a hand is irrelevant. Every feasible
assignment has probability 1 / count, under a uniform deal prior. Public bids and
voluntary card choices do not enter this prior.
"""

from functools import lru_cache


@lru_cache(maxsize=64)
def allocation_plan(masks, capacities):
    """Cache a small counting tree for a repeated observation's constraints."""
    if sum(capacities)!=len(masks) or any(n<0 for n in capacities):
        raise ValueError("Card count and capacities disagree")
    @lru_cache(maxsize=None)
    def count(remaining):
        index=len(masks)-sum(remaining)
        if index==len(masks):return 1
        total=0
        for destination,capacity in enumerate(remaining):
            if capacity and masks[index]&(1<<destination):
                after=list(remaining);after[destination]-=1
                total+=count(tuple(after))
        return total
    if not count(capacities):raise ValueError("No consistent hidden-card assignment")
    return count


def uniform_destinations(masks, capacities, rng):
    """Draw a completion with exact weights; no rejection or heuristic bias."""
    masks,capacities=tuple(masks),tuple(capacities)
    count=allocation_plan(masks,capacities)
    remaining=list(capacities)
    selected=[]
    for mask in masks:
        draw=rng.randrange(count(tuple(remaining)))
        for destination,capacity in enumerate(remaining):
            if not capacity or not mask&(1<<destination):continue
            remaining[destination]-=1
            completions=count(tuple(remaining))
            if draw<completions:
                selected.append(destination)
                break
            draw-=completions
            remaining[destination]+=1
        else:raise AssertionError("Completion counts did not partition the draw")
    return selected
