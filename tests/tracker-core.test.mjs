import assert from "node:assert/strict";
import test from "node:test";
import * as core from "../tracker-core.js";

import {
  collectOpenMealIds,
  inferFoodCategory,
  mergeTrackerStates,
  normalizeDailyRow,
  normalizeTrackerState,
  sortFoodsByName,
  sumNutrition,
  updateFoodName,
  updateRowPortion,
} from "../tracker-core.js";

const presetFood = { id: "oats", name: "燕麦", carb: 60, protein: 10, fat: 6, kcal: 350, gramsPerPortion: 100 };
const presetExample = { id: "breakfast", name: "早餐搭配", meal: "morning", items: [{ foodId: "oats", food: presetFood, amount: 40, unit: "g" }], updatedAt: 10, updatedBy: "A" };
const presetState = (presets = []) => ({ settings: { weight: 90 }, library: [presetFood], days: {}, presets });

test("keeps a date's daily option stable and changes it across adjacent dates", () => {
  const options = ["步行", "深蹲", "拉伸", "骑车", "提踵"];
  const dates = ["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"];
  const picks = dates.map((date) => core.pickDailyOption(date, "exercise", options));
  assert.deepEqual(picks, dates.map((date) => core.pickDailyOption(date, "exercise", options)));
  picks.forEach((pick, index) => {
    assert.ok(options.includes(pick));
    assert.notEqual(pick, picks[index - 1]);
  });
});

test("merges a fixed plan independently from nutrition settings", () => {
  const dailyPlan = { morning: "鸡蛋和燕麦", exercise: "散步", updatedAt: 10, updatedBy: "A" };
  const local = { ...presetState(), settings: { weight: 90, dailyPlan } };
  const remote = {
    ...presetState(),
    settings: { weight: 92 },
    syncMeta: { settings: { updatedAt: 20, updatedBy: "B" } },
  };
  assert.deepEqual(mergeTrackerStates(local, remote).settings, { weight: 92, dailyPlan });
  remote.settings.dailyPlan = { ...dailyPlan, exercise: "骑车", updatedAt: 30, updatedBy: "B" };
  assert.deepEqual(mergeTrackerStates(remote, local).settings, remote.settings);
});

test("moves a saved fixed habit into the checklist once", () => {
  const dailyPlan = { habit: "读书", updatedAt: 10, updatedBy: "A" };
  const oldState = { ...presetState(), settings: { weight: 90, dailyPlan } };
  const migrated = normalizeTrackerState(oldState);
  assert.deepEqual(migrated.habits, [
    { id: "fixed-plan-habit", title: "读书", createdAt: 10, updatedAt: 10, updatedBy: "A" },
  ]);
  assert.deepEqual(normalizeTrackerState(JSON.parse(JSON.stringify(migrated))).habits, migrated.habits);
  assert.deepEqual(normalizeTrackerState(presetState()).habits, []);
});

test("merges check-ins by date and habit, including a newer undo", () => {
  const first = { id: "read", title: "读书", updatedAt: 1 };
  const second = { id: "write", title: "写日记", updatedAt: 2 };
  const checked = { id: "read", completed: true, updatedAt: 10 };
  const undone = { ...checked, completed: false, updatedAt: 12 };
  const written = { id: "write", completed: true, updatedAt: 13 };
  const left = {
    ...presetState(), habits: [first],
    habitChecks: { "2026-12-06": [checked], "2026-12-07": [checked] },
  };
  const right = {
    ...presetState(), habits: [first, second],
    habitChecks: { "2026-12-06": [undone, written] },
  };
  const merged = mergeTrackerStates(left, right);
  assert.deepEqual(merged.habits.map((habit) => habit.id), ["read", "write"]);
  assert.deepEqual(merged.habitChecks["2026-12-06"].map((check) => check.completed), [false, true]);
  assert.equal(merged.habitChecks["2026-12-07"][0].completed, true);
  assert.deepEqual(mergeTrackerStates(right, left), merged);
});

