"""Builds notebook/pawrunway.ipynb from pipeline.py so the notebook and repo cannot drift."""
import json
from pathlib import Path

root = Path(__file__).resolve().parent.parent
code = (root / "ml/pipeline.py").read_text(encoding="utf-8").split('if __name__ == "__main__":')[0].rstrip()

cells = [
    ("markdown", """# PawRunway: how long will this stage of care last?

PawRunway raises money for rescue pets one care stage at a time. This notebook trains the model behind it.

**Question.** What is the chance that a pet is still waiting after 7, 30 and 90 days?

**Why a 100-day window.** The slowest class in the data means "not adopted after 100 days", so nobody knows how long those pets waited. Instead of guessing, we estimate days in care *within* 100 days.

**Validation.** All pets from one rescuer stay in the same fold. RescuerID is never a feature.

**Money test.** Each goal is the care given so far plus the expected rest of the stage. We replay held-out waits and compare that with asking for the whole stage up front.

Data: PetFinder.my Adoption Prediction, credited to PetFinder.my."""),
    ("code", code),
    ("markdown", "## Train, validate and compare with simple baselines\n\n`budget_mae_days` is the average error in budgeted days of care. Real waits are only known as ranges, so range midpoints are used, and the slowest class is capped at 100 days."),
    ("code", """import os
root = os.environ.get("PAWRUNWAY_DATA", "/kaggle/input")
out = Path(os.environ.get("PAWRUNWAY_OUT", "/kaggle/working"))
df, breeds = load(root)
full = run(df, breeds, "PetFinder.my Adoption Prediction",
           out / "model.json", out / "validation.json", out / "parity.json")
show(full)"""),
    ("markdown", """## Limits

- The data is a record of past listings. The model finds patterns and does not show that changing a listing gets a pet adopted sooner.
- The listings are several years old and come from Malaysia. Retrain on recent data before live use.
- The app shows the chance that a stage is needed. It should not be used to decide which animals deserve help.

`model.json` is the exact file the web app loads. The repo tests that the browser and Python give the same predictions."""),
]
nb = {"nbformat": 4, "nbformat_minor": 5,
      "metadata": {"kernelspec": {"name": "python3", "display_name": "Python 3", "language": "python"},
                   "language_info": {"name": "python"}},
      "cells": [{"id": f"cell-{i}", "cell_type": t, "metadata": {}, "source": s.splitlines(keepends=True),
                 **({"outputs": [], "execution_count": None} if t == "code" else {})}
                for i, (t, s) in enumerate(cells)]}
(root / "notebook/pawrunway.ipynb").write_text(json.dumps(nb, indent=1, ensure_ascii=False), encoding="utf-8")
print("notebook written")
