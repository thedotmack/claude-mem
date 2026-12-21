"""Paired comparisons by independent group, with deterministic percentile intervals."""

import random
from collections import defaultdict
from statistics import NormalDist


def wilson(hits, size):
    if not size:
        return None
    z = NormalDist().inv_cdf(0.975)
    p = hits / size
    a = p + z * z / (2 * size)
    b = z * (p * (1 - p) / size + z * z / (4 * size * size)) ** 0.5
    scale = 1 + z * z / size
    return [max(0.0, (a - b) / scale), min(1.0, (a + b) / scale)]


def interval(values):
    if not values:
        return None
    values = sorted(values)
    return [values[round((len(values) - 1) * q)] for q in (0.025, 0.975)]


def compare(rows, seed=181031, samples=5000):
    """Rows are (group, control hit, treatment hit, control cost, treatment cost).
    Resample whole groups, weighting tasks equally. Costs include misses.
    A ratio needs at least one success in each arm.
    """
    groups = defaultdict(lambda: [0] * 5)
    wins = losses = 0
    for group, base, hit, base_cost, cost in rows:
        wins += hit and not base
        losses += base and not hit
        acc = groups[group]
        for i, n in enumerate([1, int(base), int(hit), base_cost, cost]):
            acc[i] += n
    clusters = list(groups.values())
    if not clusters:
        return None

    def calculate(population):
        n, b, h, bc, c = (sum(column) for column in zip(*population))
        return (
            h / n,
            (h - b) / n,
            c / h if h else None,
            (c / h) / (bc / b) - 1 if h and b and bc else None,
        )

    point = calculate(clusters)
    distributions = [[] for _ in point]
    if len(groups) >= 2:
        rng = random.Random(seed)
        for _ in range(samples):
            for dist, v in zip(
                distributions, calculate(rng.choices(clusters, k=len(clusters)))
            ):
                if v is not None:
                    dist.append(v)
    scores = {
        key: {
            "value": v,
            "interval": interval(values) if len(values) >= samples * 0.95 else None,
        }
        for key, v, values in zip(
            ("rate", "delta", "cost_per_hit", "relative_cost_per_hit"),
            point,
            distributions,
        )
    }
    return dict(
        n=sum(row[0] for row in clusters),
        correct=sum(row[2] for row in clusters),
        groups=len(groups),
        gains=wins,
        losses=losses,
        **scores,
    )