test("a habit rename preserves its creation order and existing daily check-ins", () => {
  const original = { id: "read", title: "读书", updatedAt: 1 };
  const earlier = {
    ...presetState(), habits: [original],
    habitChecks: { "2026-12-06": [{ id: "read", completed: true, updatedAt: 5 }] },
  };
  const later = {
    ...presetState(),
    habits: [{ ...original, title: "读两页书", createdAt: 1, updatedAt: 8 }],
  };
  const merged = mergeTrackerStates(earlier, later);
  assert.equal(merged.habits[0].title, "读两页书");
  assert.equal(merged.habits[0].createdAt, 1);
  assert.equal(merged.habitChecks["2026-12-06"][0].completed, true);
});

test("migrates existing tracker records with an empty preset list", () => {
  const migrated = normalizeTrackerState({ settings: {}, library: [], days: { "2026-10-14": [{ id: "old", kcal: 70 }] } });
  assert.deepEqual(migrated.presets, []);
  assert.equal(migrated.days["2026-10-14"][0].kcal, 70);
});

test("builds gram-based preset rows with exact nutrition and fresh IDs", () => {
  const rows = core.buildPresetRows(presetExample, [presetFood], { meal: "noon", multiplier: 2 });
  assert.equal(rows[0].meal, "noon");
  assert.equal(rows[0].portion, 0.8);
  assert.equal(rows[0].unit, "g");
  assert.equal(rows[0].gramsPerPortion, 100);
  assert.deepEqual(sumNutrition(rows), { carb: 48, protein: 8, fat: 4.8, kcal: 280 });
  assert.notEqual(rows[0].id, core.buildPresetRows(presetExample, [presetFood])[0].id);
});

test("keeps small gram quantities below one tenth of a portion", () => {
  const preset = { ...presetExample, items: [{ ...presetExample.items[0], amount: 5 }] };
  const row = core.buildPresetRows(preset, [presetFood])[0];
  assert.equal(row.portion, 0.05);
  assert.equal(row.kcal, 17.5);
  const restored = normalizeDailyRow(JSON.parse(JSON.stringify(row)));
  assert.equal(restored.portion, 0.05);
  assert.equal(restored.gramsPerPortion, 100);
  updateRowPortion(restored, 0.02);
  assert.equal(restored.kcal, 7);
});

test("rejects gram conversion with no known serving weight", () => {
  const food = { ...presetFood, gramsPerPortion: 0 };
  const preset = { ...presetExample, items: [{ foodId: food.id, food, unit: "g", amount: 40 }] };
  assert.throws(() => core.buildPresetRows(preset, [food]), /重量/);
});

test("uses current food names and falls back to saved food if removed", () => {
  assert.equal(core.buildPresetRows(presetExample, [{ ...presetFood, name: "原味燕麦" }])[0].name, "原味燕麦");
  assert.equal(core.buildPresetRows(presetExample, [])[0].kcal, 140);
});

test("does not partially build a preset with an invalid ingredient", () => {
  const preset = { ...presetExample, items: [...presetExample.items, { ...presetExample.items[0], amount: 0 }] };
  assert.throws(() => core.buildPresetRows(preset, [presetFood]), /用量/);
});

test("merges preset union, newer edits and deletion tombstones", () => {
  const left = presetState([presetExample]);
  const right = presetState([{ ...presetExample, id: "lunch" }, { ...presetExample, name: "新版早餐", updatedAt: 20 }]);
  const merged = mergeTrackerStates(left, right);
  assert.equal(merged.presets.length, 2);
  assert.equal(merged.presets.find(preset => preset.id === "breakfast").name, "新版早餐");
  assert.deepEqual(mergeTrackerStates(right, left), merged);
  const deleted = presetState([]);
  deleted.syncMeta = { presetTombstones: { breakfast: { updatedAt: 30, updatedBy: "A" } } };
  const next = mergeTrackerStates(merged, deleted);
  assert.deepEqual(next.presets.map(preset => preset.id), ["lunch"]);
  assert.equal(next.syncMeta.presetTombstones.breakfast.updatedAt, 30);
  assert.deepEqual(mergeTrackerStates(next, merged), next);
});

