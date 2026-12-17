"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { frontend } = require("./frontend.cjs");

// Run the shipped script with a small DOM adapter and controlled transport.
// These tests exercise request ordering and operation outcomes; browser checks
// cover real markup, input, and layout. No third-party packages are needed.
class Element {
  children = [];
  events = new Map();
  attributes = new Map();
  classes = new Set();
  hidden = false;
  value = "";
  files = [];
  text = "";
  classList = {
    toggle: (name, enabled) => (enabled ? this.classes.add(name) : this.classes.delete(name)),
  };
  set textContent(value) {
    this.text = String(value);
    this.children = [];
  }
  get textContent() {
    return this.text + this.children.map((child) => child.textContent).join(" ");
  }
  append(...children) {
    this.children.push(...children);
  }
  replaceChildren(...children) {
    this.text = "";
    this.children = children;
  }
  setAttribute(key, value) {
    this.attributes.set(key, value);
  }
  removeAttribute(key) {
    this.attributes.delete(key);
  }
  addEventListener(name, handler) {
    this.events.set(name, handler);
  }
  querySelector() {
    return (this.button ??= new Element());
  }
  querySelectorAll() {
    return [];
  }
  click() {}
  remove() {}
  close() {
    this.open = false;
    this.events.get("close")?.();
  }
  showModal() {
    this.open = true;
  }
  async submit() {
    await this.events.get("submit")({ preventDefault() {}, currentTarget: this });
  }
}

function response(data, status = 200) {
  return {
    ok: status < 400,
    status,
    headers: { get: () => null },
    json: async () => data,
    blob: async () => ({}),
  };
}

