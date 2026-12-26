import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { predictProba, stageDays, goalDays, carePlan, allocate } from '../web/model.js';

const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url)));
const model = read('../web/model.json');
const parity = read('./parity.json');
const pet = { Type: 1, Age: 24, Gender: 1, MaturitySize: 2, FurLength: 1, Vaccinated: 2, Dewormed: 1,
  Sterilized: 2, Health: 1, Quantity: 1, Fee: 0, VideoAmt: 0, PhotoAmt: 3, BreedGroup: 1, ColorCount: 2,
  Description: 'Gentle and loves walks' };

test('browser predictions match Python on 200 random inputs', () => {
  parity.x.forEach((x, i) => {
    const p = predictProba(model, x);
    p.forEach((v, k) => assert.ok(Math.abs(v - parity.proba[i][k]) < 1e-4));
    assert.ok(Math.abs(stageDays(p).reduce((a, b) => a + b) - parity.days[i]) < 0.02);
    assert.ok(Math.abs(goalDays(p, parity.day[i]) - parity.goal[i]) < 0.02);
  });
});

test('the ask follows the model and never runs past the stage', () => {
  parity.proba.forEach((p) => {
    let last = 0;
    for (let d = 0; d <= 100; d++) {
      const g = goalDays(p, d);
      const end = d >= 30 ? 100 : d >= 7 ? 30 : 7;
      assert.ok(g >= d - 1e-9 && g <= end + 1e-9);
      assert.ok(g >= last - 1e-6, 'a longer wait never lowers the total asked');
      last = g;
    }
  });
  const goals = parity.proba.map((p) => goalDays(p, 30));
  assert.ok(Math.max(...goals) - Math.min(...goals) > 5, 'different pets get different asks');
});

test('care plan stays inside the 100-day window', () => {
  const plan = carePlan(model, pet, 6, 80);
  assert.equal(plan.maxCost, 680);
  assert.ok(plan.expectedDays > 0 && plan.expectedDays <= 100);
  assert.ok(plan.stages[0].goal > 80 && plan.stages[0].goal <= 122);
  assert.ok(plan.stages[1].chance >= plan.stages[2].chance);
  assert.equal(carePlan(model, pet, 6, 80, 12).stages[0].goal, 122, 'a finished stage costs its full length');
});

test('only open stages are funded, the rest is surplus', () => {
  const stages = [{ from: 0, to: 7, goal: 122 }, { from: 7, to: 30, goal: 138 }, { from: 30, to: 100, goal: 420 }];
  const early = allocate(stages, 150, 3);
  assert.deepEqual([early.ask, early.surplus, early.stages[1].got], [0, 28, 0]);
  const later = allocate(stages, 150, 7);
  assert.deepEqual([later.ask, later.stages[1].got], [110, 28]);
});

test('a missing field is an error, not a silent guess', () => {
  assert.throws(() => carePlan(model, { ...pet, Age: undefined }, 6));
});