test("preserves presets and gram references through backup normalization", () => {
  const result = normalizeTrackerState(JSON.parse(JSON.stringify(presetState([presetExample]))));
  assert.equal(result.presets[0].items[0].amount, 40);
  assert.equal(result.library[0].gramsPerPortion, 100);
});

test("steps food portions through half-portion increments", () => {
  let portion = 0.5;
  const steps = [portion];
  for (let index = 0; index < 3; index++) {
    portion = core.stepPortionAmount(portion, 1);
    steps.push(portion);
  }
  assert.deepEqual(steps, [0.5, 1, 1.5, 2]);
  assert.equal(core.stepPortionAmount(0.5, -1), 0.5);
  assert.equal(core.stepPortionAmount(1.25, 1), 1.5);
  assert.equal(core.stepPortionAmount(1.25, -1), 1);
});

test("updates a food name while rejecting empty names", () => {
  const food = { id: "egg", name: "鸡蛋" };

  assert.equal(updateFoodName(food, "  水煮蛋  "), true);
  assert.equal(food.name, "水煮蛋");
  assert.equal(updateFoodName(food, "   "), false);
  assert.equal(food.name, "水煮蛋");
});

test("collects only meal sections that are currently open", () => {
  const openMeals = collectOpenMealIds([
    { open: true, dataset: { meal: "morning" } },
    { open: false, dataset: { meal: "noon" } },
    { open: true, dataset: { meal: "evening" } },
    { open: true, dataset: {} },
  ]);

  assert.deepEqual([...openMeals], ["morning", "evening"]);
});

test("infers the dominant macro category", () => {
  assert.equal(inferFoodCategory({ carb: 23, protein: 1.1 }), "carb");
  assert.equal(inferFoodCategory({ carb: 0, protein: 31 }), "protein");
  assert.equal(inferFoodCategory({ carb: 10, protein: 10 }), "carb");
  assert.equal(inferFoodCategory({ carb: 10, protein: 30, fat: 49 }), "fat");
  assert.equal(inferFoodCategory({ carb: 10, protein: 30, fat: 30 }), "protein");
});

test("preserves explicit fat and existing categories across tracker state merges", () => {
  const saved = {
    ...presetState(),
    library: [
      { id: "seeds", category: "fat", fat: 49 },
      { id: "oil", category: "protein", fat: 99 },
    ],
  };
  const merged = mergeTrackerStates(normalizeTrackerState(saved), presetState());
  assert.equal(merged.library.find((food) => food.id === "seeds").category, "fat");
  assert.equal(merged.library.find((food) => food.id === "oil").category, "protein");
});

test("puts the latest distinct foods first, within the current category", () => {
  const foods = [
    { id: "rice", name: "米饭" },
    { id: "apple", name: "苹果" },
    { id: "banana", name: "香蕉" },
    { id: "oats", name: "燕麦" },
    { id: "bao", name: "包子" },
  ];
  const days = {
    "2026-12-06": [
      { foodId: "banana", updatedAt: 8 },
      { foodId: "rice", updatedAt: 7 },
      { foodId: "banana", updatedAt: 6 },
      { foodId: "outside-category", updatedAt: 9 },
    ],
    "2026-12-05": [
      { name: "苹果", updatedAt: 10 },
      { foodId: "removed-oats", name: "燕麦", updatedAt: 11 },
    ],
  };
  const result = core.groupRecentFoods(foods, days);
  assert.deepEqual(result.recent.map((food) => food.id), ["banana", "rice", "apple"]);
  assert.deepEqual(result.others.map((food) => food.id), ["bao", "oats"]);
  assert.deepEqual(core.groupRecentFoods(foods, days, 1).recent.map((food) => food.id), ["banana"]);
});

