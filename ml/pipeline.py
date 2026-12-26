"""PawRunway wait-time model: features, grouped validation, export to JSON.

Prints aggregate numbers only, never rows, names, descriptions or IDs.

  python ml/pipeline.py --data data/petfinder-adoption-prediction
  python ml/pipeline.py --synthetic      # invented rows, only to test the plumbing
"""
import argparse
import json
import os
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.dummy import DummyClassifier
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import cohen_kappa_score, roc_auc_score
from sklearn.model_selection import StratifiedGroupKFold
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import OneHotEncoder, StandardScaler
from sklearn.compose import ColumnTransformer

SEED = 7
RAW = ["Type", "Age", "Gender", "MaturitySize", "FurLength", "Vaccinated", "Dewormed",
       "Sterilized", "Health", "Quantity", "Fee", "VideoAmt", "PhotoAmt"]
FEATURES = RAW + ["BreedGroup", "ColorCount", "DescLength"]
CODED = ["Type", "Gender", "MaturitySize", "FurLength", "Vaccinated", "Dewormed",
         "Sterilized", "Health", "BreedGroup"]
# AdoptionSpeed: 0 same day, 1 = 1-7 d, 2 = 8-30 d, 3 = 31-90 d, 4 = not adopted by day 100.
# Class 4 has no known end, so everything is measured inside a fixed 100-day window.
HORIZON = 100
CLASS_DAYS = np.array([0.0, 4.0, 19.0, 60.5, 100.0])  # midpoints; class 4 is capped at the window


def breed_groups(breeds):
    """BreedID -> 1 mixed, 2 domestic cat type, 0 named breed (from the label file's names)."""
    out = {}
    for bid, name in zip(breeds["BreedID"], breeds["BreedName"].astype(str).str.lower()):
        out[int(bid)] = 1 if "mixed breed" in name else 2 if name.startswith("domestic") else 0
    return out


def make_features(df, groups):
    x = df[RAW].astype(float).copy()
    primary = df["Breed1"].map(groups).fillna(0)
    second = df["Breed2"].fillna(0)
    crossed = (second != 0) & (second != df["Breed1"]) & (primary == 0)
    x["BreedGroup"] = primary.where(~crossed, 1).astype(float)
    x["ColorCount"] = (df[["Color1", "Color2", "Color3"]] > 0).sum(axis=1).astype(float)
    x["DescLength"] = df["Description"].fillna("").astype(str).str.len().astype(float)
    return x[FEATURES]


def survival(proba):
    """P(still waiting) just after day 0 and after days 7, 30 and 90."""
    return np.clip(1 - np.cumsum(proba, axis=1)[:, :4], 0, 1)


def expected_days(proba):
    """Expected days in care inside the 100-day window (area under the waiting curve)."""
    s0, s7, s30, s90 = survival(proba).T
    return 7 * (s0 + s7) / 2 + 23 * (s7 + s30) / 2 + 60 * (s30 + s90) / 2 + 10 * s90


KNOTS = np.array([0.0, 7.0, 30.0, 90.0, 100.0])
STAGE_ENDS = np.array([7.0, 30.0, 100.0])


def stage_goal(proba, day):
    """Days of care to have funded by `day`: days already spent plus the expected rest of the
    current stage, given that the pet is still waiting today. It rises if the pet waits longer."""
    s = survival(proba)
    s = np.column_stack([s, s[:, 3]])  # nobody in the data was adopted between days 90 and 100
    day = np.asarray(day, float)
    end = STAGE_ENDS[np.searchsorted(STAGE_ENDS[:2], day, side="right")]

    def curve(t):
        i = np.clip(np.searchsorted(KNOTS, t, side="right") - 1, 0, 3)
        r = np.arange(len(s))
        w = (t - KNOTS[i]) / (KNOTS[i + 1] - KNOTS[i])
        return s[r, i] * (1 - w) + s[r, i + 1] * w

    area = np.zeros(len(s))
    for a, b in zip(KNOTS[:-1], KNOTS[1:]):
        lo, hi = np.clip(day, a, b), np.clip(end, a, b)
        area += (hi - lo) * curve((lo + hi) / 2)
    now = np.where(day == 0, 1.0, curve(day))  # on day 0 nobody has been adopted yet
    return day + np.minimum(area / np.maximum(now, 1e-9), end - day)


