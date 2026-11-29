"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { frontend } = require("./frontend.cjs");

test("motion Auto follows the browser and both manual overrides survive preference changes", () => {
  const root = { dataset: {} },
    storage = new Map(),
    changes = new Map();
  const browser = {
    matches: true,
    addEventListener: (name, fn) => changes.set("browser-" + name, fn),
  };
  const runtime = frontend({
    document: { documentElement: root },
    window: { matchMedia: () => browser, addEventListener: (name, fn) => changes.set(name, fn) },
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
    },
  });
  const settings = runtime.load("preferences").gameSettings;
  assert.equal(root.dataset.reducedMotion, "true");
  const notifications = [];
  settings.motion.addEventListener("change", (event) => notifications.push(event.matches));
  settings.update({ simulatedPing: 250 });
  assert.deepEqual(notifications, []);
  settings.update({ motion: "off" });
  browser.matches = false;
  changes.get("browser-change")();
  browser.matches = true;
  changes.get("browser-change")();
  assert.equal(root.dataset.reducedMotion, "false");
  assert.equal(JSON.parse(storage.get("goclick.settings.v1")).motion, "off");
  assert.deepEqual(notifications, [false]);
  settings.update({ motion: "on" });
  browser.matches = false;
  changes.get("browser-change")();
  assert.equal(root.dataset.reducedMotion, "true");
  settings.update({ motion: "auto" });
  assert.equal(root.dataset.reducedMotion, "false");
  changes.get("storage")({ key: "goclick.settings.v1", newValue: '{"motion":"on"}' });
  assert.equal(root.dataset.reducedMotion, "true");
});

function effects() {
  let id = 0;
  const timers = new Map(),
    layer = {
      children: [],
      append(item) {
        this.children.push(item);
      },
    };
  const motion = { matches: false, addEventListener() {} };
  class Element {
    dataset = {};
    style = {};
    children = [];
    textContent = "";
    animations = [];
    setAttribute() {}
    append(...children) {
      this.children.push(...children);
    }
    remove() {
      this.removed = true;
    }
    animate(frames, options) {
      const animation = { frames, options, cancel() {} };
      this.animations.push(animation);
      return animation;
    }
  }
  const responses = [],
    sounds = [];
  const runtime = frontend(
    {
      document: { createElement: () => new Element() },
      performance: { now: () => 0 },
      window: {
        setTimeout: (callback, delay) => {
          timers.set(++id, { callback, delay });
          return id;
        },
        clearTimeout: (id) => timers.delete(id),
      },
    },
    {
      button: {
        tactileButtons: { get: () => ({ respond: (...response) => responses.push(response) }) },
      },
      preferences: { motionPreference: motion },
      sound: { clickSound: { play: (kind) => sounds.push(kind) } },
    },
  );
  const button = {
    closest: () => ({
      getBoundingClientRect: () => ({ left: 20, top: 40, width: 340, height: 240 }),
      querySelector: () => layer,
    }),
    getBoundingClientRect: () => ({ left: 60, top: 80, width: 260, height: 144 }),
  };
  return {
    feedback: runtime.load("click-feedback").clickFeedback,
    setLanguage: runtime.load("i18n").setLanguage,
    button,
    layer,
    timers,
    motion,
    responses,
    sounds,
  };
}

test("+1 anchors to its pointer, stays pending, and shows measured slow or failed outcomes", () => {
  const h = effects();
  const first = h.feedback.start(h.button, { detail: 1, clientX: 110, clientY: 160 });
  let popup = h.layer.children.at(-1);
  assert.ok(Math.abs((Number.parseFloat(popup.style.left) * 340) / 100 - 90) < 0.01);
  assert.equal(popup.style.top, "50%");
  assert.equal(popup.dataset.state, "pending");
  assert.equal(popup.animations.length, 0);
  first.success(50);
  assert.equal(popup.dataset.state, "fast");
  assert.equal(popup.children[1].textContent, "");
  assert.match(popup.title, /50 ms/);
  const lift = popup.animations[0].frames;
  assert.notEqual(lift[0].transform, lift[1].transform);
  assert.equal(lift[1].transform, lift[2].transform);
  const slow = h.feedback.start(h.button, { detail: 0 });
  popup = h.layer.children.at(-1);
  assert.equal(popup.style.left, "50%");
  slow.success(900);
  assert.equal(popup.dataset.state, "slow");
  const failed = h.feedback.start(h.button, { detail: 0 });
  popup = h.layer.children.at(-1);
  failed.fail(true);
  assert.equal(popup.dataset.state, "error");
  assert.equal(popup.children[0].textContent, "?");
  assert.equal(popup.children[1].textContent, "unconfirmed");
  assert.equal(new Set(popup.animations[0].frames.map(({ transform }) => transform)).size, 1);
  assert.deepEqual(
    h.responses.map(([state, effect]) =>
      effect ? [state, effect.milliseconds ?? 0, effect.origin.x, effect.origin.y] : [state],
    ),
    [
      ["pending"],
      ["fast", 50, 90 / 340 - 0.5, 0],
      ["pending"],
      ["slow", 900, 0, 112 / 240 - 0.5],
      ["pending"],
      ["error", 0, 0, 112 / 240 - 0.5],
    ],
  );
  assert.deepEqual(h.sounds, ["saved", "slow", "error"]);
  first.success(50);
  failed.fail();
  assert.deepEqual(h.sounds, ["saved", "slow", "error"]);
});