test("averages only days with entries and includes an explicitly recorded zero", () => {
  assert.deepEqual(core.summarizeLoggedNutrition([[], []]), {
    loggedDays: 0, averageKcal: null, averageProtein: null,
  });
  assert.deepEqual(core.summarizeLoggedNutrition([
    [], [{ kcal: 200, protein: 10 }, { kcal: 100, protein: 5 }], [], [{ kcal: 0, protein: 0 }],
  ]), { loggedDays: 2, averageKcal: 150, averageProtein: 7.5 });
});

test("migrates a legacy row as one portion without changing totals", () => {
  const row = normalizeDailyRow({
    id: "legacy",
    meal: "noon",
    name: "米饭",
    carb: 26,
    protein: 2.6,
    fat: 0.3,
    kcal: 116,
  });

  assert.equal(row.portion, 1);
  assert.equal(row.baseCarb, 26);
  assert.equal(row.baseProtein, 2.6);
  assert.equal(row.kcal, 116);
});

test("recalculates nutrients when the portion changes", () => {
  const row = normalizeDailyRow({
    name: "鸡蛋",
    carb: 2,
    protein: 7,
    fat: 5,
    kcal: 70,
  });

  updateRowPortion(row, 2.5);

  assert.deepEqual(
    { portion: row.portion, carb: row.carb, protein: row.protein, fat: row.fat, kcal: row.kcal },
    { portion: 2.5, carb: 5, protein: 17.5, fat: 12.5, kcal: 175 },
  );
});

test("normalizes old tracker data while preserving counts and totals", () => {
  const state = normalizeTrackerState({
    settings: { weight: 95 },
    labels: {},
    library: [
      { id: "rice", name: "生米", carb: 78, protein: 7, fat: 0.8, kcal: 345 },
      { id: "chicken", name: "鸡胸肉", carb: 0, protein: 31, fat: 3.6, kcal: 165 },
    ],
    days: {
      "2026-06-22": [
        { id: "a", meal: "morning", name: "生米", carb: 78, protein: 7, fat: 0.8, kcal: 345 },
        { id: "b", meal: "noon", name: "鸡胸肉", carb: 0, protein: 31, fat: 3.6, kcal: 165 },
      ],
    },
  });

  assert.equal(state.library.length, 2);
  assert.equal(state.library[0].category, "carb");
  assert.equal(state.library[1].category, "protein");
  assert.equal(state.days["2026-06-22"].length, 2);
  assert.equal(state.days["2026-06-22"].reduce((sum, row) => sum + row.kcal, 0), 510);
});

test("sorts Chinese food names by pinyin from A to Z", () => {
  const foods = [
    { name: "鸡蛋" },
    { name: "香蕉" },
    { name: "蓝莓" },
    { name: "包子" },
  ];

  assert.deepEqual(sortFoodsByName(foods).map((food) => food.name), [
    "包子",
    "鸡蛋",
    "蓝莓",
    "香蕉",
  ]);
});

test("sums all nutrition values for a meal header", () => {
  assert.deepEqual(
    sumNutrition([
      { carb: 10, protein: 5, fat: 2, kcal: 80 },
      { carb: 3.5, protein: 7, fat: 4, kcal: 100 },
    ]),
    { carb: 13.5, protein: 12, fat: 6, kcal: 180 },
  );
});

test("merges unique foods and daily rows from both devices", () => {
  const local = {
    settings: { weight: 90 },
    labels: {},
    library: [{ id: "local-food", name: "米饭", carb: 26, updatedAt: 10, updatedBy: "A" }],
    days: {
      "2026-06-28": [
        { id: "local-row", name: "米饭", meal: "noon", kcal: 116, updatedAt: 10, updatedBy: "A" },
      ],
    },
  };
  const remote = {
    settings: { weight: 90 },
    labels: {},
    library: [{ id: "remote-food", name: "鸡蛋", protein: 7, updatedAt: 11, updatedBy: "B" }],
    days: {
      "2026-06-28": [
        { id: "remote-row", name: "米饭", meal: "noon", kcal: 116, updatedAt: 11, updatedBy: "B" },
      ],
    },
  };

  const merged = mergeTrackerStates(local, remote);

  assert.deepEqual(merged.library.map((food) => food.id), ["local-food", "remote-food"]);
  assert.deepEqual(merged.days["2026-06-28"].map((row) => row.id), ["local-row", "remote-row"]);
});