function harness(fetch) {
  const elements = new Map();
  const element = (selector) => {
    if (!elements.has(selector)) elements.set(selector, new Element());
    return elements.get(selector);
  };
  const runtime = frontend({
    console,
    URLSearchParams,
    Intl,
    AbortController,
    URL: { createObjectURL: () => "blob:fixture", revokeObjectURL() {} },
    FormData: class {
      fields = new Map();
      append(name, value) {
        this.fields.set(name, value);
      }
    },
    document: {
      documentElement: { dataset: {} },
      addEventListener() {},
      querySelector: element,
      querySelectorAll: () => [],
      createElement: () => new Element(),
      body: new Element(),
    },
    window: { setTimeout() {}, clearTimeout() {} },
    fetch: (url, options) => (url === "/api/me" ? new Promise(() => {}) : fetch(url, options)),
  });
  return { context: runtime.load("admin"), element };
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

test("adjacent 64-bit player IDs retain exact detail, activity, and archive URLs", async () => {
  const players = JSON.parse(
    '[{"id":"9007199254740992","username":"first_player"},{"id":"9007199254740993","username":"second_player"}]',
  );
  const requests = [];
  const { context, element } = harness(async (url) => {
    requests.push(url);
    if (url.startsWith("/api/admin/players?")) return response({ items: players, total: 2 });
    const player = players.find((player) => url === `/api/admin/players/${player.id}`);
    if (!player) return response({ items: [], total: 0 });
    return response({
      ...player,
      active_sessions: 1,
      counters: {
        click_count: { count: 1 },
        progress: { week_streak: 1, best_day_streak: 1, best_week_streak: 1, recent_days: 1 },
        earned_badges: ["gone-click"],
      },
    });
  });
  await context.loadPlayers();
  for (const [index, player] of players.entries()) {
    requests.length = 0;
    const button = element("#players-rows").children[index].children[0].children[0];
    await button.events.get("click")();
    assert.deepEqual(requests, [
      `/api/admin/players/${player.id}`,
      `/api/admin/activity?view=summary&page=1&user_id=${player.id}`,
      `/api/admin/players/${player.id}/entities?page=1`,
    ]);
    assert.equal(element("#detail-title").textContent, player.username);
    assert.match(element("#detail-profile").textContent, new RegExp(`Player ID ${player.id}`));
    assert.match(element("#detail-profile").textContent, /Active sessions 1/);
    assert.match(element("#detail-earned").textContent, /Gone Click/);
    assert.match(element("#detail-locked").textContent, /Sentence/);
    assert.equal(element("#detail-content").hidden, false);
  }
});

for (const [load, control, rows, initial, latest] of [
  [
    "loadPlayers",
    "#search",
    "#players-rows",
    { items: [{ id: "1", username: "old_search", clicks: 1 }], total: 1 },
    { items: [{ id: "2", username: "new_search", clicks: 2 }], total: 1 },
  ],
  [
    "filterActivity",
    "#activity-user",
    "#activity-rows",
    { items: [{ user_id: "1", username: "old_player", action: "click" }], total: 1 },
    { items: [{ user_id: "2", username: "new_player", action: "click" }], total: 1 },
  ],
]) {
  test(`${load} keeps the newest filter when responses arrive out of order`, async () => {
    const pending = [];
    const { element } = harness(() => {
      const request = deferred();
      pending.push(request);
      return request.promise;
    });
    const request = (value) => {
      element(control).value = value;
      if (load === "loadPlayers") return element("#player-search").submit();
      element("#activity-view").value = "summary";
      return element("#activity-filter").submit();
    };
    const first = request("1");
    const second = request("2");
    pending[1].resolve(response(latest));
    await second;
    const visible = element(rows).textContent;
    pending[0].resolve(response(initial));
    await first;
    assert.equal(element(rows).textContent, visible);
  });
}

test("an obsolete search failure does not become an unhandled current-page error", async () => {
  const pending = [];
  const { context } = harness(() => {
    const request = deferred();
    pending.push(request);
    return request.promise;
  });
  const first = context.loadPlayers();
  const second = context.loadPlayers();
  pending[1].resolve(response({ items: [], total: 0 }));
  await second;
  pending[0].reject(new Error("old connection failed"));
  await assert.doesNotReject(first);
});

test("the achievement filter displays the same name as the badge catalog", async () => {
  const requests = [];
  const { element } = harness(async (url) => {
    requests.push(url);
    return response({
      items: [
        {
          user_id: "9007199254740993",
          username: "milestone_player",
          action: "achievement",
          achievement_id: "live-wire",
          occurred_at: "2026-11-12T10:15:00Z",
          click_count: null,
        },
      ],
      total: 1,
    });
  });
  element("#activity-user").value = "9007199254740993";
  element("#activity-view").value = "achievements";
  await element("#activity-filter").submit();
  assert.deepEqual(requests, [
    "/api/admin/activity?view=achievements&page=1&user_id=9007199254740993",
  ]);
  assert.match(element("#activity-rows").textContent, /milestone_player Earned Reconnected/);
});

for (const status of [401, 403]) {
  test(`an obsolete ${status} search cannot deny access after a newer successful read`, async () => {
    const pending = [];
    const { context, element } = harness(() => {
      const request = deferred();
      pending.push(request);
      return request.promise;
    });
    const first = context.loadPlayers();
    const second = context.loadPlayers();
    pending[1].resolve(response({ items: [], total: 0 }));
    await second;
    pending[0].resolve(response({ error: "Administrator access required" }, status));
    await first;
    assert.equal(element("#dashboard-body").hidden, false);
  });

  test(`a current ${status} search still hides the administrator dashboard`, async () => {
    const { context, element } = harness(async () =>
      response({ error: "Administrator access required" }, status),
    );
    await assert.rejects(context.loadPlayers());
    assert.equal(element("#dashboard-body").hidden, true);
  });
}

test("admin dates agree for equivalent native timestamp formats", async () => {
  const raw = [
    "2026-10-23 00:00:00.123456789",
    "2026-10-23   00:00:00.123456789",
    "2026-10-23T0:00:00.123456789Z",
    "2026-10-23T00:00:00,123456789Z",
    "2026-10-24T01:00:00.123456789+24:60",
  ];
  const { context, element } = harness(async () =>
    response({
      items: raw.map((timestamp, index) => ({
        id: String(index + 1),
        username: `date_${index}`,
        last_clicked_at: timestamp,
      })),
      total: raw.length,
    }),
  );
  await context.loadPlayers();
  const expected = new Date("2026-10-23T00:00:00.123Z").toLocaleString();
  for (const row of element("#players-rows").children)
    assert.equal(row.children[3].textContent, expected);
});

test("a current search failure is still reported, and superseded requests are aborted", async () => {
  const pending = [];
  const { context } = harness((url, options) => {
    const request = deferred();
    pending.push({ ...request, signal: options.signal });
    return request.promise;
  });
  const first = context.loadPlayers();
  const second = context.loadPlayers();
  assert.equal(pending[0].signal.aborted, true);
  const rejected = assert.rejects(second, /Can’t reach Go Click/);
  pending[1].reject(new Error("current connection failed"));
  await rejected;
  pending[0].resolve(response({ items: [], total: 0 }));
  await first;
});

test("a successful export remains successful when the following refresh fails", async () => {
  let mutations = 0;
  const { element } = harness(async (url, options) => {
    if (options?.method === "POST") {
      mutations++;
      return response({
        users: 2,
        entities: 6,
        recovery_backup: "recovery.db",
      });
    }
    return response({ error: "Refresh unavailable" }, 503);
  });
  element("#export-password").value = "fixture-password";
  await element("#export-form").submit();
  const status = element("#export-status");
  assert.match(status.textContent, /Backup ready/);
  assert.equal(status.classes.has("notice-error"), false);
  assert.match(element("#admin-error").textContent, /completed.*refresh/i);
  assert.equal(element("#export-password").value, "");
  assert.equal(mutations, 1);
});

test("invalid successful JSON is rejected as an uncertain outcome", async () => {
  for (const body of [null, [], "invalid", 0]) {
    const { context } = harness(async () => response(body));
    await assert.rejects(
      context.request("/api/admin/overview"),
      (error) => error.uncertain === true,
    );
  }
});

test("authentication capacity rejection is a definite non-mutation", async () => {
  const { context } = harness(async () =>
    response({ error: "Busy", code: "authentication_busy" }, 503),
  );
  await assert.rejects(
    context.request("/api/admin/backups/export", { method: "POST" }),
    (error) => error.uncertain === false,
  );
});

test("native restore submits only backup credentials and shows a sign-in transition", async () => {
  const requests = [];
  const { element } = harness(async (url, options) => {
    requests.push({ url, options });
    return response({ users: 2, entities: 4, recovery_backup: "pre-restore-fixture.db" });
  });
  element("#restore-file").files = [{ size: 4096 }];
  element("#restore-password").value = "fixture-password";
  element("#restore-confirmation").value = "RESTORE";
  await element("#restore-form").submit();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "/api/admin/backups/restore");
  assert.deepEqual(Array.from(requests[0].options.body.fields.keys()), [
    "password",
    "confirmation",
    "backup",
  ]);
  assert.equal(element("#restore-password").value, "");
  assert.equal(element("#dashboard-body").hidden, true);
  assert.equal(element("#restore-success").hidden, false);
  assert.match(
    element("#restore-summary").textContent,
    /2 accounts and 4 archived entities restored/,
  );
  assert.match(element("#restore-summary").textContent, /pre-restore-fixture.db/);
});

