"""Match-winning objective using a small, explicit model of future hand outcomes.

The score table is exact for the fitted IID/dealer-relative outcome model; that
model is an approximation to real, score-dependent play. This is not a solved
Euchre strategy or an optimality certificate.
"""

from dataclasses import replace
from functools import lru_cache
import json
from pathlib import Path

from agents.search import SearchBot,rollout,action_context


class MatchEquity:
    def __init__(self, outcomes):
        self.outcomes=tuple(outcomes)
        if not self.outcomes or abs(sum(p for _,_,p in self.outcomes)-1)>1e-9:
            raise ValueError("Outcome probabilities must sum to one")
        if any(p<=0 or (a,b) not in ((1,0),(2,0),(4,0),(0,1),(0,2),(0,4)) for a,b,p in self.outcomes):
            raise ValueError("Invalid Euchre hand outcome")

    @lru_cache(maxsize=None)
    def probability(self, score0, score1, dealer_team):
        if score0>=10:return 1.0
        if score1>=10:return 0.0
        value=0.0
        for dealer_points,other_points,p in self.outcomes:
            a,b=(dealer_points,other_points) if dealer_team==0 else (other_points,dealer_points)
            value+=p*self.probability(score0+a,score1+b,1-dealer_team)
        return value


@lru_cache(maxsize=1)
def fitted_equity():
    model=json.loads(Path(__file__).with_name("equity_model.json").read_text())
    return MatchEquity((row["dealer_points"],row["other_points"],row["probability"]) for row in model["outcomes"])


class EquitySearchBot(SearchBot):
    def __init__(self,samples=80,seed=None,exact_tricks=2):
        super().__init__(samples,seed,exact_tricks)
        self.equity=fitted_equity()

    def evaluate_world(self, world, team):
        next_dealer_team=(world.dealer+1)%2
        def match_value(points,scores,side):
            chance=self.equity.probability(scores[0]+points[0],scores[1]+points[1],next_dealer_team)
            return 2*(chance if side==0 else 1-chance)-1
        return rollout(world,team,self.exact_tricks,value_fn=match_value,value_bounds=(-1,1))

    def decide(self,obs):
        decision=super().decide(obs)
        if not decision.samples:return decision
        value=dict(decision.estimates)[decision.action.key]
        text=(f"{action_context(obs,decision.action)} Estimated chance to win the match: {(value+1)/2:.1%}. "
              f"Compared {len(obs.legal)} actions on {decision.samples} shared deals consistent with known cards and revealed voids. "
              f"Future scores use a fitted hand-outcome model and the rotating dealer; exact sampled-world search covers the last {self.exact_tricks} trick{'s' if self.exact_tricks!=1 else ''}. "
              "The estimate is approximate and is not a guarantee of winning or optimal play.")
        return replace(decision,explanation=text,value_kind="match_equity")


class EquityDeeperSearchBot(EquitySearchBot):
    """Experimental three-trick horizon, evaluated against the two-trick bot."""
    def __init__(self,samples=80,seed=None):
        super().__init__(samples,seed,exact_tricks=3)


class UniformEquitySearchBot(EquitySearchBot):
    """Research variant with an exact uniform allocation prior, including fallback."""
    def sample_hidden_world(self,obs):
        from agents.search import sample_world
        return sample_world(obs,self.rng,uniform=True)


class EquityPolicyRolloutBot(EquitySearchBot):
    """Research control: public-information policy until the forced last trick."""
    def __init__(self,samples=80,seed=None):
        super().__init__(samples,seed,exact_tricks=1)
