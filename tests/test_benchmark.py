import pytest

from eval.benchmark import benchmark
from eval.matches import benchmark_matches,paired_sign_pvalue


def test_duplicate_benchmark_is_reproducible_and_counts_pairs():
    first=benchmark(deals=4,samples=2,seed=991)
    second=benchmark(deals=4,samples=2,seed=991)
    for key in ("deals","hands","point_difference_per_hand","paired_95_ci","hand_outcomes","points"):
        assert first[key]==second[key]
    assert first["hands"]==8
    assert sum(first["hand_outcomes"].values())==8
    assert first["point_difference_per_hand"]==(first["points"]["search"]-first["points"]["baseline"])/8
    low,high=first["paired_95_ci"]
    assert low<=first["point_difference_per_hand"]<=high


def test_match_benchmark_counts_completed_games_and_wins():
    result=benchmark_matches(pairs=2,samples=1,seed=88000)
    assert result["matches"]==4
    assert result["candidate_wins"]+result["baseline_wins"]==4
    assert result["candidate_match_win_rate"]==result["candidate_wins"]/4
    assert result["hands"]>=4


def test_exact_paired_sign_test_does_not_overstate_sparse_match_evidence():
    assert paired_sign_pvalue([1]*6+[0]+[.5]*25)==.125
    assert paired_sign_pvalue([.5]*32)==1
    assert paired_sign_pvalue([1]*6)==.03125
    assert paired_sign_pvalue([0]*6)==.03125


@pytest.mark.parametrize("agent",["equity","ohio-follow"])
def test_parallel_match_benchmark_preserves_seeded_outcomes(agent):
    serial=benchmark_matches(pairs=2,samples=1,seed=88100,agent=agent)
    parallel=benchmark_matches(pairs=2,samples=1,seed=88100,agent=agent,workers=2)
    for key in ("matches","hands","candidate_wins","baseline_wins","pair_win_rates","paired_95_ci","paired_sign_test_pvalue"):
        assert parallel[key]==serial[key]


def test_latency_profile_uses_identical_legal_positions_at_each_depth():
    from eval.latency import profile
    report=profile(hands=3,samples=(1,2),seed=81000)
    first,second=report["results"]
    assert first["all"]["decisions"]==second["all"]["decisions"]>0
    assert {p:r["decisions"] for p,r in first["by_phase"].items()}=={p:r["decisions"] for p,r in second["by_phase"].items()}
    assert set(first["by_phase"])=={"bid","discard","play"}
    for result in report["results"]:
        assert result["all"]["wall_seconds_max"]>=result["all"]["wall_seconds_p95"]>=0
        assert sum(group["decisions"] for group in result["by_phase"].values())==result["all"]["decisions"]


def test_unknown_experimental_name_cannot_silently_benchmark_default_bot():
    import pytest
    with pytest.raises(ValueError,match='Unknown'):
        benchmark(deals=2,samples=1,agent='ohio-misspelled')
    with pytest.raises(ValueError,match='Unknown'):
        benchmark_matches(pairs=2,samples=1,agent='ohio-misspelled')


def test_ohio_benchmark_and_latency_dispatch_real_legal_candidates():
    from eval.latency import profile
    result=benchmark(deals=2,samples=1,agent='ohio-follow')
    assert result['agent']=='ohio-follow' and result['hands']==4
    report=profile(hands=2,samples=(1,),strategy='ohio-follow')
    assert report['strategy']=='ohio-follow' and report['results'][0]['all']['decisions']>0