test("oversized restore is rejected before upload without hiding the dashboard", async () => {
  let requests = 0;
  const { element } = harness(async () => {
    requests++;
    return response({});
  });
  element("#restore-file").files = [{ size: 128 * 1024 * 1024 + 1 }];
  await element("#restore-form").submit();
  assert.equal(requests, 0);
  assert.match(element("#restore-status").textContent, /Go Click SQLite backup up to 128 MiB/);
  assert.equal(element("#dashboard-body").hidden, false);
});

test("player refresh ignores unsubmitted search edits", async () => {
  const requests = [];
  const { context, element } = harness(async (url) => {
    requests.push(url);
    return response({ items: [], total: 0 });
  });
  element("#search").value = "submitted";
  await element("#player-search").submit();
  element("#search").value = "draft";
  await context.loadPlayers();
  assert.deepEqual(requests, [
    "/api/admin/players?page=1&q=submitted&sort=recent",
    "/api/admin/players?page=1&q=submitted&sort=recent",
  ]);
});

test("access denial hides refresh and clears admin error", async () => {
  const { context, element } = harness(async () => response({ error: "Expired" }, 401));
  element("#admin-error").textContent = "Previous error";
  await assert.rejects(context.loadPlayers());
  assert.equal(element("#dashboard-body").hidden, true);
  assert.equal(element("#access-error").hidden, false);
  assert.equal(element("#refresh").hidden, true);
  assert.equal(element("#admin-error").textContent, "");
});

test("post-restore 401 does not unhide access error", async () => {
  const { context, element } = harness(async (url) => {
    if (url === "/api/admin/backups/restore")
      return response({ users: 1, entities: 0, recovery_backup: "pre.db" });
    return response({ error: "Expired" }, 401);
  });
  element("#restore-file").files = [{ size: 128 }];
  element("#restore-password").value = "fixture-password";
  element("#restore-confirmation").value = "RESTORE";
  await element("#restore-form").submit();
  assert.equal(element("#restore-success").hidden, false);
  await assert.rejects(context.request("/api/admin/overview"));
  assert.equal(element("#access-error").hidden, true);
  assert.equal(element("#refresh").hidden, true);
});

test("admin 429 normalizes HTTP-date Retry-After headers", async () => {
  const future = new Date(Date.now() + 12_000).toUTCString();
  const { context } = harness(async () => ({
    ...response({ error: "Slow down" }, 429),
    headers: { get: (name) => (name === "Retry-After" ? future : null) },
  }));
  await assert.rejects(
    context.request("/api/admin/overview"),
    /^Error: Try again in \d+ seconds?\.$/,
  );
});