test("keeps the newest edit when both devices contain the same entity ID", () => {
  const local = {
    settings: { weight: 90 },
    labels: {},
    library: [{ id: "egg", name: "鸡蛋", protein: 7, updatedAt: 10, updatedBy: "A" }],
    days: {},
  };
  const remote = {
    settings: { weight: 90 },
    labels: {},
    library: [{ id: "egg", name: "水煮蛋", protein: 8, updatedAt: 20, updatedBy: "B" }],
    days: {},
  };

  const merged = mergeTrackerStates(local, remote);

  assert.equal(merged.library.length, 1);
  assert.equal(merged.library[0].name, "水煮蛋");
  assert.equal(merged.library[0].protein, 8);
});

test("propagates newer food and daily-row deletions without stale resurrection", () => {
  const local = {
    settings: { weight: 90 },
    labels: {},
    library: [{ id: "egg", name: "鸡蛋", updatedAt: 10, updatedBy: "A" }],
    days: {
      "2026-06-28": [{ id: "breakfast", name: "鸡蛋", meal: "morning", updatedAt: 10, updatedBy: "A" }],
    },
    syncMeta: { foodTombstones: {}, rowTombstones: {} },
  };
  const remote = {
    settings: { weight: 90 },
    labels: {},
    library: [],
    days: {},
    syncMeta: {
      foodTombstones: { egg: { updatedAt: 20, updatedBy: "B" } },
      rowTombstones: { breakfast: { updatedAt: 20, updatedBy: "B" } },
    },
  };

  const merged = mergeTrackerStates(local, remote);

  assert.equal(merged.library.some((food) => food.id === "egg"), false);
  assert.equal(merged.days["2026-06-28"].some((row) => row.id === "breakfast"), false);
  assert.equal(merged.syncMeta.foodTombstones.egg.updatedAt, 20);
  assert.equal(merged.syncMeta.rowTombstones.breakfast.updatedAt, 20);
});

test("keeps a live entity when it is newer than its deletion tombstone", () => {
  const local = {
    settings: { weight: 90 },
    labels: {},
    library: [{ id: "egg", name: "新鸡蛋", updatedAt: 30, updatedBy: "A" }],
    days: {},
    syncMeta: { foodTombstones: {}, rowTombstones: {} },
  };
  const remote = {
    settings: { weight: 90 },
    labels: {},
    library: [],
    days: {},
    syncMeta: {
      foodTombstones: { egg: { updatedAt: 20, updatedBy: "B" } },
      rowTombstones: {},
    },
  };

  assert.equal(mergeTrackerStates(local, remote).library[0].name, "新鸡蛋");
});

test("uses version metadata to resolve settings and produces stable merges", () => {
  const local = {
    settings: { weight: 90, carbFactor: 2.5 },
    labels: {},
    library: [],
    days: {},
    syncMeta: {
      foodTombstones: {}, rowTombstones: {},
      settings: { updatedAt: 10, updatedBy: "A" },
      labels: { updatedAt: 0, updatedBy: "" },
    },
  };
  const remote = {
    settings: { weight: 92, carbFactor: 2.2 },
    labels: {},
    library: [],
    days: {},
    syncMeta: {
      foodTombstones: {}, rowTombstones: {},
      settings: { updatedAt: 20, updatedBy: "B" },
      labels: { updatedAt: 0, updatedBy: "" },
    },
  };

  const merged = mergeTrackerStates(local, remote);

  assert.equal(merged.settings.weight, 92);
  assert.deepEqual(mergeTrackerStates(remote, local), merged);
  assert.deepEqual(mergeTrackerStates(merged, remote), merged);
});