test("reduced motion uses static acknowledgement and resets clear every pending effect", () => {
  const h = effects();
  h.motion.matches = true;
  const saved = h.feedback.start(h.button, { detail: 0 }, true);
  saved.success(80);
  assert.equal(h.layer.children[0].animations.length, 0);
  assert.equal(h.layer.children[0].children[1].textContent, "");
  assert.match(h.layer.children[0].title, /sim/i);
  h.feedback.start(h.button, { detail: 0 });
  h.feedback.reset();
  assert.equal(h.timers.size, 0);
  assert.equal(
    h.layer.children.every((popup) => popup.removed),
    true,
  );
  saved.success(80);
  assert.deepEqual(h.sounds, ["saved"]);
});

test("a rejected rate-limited click gets a cooldown response rather than a save error", () => {
  const h = effects();
  h.feedback.start(h.button, { detail: 0 }).fail(false, true);
  const popup = h.layer.children[0];
  assert.equal(popup.dataset.state, "limited");
  assert.equal(popup.children[1].textContent, "cooldown");
  assert.deepEqual(
    h.responses.map(([state]) => state),
    ["pending", "limited"],
  );
  assert.deepEqual(h.sounds, ["limited"]);
});

test("a tap during cooldown anchors its warning without making a pending score popup", () => {
  const h = effects();
  h.feedback.showCooldown(h.button, { detail: 1, clientX: 290, clientY: 128 });
  assert.equal(h.layer.children.length, 0);
  const [[state, { origin }]] = h.responses;
  assert.equal(state, "limited");
  assert.equal(origin.x, 270 / 340 - 0.5);
  assert.equal(origin.y, 88 / 240 - 0.5);
  assert.deepEqual(h.sounds, ["limited"]);
});

test("late replies keep their own popup without replacing a newer button glow", () => {
  const h = effects();
  const first = h.feedback.start(h.button, { detail: 0 });
  const second = h.feedback.start(h.button, { detail: 0 });
  second.success(50);
  first.success(900);
  assert.equal(h.responses[2][1].affectFace, true);
  assert.equal(h.responses[3][1].affectFace, false);
  assert.equal(h.layer.children[0].dataset.state, "slow");
  assert.match(h.layer.children[0].title, /900 ms/);
});

test("a late rate limit claims the button face and keeps in-flight saves from repainting it", () => {
  const h = effects();
  const first = h.feedback.start(h.button, { detail: 0 });
  const second = h.feedback.start(h.button, { detail: 0 });
  first.fail(false, true);
  second.success(45);
  assert.equal(h.responses[2][0], "limited");
  assert.equal(h.responses[2][1].affectFace, true);
  assert.equal(h.responses[3][1].affectFace, false);
  assert.equal(h.layer.children[1].dataset.state, "fast");
});

test("the popup limit discards completed feedback before a click still awaiting a reply", () => {
  const h = effects();
  const pending = h.feedback.start(h.button, { detail: 0 });
  for (let i = 0; i < 36; i++) h.feedback.start(h.button, { detail: 0 }).success(40);
  assert.equal(h.layer.children.filter((popup) => !popup.removed).length, 32);
  assert.equal(h.layer.children[0].removed, undefined);
  pending.success(900);
  assert.equal(h.layer.children[0].dataset.state, "slow");
  assert.match(h.layer.children[0].title, /900 ms/);
});

test("click feedback and tooltips follow language changes throughout the save lifecycle", () => {
  const h = effects();
  const handle = h.feedback.start(h.button, { detail: 0 });
  const popup = h.layer.children[0];
  const pendingTimer = [...h.timers.values()][0];
  h.setLanguage("es");
  assert.equal(popup.lang, "es");
  assert.match(popup.title, /Esperando guardado/);
  pendingTimer.callback();
  assert.equal(popup.children[1].textContent, "esperando");
  assert.equal(popup.animations.length, 0);
  h.setLanguage("ar");
  assert.equal(popup.dir, "rtl");
  assert.equal(popup.children[0].textContent, `+${new Intl.NumberFormat("ar").format(1)}`);
  assert.equal(popup.children[1].textContent, "قيد الانتظار");
  handle.success(80);
  assert.match(popup.title, /تم الحفظ/);
  const timerCount = h.timers.size;
  const responseCount = h.responses.length;
  const animationCount = popup.animations.length;
  h.setLanguage("de");
  assert.equal(popup.dir, "ltr");
  assert.match(popup.title, /Gespeichert/);
  assert.equal(popup.children[1].textContent, "");
  assert.match(popup.title, /80 ms/);
  assert.equal(h.timers.size, timerCount);
  assert.equal(h.responses.length, responseCount);
  assert.equal(popup.animations.length, animationCount);
});

test("failure and simulated-ping feedback use translated status text and accurate tooltips", () => {
  const h = effects();
  h.setLanguage("fr");
  for (const [uncertain, limited, expected] of [
    [false, false, "non enregistré"],
    [true, false, "non confirmé"],
    [false, true, "pause"],
  ]) {
    const handle = h.feedback.start(h.button, { detail: 0 });
    const popup = h.layer.children.at(-1);
    handle.fail(uncertain, limited);
    assert.equal(popup.children[1].textContent, expected);
    assert.equal(popup.title, expected);
  }
  const local = h.feedback.start(h.button, { detail: 0 }, true);
  const popup = h.layer.children.at(-1);
  local.success(250);
  assert.match(popup.title, /Réponse simulée/);
  assert.equal(popup.children[1].textContent, "");
  h.feedback.reset();
  h.setLanguage("ja");
  assert.equal(popup.lang, "fr"); // Removed effects no longer receive locale updates.
});
