// Runs the exported gradient-boosted trees and turns them into a care plan. No server needed.
export const STAGES = [
  { id: 0, name: 'First week', from: 0, to: 7 },
  { id: 1, name: 'First month', from: 7, to: 30 },
  { id: 2, name: 'The long wait', from: 30, to: 100 },
];

export function predictProba(model, x) {
  const score = model.baseline.slice();
  for (const stage of model.trees) {
    stage.forEach((t, k) => {
      let i = 0;
      while (t.f[i] !== -1) i = x[t.f[i]] <= t.t[i] ? t.l[i] : t.r[i];
      score[k] += t.v[i];
    });
  }
  const top = Math.max(...score);
  const e = score.map((s) => Math.exp(s - top));
  const sum = e.reduce((a, b) => a + b, 0);
  return e.map((v) => v / sum);
}

export function survival(p) {
  let c = 0;
  return p.slice(0, 4).map((v) => Math.min(1, Math.max(0, 1 - (c += v))));
}

// Same area-under-the-curve calculation as expected_days() in ml/pipeline.py, split by stage.
export function stageDays(p) {
  const [s0, s7, s30, s90] = survival(p);
  return [(7 * (s0 + s7)) / 2, (23 * (s7 + s30)) / 2, (60 * (s30 + s90)) / 2 + 10 * s90];
}

export function toVector(model, pet) {
  const row = { ...pet, DescLength: [...(pet.Description || '')].length };
  return model.features.map((f) => {
    const v = Number(row[f]);
    if (!Number.isFinite(v)) throw new Error(`Missing value: ${f}`);
    return v;
  });
}

const KNOTS = [0, 7, 30, 90, 100];
function waiting(p) {
  const s = survival(p);
  return [...s, s[3]];
}
function curve(s, t) {
  const i = t >= 90 ? 3 : t >= 30 ? 2 : t >= 7 ? 1 : 0;
  const w = (t - KNOTS[i]) / (KNOTS[i + 1] - KNOTS[i]);
  return s[i] * (1 - w) + s[i + 1] * w;
}
const stageAt = (day) => (day >= 30 ? STAGES[2] : day >= 7 ? STAGES[1] : STAGES[0]);

// Same as stage_goal() in ml/pipeline.py: days spent so far plus the expected rest of this stage,
// given that the pet is still waiting today.
export function goalDays(p, day) {
  const s = waiting(p);
  const end = stageAt(day).to;
  let area = 0;
  for (let k = 0; k < 4; k++) {
    const lo = Math.min(KNOTS[k + 1], Math.max(KNOTS[k], day));
    const hi = Math.min(KNOTS[k + 1], Math.max(KNOTS[k], end));
    area += (hi - lo) * curve(s, (lo + hi) / 2);
  }
  const now = day === 0 ? 1 : curve(s, day);
  return day + Math.min(area / Math.max(now, 1e-9), end - day);
}

// The model sets each goal. A finished stage costs what it cost; the current one is re-estimated
// every day; later ones show what they would open at.
export function carePlan(model, pet, dailyCost, medical = 0, day = 0) {
  return planFrom(predictProba(model, toVector(model, pet)), pet.Quantity, dailyCost, medical, day);
}

export function planFrom(p, quantity, dailyCost, medical, day) {
  const s = survival(p);
  const perDay = dailyCost * Math.max(1, Number(quantity) || 1);
  const chance = [1, s[1], s[2]];
  const current = stageAt(day);
  const stages = STAGES.map((st, i) => {
    const days = i < current.id ? st.to - st.from : goalDays(p, i === current.id ? day : st.from) - st.from;
    return { ...st, chance: chance[i], goal: Math.ceil(days * perDay - 1e-6) + (i === 0 ? medical : 0) };
  });
  const expected = stageDays(p).reduce((a, b) => a + b, 0);
  return {
    stages,
    expectedDays: expected,
    expectedCost: Math.round(expected * perDay + medical),
    maxCost: Math.ceil(100 * perDay) + medical,
  };
}

// Donations fill stages in order. Nothing is requested for a stage that has not opened.
export function allocate(stages, raised, day) {
  const open = stages.filter((s) => day >= s.from || s.from === 0).length;
  let left = raised;
  const filled = stages.map((s, i) => {
    const got = i < open ? Math.min(left, s.goal) : 0;
    left -= got;
    return { ...s, open: i < open, got };
  });
  const ask = filled.reduce((a, s) => a + (s.open ? s.goal - s.got : 0), 0);
  return { stages: filled, ask, surplus: left };
}
