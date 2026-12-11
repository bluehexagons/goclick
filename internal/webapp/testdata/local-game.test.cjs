"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { frontend } = require("./frontend.cjs");

function harness(options = {}) {
  const storage = new Map();
  const timers = new Map();
  let timerId = 0;
  let tail = Promise.resolve();
  const runtime = frontend({
    AbortController,
    indexedDB: options.indexedDB,
    window: {
      setTimeout(callback) {
        timers.set(++timerId, callback);
        return timerId;
      },
      clearTimeout: (id) => timers.delete(id),
    },
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
    },
    navigator: options.withoutLocks
      ? {}
      : {
          locks: {
            request: (_key, _options, callback) => {
              const next = tail.then(callback);
              tail = next.catch(() => {});
              return next;
            },
          },
        },
  });
  return {
    game: runtime.load("local-game").localGame,
    storage,
    expire() {
      for (const [id, callback] of timers) {
        timers.delete(id);
        callback();
      }
    },
  };
}

function indexedDBLock() {
  const read = {};
  const transaction = {
    objectStore: () => ({ get: () => read }),
    abort() {
      this.aborted = true;
      this.onabort();
    },
  };
  const database = {
    transaction: () => transaction,
    close() {
      this.closed = true;
    },
  };
  const opening = { result: database };
  const h = harness({ withoutLocks: true, indexedDB: { open: () => opening } });
  return { ...h, opening, read, transaction, database };
}

test("local streaks use UTC day, calendar month and year boundaries", () => {
  const { game } = harness();
  const click = (time) => game.increment(new Date(time));
  click("2025-12-31T23:59:59Z");
  let data = click("2026-01-01T00:00:00Z");
  assert.equal(data.click_count.count, 2);
  for (const kind of ["day", "month", "year"])
    assert.equal(data[`streak_counter_${kind}`].count, 2);
  data = click("2026-01-01T23:59:59Z");
  assert.equal(data.streak_counter_day.count, 2);
  data = click("2026-01-03T00:00:00Z");
  assert.equal(data.streak_counter_day.count, 1);
  assert.equal(data.streak_counter_month.count, 2);
  data = click("2026-03-03T00:00:00Z");
  assert.equal(data.streak_counter_month.count, 1);
  data = click("2028-03-03T00:00:00Z");
  assert.equal(data.streak_counter_year.count, 1);
});

test("local saves round-trip and reject invalid imports without overwriting", () => {
  const { game, storage } = harness();
  game.increment(new Date("2026-10-15T00:00:00Z"));
  const exported = game.encode(game.read());
  assert.equal(game.decode(exported).click_count.count, 1);
  for (const raw of [
    "{}",
    "null",
    '{"format":"goclick-local","version":2}',
    '{"format":"goclick-local","version":1,"counters":{"click_count":{"count":-1}}}',
    '{"format":"goclick-local","version":1,"counters":{"click_count":{"count":2,"modified_time":"bad"}}}',
    '{"format":"goclick-local","version":1,"counters":{"click_count":{"count":9007199254740992}}}',
  ]) {
    assert.throws(() => game.decode(raw));
    assert.equal(storage.get(game.key), exported);
  }
  storage.set(game.key, "corrupt save");
  assert.throws(() => game.increment());
  assert.equal(storage.get(game.key), "corrupt save");
});

test("local saves normalize shared and distinct timestamps without changing streak periods", () => {
  const { game } = harness();
  const earlier = "2025-12-31T21:15:00-02:00";
  const imported = game.replace({
    click_count: { count: 12, modified_time: "2026-01-01T01:00:00+01:00" },
    streak_counter_day: { count: 5, modified_time: earlier },
    streak_counter_month: { count: 2, modified_time: earlier },
    streak_counter_year: { count: 2, modified_time: "2024-12-31T12:00:00Z" },
  });
  assert.equal(imported.click_count.modified_time, "2026-01-01T00:00:00.000Z");
  assert.equal(imported.streak_counter_day.modified_time, "2025-12-31T23:15:00.000Z");
  assert.equal(imported.streak_counter_month.modified_time, "2025-12-31T23:15:00.000Z");
  assert.equal(imported.streak_counter_year.modified_time, "2024-12-31T12:00:00.000Z");
  assert.deepEqual(game.read(), imported);

  const saved = game.increment(new Date("2026-01-01T00:01:00Z"));
  assert.equal(saved.streak_counter_day.count, 6);
  assert.equal(saved.streak_counter_month.count, 3);
  assert.equal(saved.streak_counter_year.count, 1);
});

test("concurrent local clicks reread the slot inside the browser lock", async () => {
  const { game } = harness();
  await Promise.all(Array.from({ length: 40 }, () => game.change(() => game.increment())));
  assert.equal(game.read().click_count.count, 40);
});

test("local sound progress counts distinct saved profiles and round-trips through export", async () => {
  const { game } = harness();
  const click = (profile) => game.change(() => game.increment(undefined, 0, profile));
  await Promise.all(["clack", "classic", undefined, "classic", "clunk", "blip"].map(click));
  assert.equal(game.read().sound_profiles, 15);
  await click("soft-chime");
  const saved = game.decode(game.encode(game.read()));
  assert.equal(saved.click_count.count, 7);
  assert.equal(saved.sound_profiles, 47);
  assert.throws(() => game.validate({ ...saved, sound_profiles: 64 }), /sound profile progress/);
});