def backtest(y, policies):
    """Replay each held-out pet's wait. Exact days are unknown, so each wait is drawn evenly from
    its class range (class 4 fills the window). Assumes donors meet every ask."""
    r = np.random.default_rng(SEED)
    low, high = np.array([0, 1, 8, 31, 100]), np.array([0, 7, 30, 90, 100])
    wait = r.integers(low[y], high[y] + 1).astype(float)
    out = {}
    for name, proba in policies.items():
        errors, asks = [], []
        for start, end in ((0.0, 7.0), (7.0, 30.0), (30.0, 100.0)):
            here = wait >= start if start == 0 else wait > start
            need = np.minimum(wait[here], end) - start
            ask = (np.full(here.sum(), end - start) if proba is None
                   else stage_goal(proba[here], np.full(here.sum(), start)) - start)
            errors.append(ask - need)
            asks.append(ask)
        # Total requested by the last day in care. A wait ending on day 7 or 30 ends that stage.
        ends = STAGE_ENDS[np.searchsorted(STAGE_ENDS, wait)]
        last = np.where(np.isin(wait, (7, 30, 100)), wait, np.nan)
        moving = ends if proba is None else stage_goal(proba, np.minimum(wait, 99.999))
        final = np.where(np.isnan(last), moving, last)
        e = np.concatenate(errors)
        out[name] = {"opening_ask_mae_days": float(np.abs(e).mean()),
                     "opening_ask_bias_days": float(e.mean()),
                     "unspent_days_per_pet": float((final - wait).mean()),
                     "unspent_share": float((final - wait).sum() / final.sum())}
    return out


def make_gbdt():
    return HistGradientBoostingClassifier(
        learning_rate=0.05, max_iter=120, max_leaf_nodes=15, min_samples_leaf=40,
        l2_regularization=5.0, early_stopping=False, random_state=SEED)


def make_linear():
    numeric = [f for f in FEATURES if f not in CODED]
    prep = ColumnTransformer([
        ("codes", OneHotEncoder(handle_unknown="ignore"), CODED),
        ("numbers", StandardScaler(), numeric)])
    return make_pipeline(prep, LogisticRegression(max_iter=2000, C=0.3))


def rps(y, proba):
    """Ranked probability score: like Brier, but respects class order. Lower is better."""
    truth = np.cumsum(np.eye(5)[y], axis=1)
    return float(np.mean(np.sum((np.cumsum(proba, axis=1) - truth) ** 2, axis=1) / 4))


def metrics(y, proba):
    s = survival(proba)
    median_class = (np.cumsum(proba, axis=1) >= 0.5).argmax(axis=1)
    out = {
        "rps": rps(y, proba),
        "qwk": float(cohen_kappa_score(y, median_class, weights="quadratic", labels=range(5))),
        "budget_mae_days": float(np.mean(np.abs(expected_days(proba) - CLASS_DAYS[y]))),
    }
    for name, col, cls in (("wait30", 2, 2), ("wait90", 3, 3)):
        t = (y > cls).astype(int)
        out[f"auc_{name}"] = float(roc_auc_score(t, s[:, col])) if 0 < t.mean() < 1 else None
        out[f"brier_{name}"] = float(np.mean((s[:, col] - t) ** 2))
    return out


def cross_validate(x, y, rescuer):
    """All of a rescuer's pets stay in one fold, so no model is tested on a rescuer it saw."""
    models = {"baseline_rates": lambda: DummyClassifier(strategy="prior"),
              "linear": make_linear, "gbdt": make_gbdt}
    folds = list(StratifiedGroupKFold(5, shuffle=True, random_state=SEED).split(x, y, rescuer))
    report, oof = {}, {}
    for name, factory in models.items():
        proba, rows = np.zeros((len(y), 5)), []
        for train, test in folds:
            assert not set(rescuer[train]) & set(rescuer[test])
            m = factory().fit(x.iloc[train], y[train])
            proba[np.ix_(test, m.classes_)] = m.predict_proba(x.iloc[test])
            rows.append(metrics(y[test], proba[test]))
        report[name] = {k: {"mean": float(np.mean([r[k] for r in rows if r[k] is not None])),
                            "sd": float(np.std([r[k] for r in rows if r[k] is not None]))}
                        for k in rows[0]}
        oof[name] = proba
    return report, oof


def calibration(y, proba, bins=10):
    p, t = survival(proba)[:, 2], (y > 2).astype(float)
    parts = np.array_split(np.argsort(p), bins)
    return [{"n": len(i), "predicted": float(p[i].mean()), "observed": float(t[i].mean())}
            for i in parts if len(i)]


def slices(x, y, proba):
    age = x["Age"].to_numpy()
    groups = {"dogs": x["Type"].to_numpy() == 1, "cats": x["Type"].to_numpy() == 2,
              "under 6 months": age < 6, "6-24 months": (age >= 6) & (age <= 24),
              "over 24 months": age > 24}
    out = {}
    for name, m in groups.items():
        if m.sum() >= 50:
            r = metrics(y[m], proba[m])
            out[name] = {"n": int(m.sum()), "rps": r["rps"],
                         "budget_mae_days": r["budget_mae_days"],
                         "budget_bias_days": float((expected_days(proba[m]) - CLASS_DAYS[y[m]]).mean())}
    return out


def export_gbdt(model, trained_on, n_rows):
    trees = []
    for stage in model._predictors:
        row = []
        for p in stage:
            n = p.nodes
            leaf = n["is_leaf"].astype(bool)
            row.append({"f": np.where(leaf, -1, n["feature_idx"].astype(int)).tolist(),
                        "t": [0 if l else float(v) for l, v in zip(leaf, n["num_threshold"])],
                        "l": n["left"].tolist(), "r": n["right"].tolist(),
                        "v": [round(float(v), 7) for v in n["value"]]})
        trees.append(row)
    return {"trained_on": trained_on, "n_rows": int(n_rows), "features": FEATURES,
            "baseline": np.ravel(model._baseline_prediction).astype(float).tolist(),
            "trees": trees}


def synthetic(n=3000):
    """Invented rows in the documented format. The relationships are made up."""
    r = np.random.default_rng(SEED)
    kind = r.integers(1, 3, n)
    df = pd.DataFrame({
        "Type": kind, "Age": np.minimum(r.gamma(1.0, 11, n).astype(int), 200),
        "Breed1": np.where(r.random(n) < .6, np.where(kind == 1, 307, 266), 10), "Breed2": 0,
        "Gender": r.integers(1, 4, n), "Color1": 1, "Color2": r.integers(0, 3, n), "Color3": 0,
        "MaturitySize": r.integers(1, 5, n), "FurLength": r.integers(1, 4, n),
        "Vaccinated": r.integers(1, 4, n), "Dewormed": r.integers(1, 4, n),
        "Sterilized": r.integers(1, 4, n), "Health": r.choice([1, 2, 3], n, p=[.95, .04, .01]),
        "Quantity": r.choice([1, 2, 5], n, p=[.8, .12, .08]),
        "Fee": r.choice([0, 50, 200], n, p=[.8, .12, .08]),
        "VideoAmt": 0, "PhotoAmt": r.integers(0, 12, n),
        "Description": ["x" * k for k in r.integers(0, 900, n)],
        "RescuerID": [f"r{k}" for k in r.integers(0, 500, n)]})
    score = .025 * df["Age"] - .06 * df["PhotoAmt"] + .4 * (df["Breed1"] != 10) + r.logistic(0, 1, n)
    df["AdoptionSpeed"] = np.digitize(score, np.quantile(score, [.03, .23, .5, .72]))
    breeds = pd.DataFrame({"BreedID": [307, 266, 10],
                           "BreedName": ["Mixed Breed", "Domestic Short Hair", "Example"]})
    return df, breeds