test("counter overflow is rejected before changing the local save", () => {
  const { game, storage } = harness();
  game.replace({ click_count: { count: Number.MAX_SAFE_INTEGER } });
  const saved = storage.get(game.key);
  assert.throws(() => game.increment());
  assert.equal(storage.get(game.key), saved);
});

test("missing cross-tab coordination refuses a local write without changing the slot", async () => {
  const { game, storage } = harness({ withoutLocks: true });
  game.replace({ click_count: { count: 12 } });
  const saved = storage.get(game.key);
  await assert.rejects(
    game.change(() => game.increment()),
    /safely coordinate/,
  );
  assert.equal(storage.get(game.key), saved);
});

for (const phase of ["opening the database", "waiting for the transaction"])
  test(`timing out while ${phase} cancels the IndexedDB-side save`, async () => {
    const h = indexedDBLock();
    const saving = h.game.change(() => h.game.increment());
    if (phase === "waiting for the transaction") h.opening.onsuccess();
    h.expire();
    await assert.rejects(saving, /busy for too long/);
    if (phase === "opening the database") h.opening.onsuccess();
    else {
      assert.equal(h.transaction.aborted, true);
      h.read.onsuccess();
    }
    assert.equal(h.database.closed, true);
    assert.equal(h.storage.has(h.game.key), false);
  });

test("an IndexedDB abort after a successful write acknowledges the saved click", async () => {
  const h = indexedDBLock();
  const saving = h.game.change(() => h.game.increment());
  h.opening.onsuccess();
  h.read.onsuccess();
  assert.equal(h.game.read().click_count.count, 1);
  h.transaction.abort();
  assert.equal((await saving).click_count.count, 1);
  assert.equal(h.database.closed, true);
});

test("an IndexedDB abort before the lock is acquired leaves the save intact", async () => {
  const h = indexedDBLock();
  h.game.replace({ click_count: { count: 12 } });
  const saved = h.storage.get(h.game.key);
  const saving = h.game.change(() => h.game.increment());
  h.opening.onsuccess();
  h.transaction.abort();
  await assert.rejects(saving, /Local save coordination failed/);
  assert.equal(h.storage.get(h.game.key), saved);
  assert.equal(h.database.closed, true);
});

test("a write failure inside the IndexedDB lock retains the save and reports its cause", async () => {
  const h = indexedDBLock();
  h.game.replace({ click_count: { count: Number.MAX_SAFE_INTEGER } });
  const saved = h.storage.get(h.game.key);
  const saving = h.game.change(() => h.game.increment());
  h.opening.onsuccess();
  h.read.onsuccess();
  await assert.rejects(saving, /Invalid local click or streak total/);
  assert.equal(h.storage.get(h.game.key), saved);
  assert.equal(h.database.closed, true);
});

test("older local saves seed progress from their daily streak and preserve badges across gaps", () => {
  const { game, storage } = harness();
  const time = "2026-01-05T00:00:00.000Z"; // Monday, ending a seven-day run.
  storage.set(
    game.key,
    JSON.stringify({
      format: "goclick-local",
      version: 1,
      counters: {
        click_count: { count: 12, modified_time: time },
        streak_counter_day: { count: 7, modified_time: time },
      },
    }),
  );
  assert.equal(game.read().progress.recent_days, 127);
  assert.equal(game.increment(new Date(time)).progress.week_streak, 2);
  assert.equal(game.increment(new Date("2026-01-12")).progress.week_streak, 3);
  const result = game.increment(new Date("2026-02-01"));
  assert.equal(result.progress.week_streak, 1);
  assert.equal(result.progress.best_week_streak, 3);
  assert.equal(result.progress.best_day_streak, 7);
  assert.equal(result.progress.recent_days, 1);
  assert.equal(game.increment(new Date("2026-01-31")).progress.recent_days, 1);
  const snapshot = game.decode(game.encode(game.read()));
  assert.equal(snapshot.progress.best_week_streak, 3);
  assert.equal(snapshot.progress.best_day_streak, 7);
});

test("local imports reject invalid progress without replacing the saved game", () => {
  const { game, storage } = harness();
  const save = game.increment(new Date("2026-01-05"));
  const before = storage.get(game.key);
  assert.throws(() => game.replace({ ...save, progress: { ...save.progress, recent_days: 2 } }));
  assert.throws(() =>
    game.replace({ ...save, progress: { ...save.progress, best_week_streak: 0 } }),
  );
  assert.equal(storage.get(game.key), before);
});

test("calendar badges unlock from local activity and survive period changes and export", () => {
  const { game } = harness();
  const sunday = "2026-01-25T23:00:00.000Z";
  const prior = game.increment(new Date(sunday));
  game.replace({
    ...prior,
    achievements: {
      ...prior.achievements,
      day_clicks: 99,
      week_clicks: 999,
      month_clicks: 4999,
      hours: (1 << 21) | (1 << 22),
    },
  });
  const earned = game.increment(new Date(sunday)).achievements;
  assert.equal(earned.earned, 15);
  assert.equal(earned.hours, (1 << 21) | (1 << 22) | (1 << 23));
  const monday = game.increment(new Date("2026-01-26")).achievements;
  assert.equal(monday.day_clicks, 1);
  assert.equal(monday.week_clicks, 1);
  assert.equal(monday.month_clicks, 5000);
  const february = game.increment(new Date("2026-02-01")).achievements;
  assert.equal(february.week_clicks, 2);
  assert.equal(february.month_clicks, 1);
  assert.equal(february.active_days, 3);
  assert.equal(february.active_months, 2);
  assert.equal(game.decode(game.encode(game.read())).achievements.earned, 15);
});