def load(root):
    """Finds the Adoption Prediction files. Skips the image and metadata folders, which hold most of
    the 174,000 files, and the Pawpularity train.csv, which has no AdoptionSpeed column."""
    train = labels = None
    names = ("breed_labels.csv", "BreedLabels.csv", "PetFinder-BreedLabels.csv")
    for folder, subfolders, files in os.walk(root):
        subfolders[:] = sorted(d for d in subfolders if not d.endswith(("images", "metadata", "sentiment")))
        path = Path(folder)
        if train is None and "train.csv" in files:
            if "AdoptionSpeed" in pd.read_csv(path / "train.csv", nrows=0).columns:
                train = path / "train.csv"
        if labels is None:
            labels = next((path / n for n in names if n in files), None)
    if train is None or labels is None:
        raise SystemExit(f"Adoption Prediction files not found under {root}. Join the hackathon, then add its data.")
    return pd.read_csv(train), pd.read_csv(labels)


def run(df, breeds, trained_on, out_model=None, out_report=None, out_parity=None):
    x = make_features(df, breed_groups(breeds))
    y = df["AdoptionSpeed"].to_numpy(int)
    report, oof = cross_validate(x, y, df["RescuerID"].to_numpy())
    full = {"trained_on": trained_on, "n_rows": len(y),
            "class_share": (np.bincount(y, minlength=5) / len(y)).round(4).tolist(),
            "cv": report, "calibration_wait30": calibration(y, oof["gbdt"]),
            "slices": slices(x, y, oof["gbdt"]),
            "backtest": backtest(y, {"whole_stage": None, **oof})}
    model = make_gbdt().fit(x, y)
    exported = export_gbdt(model, trained_on, len(y))
    if out_model:
        Path(out_model).write_text(json.dumps(exported, separators=(",", ":")))
    if out_report:
        Path(out_report).write_text(json.dumps(full, indent=2))
    if out_parity:  # random vectors, not real pets, so the test file holds no competition data
        r = np.random.default_rng(1)
        grid = {"Type": (1, 2), "Age": (0, 120), "Gender": (1, 3), "MaturitySize": (0, 4),
                "FurLength": (0, 3), "Vaccinated": (1, 3), "Dewormed": (1, 3), "Sterilized": (1, 3),
                "Health": (1, 3), "Quantity": (1, 8), "Fee": (0, 500), "VideoAmt": (0, 3),
                "PhotoAmt": (0, 20), "BreedGroup": (0, 2), "ColorCount": (1, 3), "DescLength": (0, 2000)}
        v = pd.DataFrame({f: r.integers(grid[f][0], grid[f][1] + 1, 200) for f in FEATURES}).astype(float)
        p = model.predict_proba(v)
        day = r.integers(0, 100, 200)
        Path(out_parity).write_text(json.dumps(
            {"x": v.to_numpy().tolist(), "proba": p.tolist(), "days": expected_days(p).tolist(),
             "day": day.tolist(), "goal": stage_goal(p, day).tolist()}))
    return full


def show(full):
    print(f"Trained on: {full['trained_on']}  rows: {full['n_rows']}")
    print("Share of pets in each AdoptionSpeed class:", full["class_share"])
    print(pd.DataFrame({m: {k: f"{v['mean']:.3f} ± {v['sd']:.3f}" for k, v in r.items()}
                        for m, r in full["cv"].items()}).to_string())
    print("\nCalibration, P(waits over 30 days):")
    print(pd.DataFrame(full["calibration_wait30"]).round(3).to_string(index=False))
    print("\nMoney backtest, in days of care:")
    print(pd.DataFrame(full["backtest"]).T.round(3).to_string())
    print("\nErrors by group:")
    print(pd.DataFrame(full["slices"]).T.round(3).to_string())


if __name__ == "__main__":
    a = argparse.ArgumentParser()
    a.add_argument("--data")
    a.add_argument("--synthetic", action="store_true")
    args = a.parse_args()
    if bool(args.data) == args.synthetic:
        a.error("choose either --data FOLDER or --synthetic")
    here = Path(__file__).resolve().parent.parent
    df, breeds = synthetic() if args.synthetic else load(args.data)
    source = "synthetic" if args.synthetic else "PetFinder.my Adoption Prediction"
    report = None if args.synthetic else here / "docs/validation.json"  # never save fake scores
    show(run(df, breeds, source, here / "web/model.json", report,
             here / "tests/parity.json"))
