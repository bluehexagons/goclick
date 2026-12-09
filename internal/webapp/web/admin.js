// Generated from frontend/*.ts by npm run build. Do not edit directly.
"use strict";
(() => {
  // frontend/focus.ts
  var root = document.documentElement;
  root.dataset.focusInput = "pointer";
  var navigationKeys = /* @__PURE__ */ new Set([
    "Tab",
    "Enter",
    " ",
    "ArrowUp",
    "ArrowDown",
    "ArrowLeft",
    "ArrowRight",
    "Home",
    "End",
    "PageUp",
    "PageDown",
    "Escape"
  ]);
  document.addEventListener(
    "keydown",
    (event) => {
      if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
      if (navigationKeys.has(event.key)) root.dataset.focusInput = "keyboard";
    },
    { capture: true }
  );
  document.addEventListener(
    "pointerdown",
    () => {
      root.dataset.focusInput = "pointer";
    },
    { capture: true, passive: true }
  );

  // frontend/interaction.ts
  document.addEventListener(
    "dragstart",
    (event) => {
      const target = event.target;
      const element = target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
      const editor = element?.closest("input, textarea, [contenteditable]");
      if (editor?.isContentEditable) return;
      if (editor?.matches("input:not([type=file]), textarea")) {
        const field = editor;
        if (!field.disabled && !field.readOnly) return;
      }
      event.preventDefault();
    },
    { capture: true }
  );
  var pressable = ".header-icon, .immersion-exit, .counter-action-button, #quick-sound-profile, .password-toggle, .achievement-filters button, .outlet-control, .plug-control";
  var pressedControls = /* @__PURE__ */ new Map();
  var contactListener = { capture: true, passive: true };
  function clearContact(event) {
    const control = pressedControls.get(event.pointerId);
    if (!control) return;
    pressedControls.delete(event.pointerId);
    for (const remaining of pressedControls.values()) {
      if (remaining === control) return;
    }
    delete control.dataset.pointerPressed;
  }
  document.addEventListener(
    "pointerdown",
    (event) => {
      if (event.pointerType !== "touch" && event.pointerType !== "pen" || event.button !== 0)
        return;
      if (!(event.target instanceof Element)) return;
      const control = event.target.closest(pressable);
      if (!control || control.matches(':disabled, [aria-disabled="true"]')) return;
      pressedControls.set(event.pointerId, control);
      control.dataset.pointerPressed = "";
    },
    contactListener
  );
  document.addEventListener(
    "pointermove",
    (event) => {
      const control = pressedControls.get(event.pointerId);
      if (control && !control.contains(document.elementFromPoint(event.clientX, event.clientY)))
        clearContact(event);
    },
    contactListener
  );
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"])
    document.addEventListener(type, clearContact, contactListener);

  // frontend/dom.ts
  function required(selector, root2 = document) {
    const element = root2.querySelector(selector);
    if (!element) throw new Error(`Required element missing: ${selector}`);
    return element;
  }
  function message(error) {
    return error instanceof Error ? error.message : "Something went wrong. Try again.";
  }
  function isRecord(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  // frontend/http.ts
  var RequestError = class extends Error {
    status = 0;
    uncertain = false;
    retryAfter = null;
    code;
  };
  function requestError(error) {
    return error instanceof RequestError ? error : new RequestError(message(error));
  }
  var sessionLock = "goclick.session";
  var cookieMutations = /* @__PURE__ */ new Set([
    "/api/auth/login",
    "/api/auth/signup",
    "/api/auth/logout",
    "/api/auth/renew",
    "/api/admin/backups/restore"
  ]);
  var renewedExpiries = /* @__PURE__ */ new Map();
  var pendingRenewals = /* @__PURE__ */ new Set();
  function sessionLocks() {
    return typeof navigator === "undefined" ? void 0 : navigator.locks;
  }
  async function request(url, options = {}, binary = false) {
    const { timeoutMilliseconds = 3e4, signal, ...init } = options;
    const controller = new AbortController();
    const abort = () => controller.abort(signal?.reason);
    if (signal?.aborted) abort();
    else signal?.addEventListener("abort", abort, { once: true });
    let timedOut = false;
    const timer = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMilliseconds);
    let dispatched = false;
    try {
      const send = () => {
        dispatched = true;
        return readResponse(url, { ...init, signal: controller.signal }, binary);
      };
      const locks = sessionLocks();
      return locks && cookieMutations.has(url) ? await locks.request(sessionLock, { signal: controller.signal }, send) : await send();
    } catch (caught) {
      if (timedOut) {
        const cause = requestError(caught);
        const error = new RequestError("The server took too long to respond. Check your connection.");
        error.status = cause.status;
        error.code = cause.code;
        error.retryAfter = cause.retryAfter;
        error.uncertain = dispatched && (cause.status < 400 || cause.uncertain);
        throw error;
      }
      if (!dispatched) throw new RequestError("Request was cancelled before it was sent.");
      throw caught;
    } finally {
      window.clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  }
  function renewSession(url, response) {
    if (cookieMutations.has(url) || !sessionLocks()) return;
    const user = response.headers?.get("X-GoClick-User-ID");
    const expires = response.headers?.get("X-GoClick-Session-Expires");
    if (!user || !expires || !/^[1-9]\d*$/.test(user) || !/^\d+$/.test(expires)) return;
    const key = `${user}:${expires}`;
    if (renewedExpiries.get(user) === expires || pendingRenewals.has(key)) return;
    pendingRenewals.add(key);
    void request("/api/auth/renew", {
      method: "POST",
      headers: { "X-GoClick-User-ID": user },
      timeoutMilliseconds: 5e3
    }).then(() => renewedExpiries.set(user, expires)).catch(() => {
    }).finally(() => pendingRenewals.delete(key));
  }
  async function readResponse(url, options, binary) {
    let response;
    try {
      response = await fetch(url, { credentials: "same-origin", ...options });
    } catch {
      const error = new RequestError("Can\u2019t reach Go Click. Check your connection and try again.");
      error.uncertain = true;
      throw error;
    }
    let data;
    try {
      if (response.ok && binary) {
        const blob = await response.blob();
        renewSession(url, response);
        return blob;
      }
      data = await response.json();
      if (!isRecord(data)) throw new TypeError("Expected a JSON object");
    } catch {
      if (response.ok) {
        const error = new RequestError("Couldn\u2019t read the server\u2019s response.");
        error.status = response.status;
        error.uncertain = true;
        throw error;
      }
      data = {};
    }
    if (!isRecord(data)) throw new TypeError("Expected a JSON object");
    if (!response.ok) {
      const text = Array.isArray(data.errors) && data.errors.every((item) => typeof item === "string") ? data.errors.join(". ") : typeof data.error === "string" ? data.error : "Request failed. Try again.";
      const error = new RequestError(text);
      error.status = response.status;
      error.code = typeof data.code === "string" ? data.code : void 0;
      error.retryAfter = response.headers.get("Retry-After");
      error.uncertain = response.status >= 500 && error.code !== "authentication_busy";
      throw error;
    }
    renewSession(url, response);
    return data;
  }
  function jsonOptions(body) {
    return {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    };
  }

  // frontend/timestamp.ts
  function parseStoredTimestamp(value) {
    const parts = value.match(
      /^(?<day>\d{4}-\d{2}-\d{2})(?<separator>T| +)(?<hour>\d{1,2}):(?<minute>\d{2}):(?<second>\d{2})(?:[.,](?<fraction>\d+))?(?<zone>Z|[+-]\d{2}:\d{2})?$/
    )?.groups;
    if (!parts || parts.separator === "T" !== Boolean(parts.zone)) return /* @__PURE__ */ new Date(NaN);
    const normalized = `${parts.day}T${parts.hour?.padStart(2, "0")}:${parts.minute}:${parts.second}.${(parts.fraction ?? "").padEnd(3, "0").slice(0, 3)}Z`;
    const instant = new Date(normalized);
    if (Number.isNaN(instant.getTime()) || instant.toISOString() !== normalized) return /* @__PURE__ */ new Date(NaN);
    let offset = 0;
    if (parts.zone && parts.zone !== "Z") {
      const hours = Number(parts.zone.slice(1, 3));
      const minutes = Number(parts.zone.slice(4, 6));
      if (hours > 24 || minutes > 60) return /* @__PURE__ */ new Date(NaN);
      offset = (hours * 60 + minutes) * 6e4 * (parts.zone[0] === "+" ? 1 : -1);
    }
    return new Date(instant.getTime() - offset);
  }

  // frontend/achievement-messages.ts
  var englishBadgeRequirements = {
    soundCheckGoal: "Save a click with each of {count} different sound profiles.",
    chickenDinnerGoal: "Score {count} in Fortnight activity by saving a click on each of 14 consecutive UTC days.",
    firstClick: "Save your first click.",
    clickMilestone: "{count} clicks in total.",
    consecutiveDays: "{duration} in a row (UTC). Click at least once each day.",
    consecutiveWeeks: "{duration} in a row (UTC). Click at least once each week.",
    dayClickGoal: "{count} clicks in one UTC day.",
    weekClickGoal: "{count} clicks in one UTC week (Monday\u2013Sunday).",
    monthClickGoal: "{count} clicks in one UTC calendar month.",
    distinctHoursGoal: "Click in {count} different UTC hours on the same day.",
    distinctDaysGoal: "Click on {count} different UTC days. Gaps are allowed.",
    distinctMonthsGoal: "Click in {count} different UTC calendar months. Gaps are allowed.",
    otherAchievementsGoal: "Earn {count} other achievements.",
    reconnectPlugGoal: "Pull the button away in different directions until the plug comes free, then guide it back into a socket.",
    slackCordGoal: "With the plug disconnected, tap it to slacken the cord, then save a click.",
    resetOutletGoal: "Use TEST on the outlet, then use RESET. Keyboard players can Tab from Click to the outlet.",
    reboundGoal: "Pull the button at least a quarter of its width (and at least 48 px), then release to save a click with the plug still seated. The button must spring back.",
    holdThatThoughtGoal: "When the button shows a surprise translation, hold it for two seconds, then release to save a click.",
    offGridGoal: "Save a click while the plug is disconnected.",
    parallelOutletGoal: "Reconnect the plug to each of the outlet\u2019s two sockets."
  };

  // frontend/types.ts
  var buttonAchievementBits = {
    reconnect: 1,
    slackClick: 2,
    reset: 4,
    rebound: 8,
    holdThatThought: 16,
    offGrid: 32,
    topSocket: 64,
    bottomSocket: 128
  };
  var buttonAchievementMask = buttonAchievementBits.reconnect | buttonAchievementBits.slackClick | buttonAchievementBits.reset | buttonAchievementBits.rebound | buttonAchievementBits.holdThatThought | buttonAchievementBits.offGrid | buttonAchievementBits.topSocket | buttonAchievementBits.bottomSocket;

  // frontend/progress.ts
  var fortnight = 14;
  var fortnightMask = (1 << fortnight) - 1;
  var dayMilliseconds = 864e5;
  var emptyProgress = {
    recent_days: 0,
    week_streak: 0,
    best_day_streak: 0,
    best_week_streak: 0
  };
  function utcDay(time) {
    return Math.floor(time / dayMilliseconds);
  }
  function utcWeek(day) {
    return Math.floor((day + 3) / 7);
  }
  function sameUtcMonth(first, second) {
    return first.getUTCFullYear() === second.getUTCFullYear() && first.getUTCMonth() === second.getUTCMonth();
  }
  function fortnightActivity(mask) {
    let days = 0;
    let consecutivePairs = 0;
    for (let bits = mask; bits; bits >>>= 1) {
      days += bits & 1;
      consecutivePairs += bits & bits >>> 1 & 1;
    }
    const score = Math.round(
      100 * (5 * days + 2 * consecutivePairs) / (5 * fortnight + 2 * (fortnight - 1))
    );
    return { days, score };
  }
  var century = 1;
  var fourDigits = 2;
  var fiveGrand = 4;
  var threeVisits = 8;
  var calendarBadgeTargets = {
    day_clicks: 100,
    week_clicks: 1e3,
    month_clicks: 5e3,
    active_days: 10,
    active_months: 3
  };
  var distinctHoursTarget = 3;
  function countSetBits(mask) {
    let count = 0;
    for (let bits = mask; bits; bits &= bits - 1) count++;
    return count;
  }
  var emptyClickAchievements = {
    day_clicks: 0,
    week_clicks: 0,
    month_clicks: 0,
    hours: 0,
    active_days: 0,
    active_months: 0,
    earned: 0
  };

  // frontend/achievements.ts
  var translatedRequirements = /* @__PURE__ */ new Map();
  function requirement(goal, target, language, messages) {
    const key = `${language}:${goal}:${target}`;
    const cached = translatedRequirements.get(key);
    if (cached !== void 0) return cached;
    let description;
    if (goal === "firstClick") description = messages[goal];
    else if (goal === "dayStreak" || goal === "weekStreak") {
      const duration = new Intl.NumberFormat(language, {
        style: "unit",
        unit: goal === "dayStreak" ? "day" : "week",
        unitDisplay: "long"
      }).format(target);
      description = messages[goal === "dayStreak" ? "consecutiveDays" : "consecutiveWeeks"].replace(
        "{duration}",
        duration
      );
    } else {
      description = messages[goal].replace("{count}", new Intl.NumberFormat(language).format(target));
    }
    translatedRequirements.set(key, description);
    return description;
  }
  function badgesFor(data, progress, local, language = "en", messages = englishBadgeRequirements) {
    const accountBadges = new Set(data.earned_badges);
    const clicks = data.click_count?.count ?? 0;
    const calendar = data.achievements ?? emptyClickAchievements;
    const last = Date.parse(data.click_count?.modified_time ?? "");
    const now = Date.now();
    const sameDay = utcDay(last) === utcDay(now);
    const sameWeek = utcWeek(utcDay(last)) === utcWeek(utcDay(now));
    const sameMonth = sameUtcMonth(new Date(last), new Date(now));
    const hours = sameDay ? countSetBits(calendar.hours) : 0;
    function badge(id, icon, name, hint, goal, current, target, earnedOffline = current >= target, earnedOnline = accountBadges.has(id)) {
      const earned2 = local ? earnedOffline : earnedOnline;
      return {
        id,
        icon,
        name,
        hint,
        description: requirement(goal, target, language, messages),
        earned: earned2,
        meter: { count: earned2 ? target : Math.min(target, current), total: target }
      };
    }
    const badges = [
      badge("gone-click", "medal", "Gone Click", "Early progress.", "firstClick", clicks, 1),
      badge("sentence", "clicks", "Sentence", "Click total.", "clickMilestone", clicks, 25),
      badge("paragraph", "clicks", "Paragraph", "Click total.", "clickMilestone", clicks, 100),
      badge("essay", "clicks", "Essay", "Click total.", "clickMilestone", clicks, 500),
      badge(
        "clicks-for-days",
        "calendar",
        "Clicks for Days",
        "Daily activity.",
        "dayStreak",
        progress.best_day_streak,
        3
      ),
      badge(
        "one-week-streak",
        "calendar",
        "One-Week Streak",
        "Daily activity.",
        "dayStreak",
        progress.best_day_streak,
        7
      ),
      badge(
        "good-to-see-you-again",
        "calendar",
        "Good to See You Again",
        "Weekly activity.",
        "weekStreak",
        progress.best_week_streak,
        2
      ),
      badge(
        "double-fortnight",
        "calendar",
        "Double Fortnight",
        "Weekly activity.",
        "weekStreak",
        progress.best_week_streak,
        4
      ),
      badge(
        "busy-day",
        "pace",
        "Busy Day",
        "Click volume.",
        "dayClickGoal",
        sameDay ? calendar.day_clicks : 0,
        calendarBadgeTargets.day_clicks,
        Boolean(calendar.earned & century)
      ),
      badge(
        "brisk-pace",
        "pace",
        "Brisk Pace",
        "Click volume.",
        "weekClickGoal",
        sameWeek ? calendar.week_clicks : 0,
        calendarBadgeTargets.week_clicks,
        Boolean(calendar.earned & fourDigits)
      ),
      badge(
        "high-score",
        "pace",
        "High Score",
        "Click volume.",
        "monthClickGoal",
        sameMonth ? calendar.month_clicks : 0,
        calendarBadgeTargets.month_clicks,
        Boolean(calendar.earned & fiveGrand)
      ),
      badge(
        "three-visits",
        "pace",
        "Three Visits",
        "Play timing.",
        "distinctHoursGoal",
        hours,
        distinctHoursTarget,
        Boolean(calendar.earned & threeVisits)
      ),
      badge(
        "returning-clicker",
        "calendar",
        "Returning Clicker",
        "Play history.",
        "distinctDaysGoal",
        calendar.active_days,
        calendarBadgeTargets.active_days
      ),
      badge(
        "welcome-back",
        "calendar",
        "Welcome Back",
        "Long-term activity.",
        "distinctMonthsGoal",
        calendar.active_months,
        calendarBadgeTargets.active_months
      ),
      badge(
        "chicken-dinner",
        "calendar",
        "Chicken Dinner",
        "Fortnight activity.",
        "chickenDinnerGoal",
        fortnightActivity(progress.recent_days).score,
        100,
        progress.best_day_streak >= fortnight
      )
    ];
    for (const [bit, id, name, hint, goal] of [
      [
        buttonAchievementBits.reconnect,
        "live-wire",
        "Reconnected",
        "Plug behavior.",
        "reconnectPlugGoal"
      ],
      [
        buttonAchievementBits.slackClick,
        "hanging-loose",
        "Slacking Off",
        "Cord behavior.",
        "slackCordGoal"
      ],
      [
        buttonAchievementBits.reset,
        "circuit-breaker",
        "Circuit Breaker",
        "Outlet controls.",
        "resetOutletGoal"
      ],
      [buttonAchievementBits.rebound, "rebound", "Rebound", "Button movement.", "reboundGoal"],
      [
        buttonAchievementBits.holdThatThought,
        "hold-that-thought",
        "Hold that Thought",
        "Button appearance.",
        "holdThatThoughtGoal"
      ],
      [buttonAchievementBits.offGrid, "off-grid", "Off-Grid", "Power state.", "offGridGoal"]
    ]) {
      const earned2 = Boolean((data.button_achievements ?? 0) & bit);
      badges.push(badge(id, "hardware", name, hint, goal, Number(earned2), 1, earned2, earned2));
    }
    const sockets = countSetBits(
      (data.button_achievements ?? 0) & (buttonAchievementBits.topSocket | buttonAchievementBits.bottomSocket)
    );
    badges.push(
      badge(
        "parallel-outlet",
        "hardware",
        "Parallel Outlet",
        "Outlet setup.",
        "parallelOutletGoal",
        sockets,
        2,
        sockets === 2,
        sockets === 2
      ),
      badge(
        "sound-check",
        "hardware",
        "Sound Check",
        "Sound profiles.",
        "soundCheckGoal",
        countSetBits(data.sound_profiles ?? 0),
        5
      )
    );
    const earned = badges.filter((entry) => entry.earned).length;
    badges.push(
      badge(
        "recursion",
        "medal",
        "Recursion",
        "Achievement progress.",
        "otherAchievementsGoal",
        earned,
        10,
        earned >= 10,
        earned >= 10 || accountBadges.has("recursion")
      )
    );
    return badges;
  }

  // frontend/admin.ts
  var number = (value) => new Intl.NumberFormat().format(value ?? 0);
  var date = (value) => value ? parseStoredTimestamp(value).toLocaleString() : "\u2014";
  function bytes(value) {
    if (!Number.isFinite(value) || value < 0) return "Unavailable";
    const units = ["B", "KiB", "MiB", "GiB", "TiB"];
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
      value /= 1024;
      unit++;
    }
    return `${new Intl.NumberFormat(void 0, { maximumFractionDigits: unit ? 1 : 0 }).format(value)} ${units[unit]}`;
  }
  var actionName = {
    signup: "Created account",
    sign_in: "Signed in",
    sign_out: "Signed out",
    click: "Saved a click",
    admin_granted: "Admin access granted",
    admin_revoked: "Admin access revoked",
    backup_export: "Backup exported",
    backup_restore: "Backup restored",
    rails_import: "Rails players imported",
    password_set: "Password set by operator"
  };
  var activityHints = {
    summary: "One click summary per player and UTC day, plus account events and unlocks from the same seven days.",
    accounts: "Recorded signups, sign-ins, and sign-outs across all dates.",
    achievements: "Recorded achievement unlocks across all dates.",
    raw: "Recorded account events, individual clicks, and achievement unlocks across all dates."
  };
  var emptyActivity = {
    summary: "No activity recorded in the last seven UTC days.",
    accounts: "No recorded account events.",
    achievements: "No achievement unlocks recorded. Earlier unlocks may appear in player details.",
    raw: "No recorded activity yet."
  };
  var badgeNames = new Map(badgesFor({}, emptyProgress, false).map(({ id, name }) => [id, name]));
  var tab = "overview";
  var playersPage = 1;
  var activityPage = 1;
  var auditPage = 1;
  var detailActivityPage = 1;
  var detailEntityPage = 1;
  var selectedPlayer = null;
  var activityFilter = { view: "summary", userID: "" };
  var detailGeneration = 0;
  var restoring = false;
  var pendingReads = /* @__PURE__ */ new Map();
  function node(tag, className = "", text = "") {
    const element = document.createElement(tag);
    element.className = className;
    element.textContent = text;
    return element;
  }
  function activityIcon(action) {
    const names = {
      click: "click",
      sign_in: "key",
      sign_out: "logout",
      signup: "players"
    };
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg"), use = document.createElementNS("http://www.w3.org/2000/svg", "use");
    svg.setAttribute("class", "icon");
    svg.setAttribute("viewBox", action === "achievement" ? "0 0 48 48" : "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    use.setAttribute(
      "href",
      action === "achievement" ? "/achievement-icons.svg#medal" : `/icons.svg#${names[action] || "activity"}`
    );
    svg.append(use);
    return svg;
  }
  function notice(selector, text, error = false) {
    const element = required(selector);
    element.textContent = text;
    element.hidden = !text;
    element.classList.toggle("notice-error", error);
  }
  function denyAccess() {
    required("#dashboard-body").hidden = true;
    required("#access-error").hidden = false;
    required("#player-dialog").close();
  }
  async function request2(url, options = {}, binary = false) {
    try {
      return binary ? await request(url, options, true) : await request(url, options);
    } catch (caught) {
      const error = requestError(caught);
      if (!options.signal?.aborted && (error.status === 401 || error.status === 403 && error.message === "Administrator access required"))
        denyAccess();
      if (error.status === 429 && error.retryAfter)
        error.message = `Try again in ${error.retryAfter} seconds.`;
      throw error;
    }
  }
  async function latestRead(key, url) {
    pendingReads.get(key)?.abort();
    const controller = new AbortController();
    pendingReads.set(key, controller);
    try {
      const data = await request2(url, { signal: controller.signal });
      return pendingReads.get(key) === controller ? data : null;
    } catch (caught) {
      const error = requestError(caught);
      if (pendingReads.get(key) === controller) throw error;
      return null;
    } finally {
      if (pendingReads.get(key) === controller) pendingReads.delete(key);
    }
  }
  function playerButton(player) {
    const button = node("button", "text-button", player.username);
    button.type = "button";
    button.addEventListener("click", () => openPlayer(player.id));
    return button;
  }
  function emptyRow(body, columns, message2) {
    const row = node("tr");
    const cell2 = node("td", "empty", message2);
    cell2.colSpan = columns;
    row.append(cell2);
    body.append(row);
  }
  function cell(row, value, secondary) {
    const td = node("td", "", value);
    if (secondary) td.append(node("span", "secondary", secondary));
    row.append(td);
    return td;
  }
  function pager(selector, page, total, onPage, onError = report) {
    const element = required(selector);
    const focused = Array.from(element.children).findIndex(
      (child) => child === document.activeElement
    );
    const summary = node(
      "span",
      "",
      `${number(total)} record${total === 1 ? "" : "s"} \xB7 Page ${page} of ${Math.max(1, Math.ceil(total / 25))}`
    );
    const buttons = [];
    for (const [label, next, disabled] of [
      ["Previous", page - 1, page <= 1],
      ["Next", page + 1, page * 25 >= total]
    ]) {
      const button = node("button", "button button-quiet", label);
      button.type = "button";
      button.disabled = disabled;
      button.addEventListener("click", () => onPage(next).catch(onError));
      buttons.push(button);
    }
    element.replaceChildren(summary, ...buttons);
    if (focused > 0) {
      const target = buttons[focused - 1];
      const available = target && !target.disabled ? target : buttons.find((button) => !button.disabled);
      if (available) available.focus();
      else {
        summary.tabIndex = -1;
        summary.focus();
      }
    }
  }
  function report(error) {
    notice("#admin-error", requestError(error).message, true);
  }
  function reportDetail(selector, generation, error) {
    if (generation === detailGeneration) notice(selector, requestError(error).message, true);
  }
  function activityLabel(event) {
    if (event.achievement_id)
      return `Earned ${badgeNames.get(event.achievement_id) ?? event.achievement_id}`;
    if (event.clicks) return `${number(event.clicks)} ${event.clicks === 1 ? "click" : "clicks"}`;
    return actionName[event.action] || event.action;
  }
  function activityURL(view, userID, page, limit) {
    const query = new URLSearchParams({ view, page: String(page) });
    if (userID) query.set("user_id", userID);
    if (limit) query.set("limit", String(limit));
    return `/api/admin/activity?${query}`;
  }
  async function loadOverview() {
    const [stats, recent] = await Promise.all([
      request2("/api/admin/overview"),
      request2(activityURL("summary", "", 1, 6))
    ]);
    required("#metric-players").textContent = number(stats.players);
    required("#metric-admins").textContent = `${number(stats.admins)} administrator${stats.admins === 1 ? "" : "s"}`;
    required("#metric-clicks").textContent = number(stats.clicks);
    required("#metric-active").textContent = number(stats.active_players_24h);
    required("#metric-today").textContent = number(stats.clicks_24h);
    required("#metric-sessions").textContent = `${number(stats.active_sessions)} active sessions`;
    const chart = required("#daily-chart");
    chart.replaceChildren();
    const max = Math.max(1, ...stats.daily_clicks.map((day) => day.clicks));
    for (const day of stats.daily_clicks) {
      const column = node("div", "chart-column");
      column.setAttribute("aria-label", `${day.date}: ${number(day.clicks)} clicks`);
      const track = node("div", "chart-track");
      const bar = node("div", "chart-bar");
      bar.style.height = `${day.clicks / max * 100}%`;
      if (day.clicks > 0) bar.style.minHeight = "3px";
      track.append(bar);
      column.append(
        node("span", "chart-value", number(day.clicks)),
        track,
        node("span", "chart-date", day.date.slice(5))
      );
      chart.append(column);
    }
    const feed = required("#recent-activity");
    feed.replaceChildren();
    if (!recent.items.length) feed.append(node("p", "muted", emptyActivity.summary));
    for (const event of recent.items) {
      const item = node("div", "activity-item");
      const who = node("div", "activity-who");
      const symbol = node("span", "event-symbol");
      symbol.append(activityIcon(event.action));
      const identity = node("div");
      identity.append(
        playerButton({ id: event.user_id, username: event.username }),
        node("div", "activity-action", activityLabel(event))
      );
      who.append(symbol, identity);
      item.append(who, node("span", "muted", date(event.occurred_at)));
      feed.append(item);
    }
  }
  async function loadPlayers() {
    const page = playersPage, query = new URLSearchParams({
      page: String(page),
      q: required("#search").value.trim(),
      sort: required("#sort").value
    });
    const data = await latestRead("players", `/api/admin/players?${query}`);
    if (!data) return;
    const body = required("#players-rows");
    body.replaceChildren();
    if (!data.items.length) emptyRow(body, 6, "No players match this search.");
    for (const player of data.items) {
      const row = node("tr");
      const identity = cell(row, "");
      identity.append(playerButton(player));
      if (player.admin) identity.append(node("span", "pill", "ADMIN"));
      identity.append(node("span", "secondary", player.email || `Player #${player.id}`));
      cell(row, number(player.clicks));
      cell(
        row,
        `${number(player.day_streak)} / ${number(player.month_streak)} / ${number(player.year_streak)}`
      );
      cell(row, date(player.last_clicked_at));
      cell(row, date(player.last_sign_in_at));
      cell(row, date(player.created_at));
      body.append(row);
    }
    pager("#players-pager", page, data.total, async (page2) => {
      playersPage = page2;
      await loadPlayers();
    });
  }
  function activityRows(selector, items, includePlayer, view) {
    const body = required(selector);
    body.replaceChildren();
    if (!items.length) emptyRow(body, includePlayer ? 4 : 3, emptyActivity[view]);
    for (const event of items) {
      const row = node("tr");
      if (includePlayer)
        cell(row, "").append(playerButton({ id: event.user_id, username: event.username }));
      const day = event.clicks ? `${parseStoredTimestamp(event.occurred_at).toISOString().slice(0, 10)} UTC` : void 0;
      cell(row, activityLabel(event), day);
      cell(row, event.click_count == null ? "\u2014" : number(event.click_count));
      cell(row, date(event.occurred_at));
      body.append(row);
    }
  }
  async function loadActivity() {
    const page = activityPage;
    const { view, userID } = activityFilter;
    const data = await latestRead("activity", activityURL(view, userID, page));
    if (!data) return;
    required("#activity-hint").textContent = activityHints[view];
    activityRows("#activity-rows", data.items, true, view);
    pager("#activity-pager", page, data.total, async (page2) => {
      activityPage = page2;
      await loadActivity();
    });
  }
  async function loadAudit() {
    const page = auditPage, data = await latestRead("audit", `/api/admin/audit?page=${page}`);
    if (!data) return;
    const body = required("#audit-rows");
    body.replaceChildren();
    if (!data.items.length) emptyRow(body, 4, "No administrative activity yet.");
    for (const event of data.items) {
      const row = node("tr");
      cell(row, event.actor_username);
      cell(row, actionName[event.action] || event.action);
      cell(row, event.result);
      cell(row, date(event.occurred_at));
      body.append(row);
    }
    pager("#audit-pager", page, data.total, async (page2) => {
      auditPage = page2;
      await loadAudit();
    });
  }
  async function loadStorage() {
    const data = await request2("/api/admin/storage"), snapshots = data.recovery_snapshots;
    required("#storage-database").textContent = bytes(data.database_bytes);
    required("#storage-reusable").textContent = `${bytes(data.reusable_bytes)} reusable pages`;
    required("#storage-activity").textContent = number(data.activity_records);
    required("#storage-oldest-activity").textContent = data.oldest_activity_at ? `Since ${date(data.oldest_activity_at)}` : "No recorded activity";
    required("#storage-audit").textContent = number(data.audit_records);
    required("#storage-snapshots").textContent = snapshots ? `${number(snapshots.count)} \xB7 ${bytes(snapshots.bytes)}` : "Unavailable";
    required("#storage-snapshot-detail").textContent = !snapshots ? "Couldn\u2019t read the recovery directory." : snapshots.oldest_at ? `Oldest ${date(snapshots.oldest_at)}` : "No local recovery snapshots";
    const warnings = [];
    if (!snapshots)
      warnings.push(
        "Recovery snapshot usage could not be measured. Check the server log and directory access."
      );
    if (snapshots?.oversized)
      warnings.push(
        `${number(snapshots.oversized)} local recovery snapshot${snapshots.oversized === 1 ? " exceeds" : "s exceed"} the ${bytes(data.restore_limit_bytes)} panel upload limit. Use host-side recovery for those files.`
      );
    if (data.database_bytes >= data.restore_limit_bytes * 0.8)
      warnings.push(
        `Database allocation is approaching or above the ${bytes(data.restore_limit_bytes)} panel restore limit. Check the actual exported file size; larger snapshots require host-side recovery.`
      );
    notice("#storage-warning", warnings.join(" "));
  }
  async function loadBackups() {
    await Promise.all([loadStorage(), loadAudit()]);
  }
  async function refreshAfterOperation() {
    try {
      await loadBackups();
    } catch (caught) {
      const error = requestError(caught);
      notice(
        "#admin-error",
        `Operation completed, but the dashboard could not refresh. ${error.message}`,
        true
      );
    }
  }
  async function refresh() {
    if (restoring) return;
    notice("#admin-error", "");
    required("#refresh").disabled = true;
    required("#refresh").textContent = "Refreshing\u2026";
    try {
      await {
        overview: loadOverview,
        players: loadPlayers,
        activity: loadActivity,
        backups: loadBackups
      }[tab]();
      required("#updated-at").textContent = `Updated ${(/* @__PURE__ */ new Date()).toLocaleTimeString()}`;
    } catch (caught) {
      const error = requestError(caught);
      report(error);
    } finally {
      required("#refresh").disabled = false;
      required("#refresh").textContent = "Refresh data";
    }
  }
  function selectTab(next) {
    if (restoring) return;
    tab = next;
    for (const button of document.querySelectorAll("[data-tab]")) {
      if (button.dataset.tab === tab) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    }
    for (const panel of document.querySelectorAll(".admin-panel"))
      panel.hidden = panel.id !== `${tab}-panel`;
    refresh();
  }
  async function detailActivity(generation) {
    if (generation !== detailGeneration || !selectedPlayer) return;
    notice("#detail-activity-error", "");
    const page = detailActivityPage;
    const view = required("#detail-activity-view").value;
    const data = await latestRead(
      "detail-activity",
      activityURL(view, selectedPlayer, page)
    );
    if (!data || generation !== detailGeneration) return;
    required("#detail-activity-hint").textContent = activityHints[view];
    activityRows("#detail-activity", data.items, false, view);
    pager(
      "#detail-activity-pager",
      page,
      data.total,
      async (page2) => {
        detailActivityPage = page2;
        await detailActivity(generation);
      },
      (error) => reportDetail("#detail-activity-error", generation, error)
    );
  }
  async function detailEntities(generation) {
    if (generation !== detailGeneration || !selectedPlayer) return;
    notice("#detail-entities-error", "");
    const page = detailEntityPage, data = await latestRead(
      "detail-entities",
      `/api/admin/players/${selectedPlayer}/entities?page=${page}`
    );
    if (!data || generation !== detailGeneration) return;
    const body = required("#detail-entities");
    body.replaceChildren();
    if (!data.items.length) emptyRow(body, 4, "No archived Rails entities for this player.");
    for (const entity of data.items) {
      const row = node("tr");
      cell(
        row,
        entity.kind ?? "(null kind)",
        `Entity #${entity.id} \xB7 ${entity.source === "json" ? "JSON" : "SQLite"}`
      );
      cell(row, entity.count == null ? "null" : number(entity.count));
      cell(row, date(entity.created_time), `Record: ${date(entity.created_at)}`);
      cell(row, date(entity.modified_time), `Record: ${date(entity.updated_at)}`);
      body.append(row);
    }
    pager(
      "#detail-entities-pager",
      page,
      data.total,
      async (page2) => {
        detailEntityPage = page2;
        await detailEntities(generation);
      },
      (error) => reportDetail("#detail-entities-error", generation, error)
    );
  }
  function achievementItem(badge) {
    const item = node("li", "detail-achievement");
    item.append(node("strong", "", badge.name), node("span", "muted", badge.description));
    if (!badge.earned) {
      const meter = node("progress");
      meter.max = badge.meter.total;
      meter.value = badge.meter.count;
      meter.setAttribute("aria-label", badge.name);
      item.append(meter, node("small", "muted", `${number(meter.value)} / ${number(meter.max)}`));
    }
    return item;
  }
  function renderPlayerAchievements({ counters }) {
    const badges = badgesFor(counters, counters.progress, false);
    const earned = badges.filter((badge) => badge.earned);
    const locked = badges.filter((badge) => !badge.earned);
    required("#detail-achievement-count").textContent = `${earned.length} of ${badges.length} earned`;
    required("#detail-earned").replaceChildren(...earned.map(achievementItem));
    required("#detail-no-achievements").hidden = earned.length > 0;
    const remaining = required("#detail-remaining");
    remaining.open = false;
    remaining.hidden = locked.length === 0;
    required("#detail-locked-count").textContent = `Locked achievements (${locked.length})`;
    required("#detail-locked").replaceChildren(...locked.map(achievementItem));
  }
  async function openPlayer(id) {
    selectedPlayer = id;
    detailActivityPage = detailEntityPage = 1;
    required("#detail-activity-view").value = "summary";
    required("#detail-activity-hint").textContent = activityHints.summary;
    const generation = ++detailGeneration;
    required("#detail-title").textContent = "Loading player\u2026";
    required("#detail-content").hidden = true;
    notice("#detail-error", "");
    if (!required("#player-dialog").open)
      required("#player-dialog").showModal();
    try {
      const player = await latestRead(
        "detail-profile",
        `/api/admin/players/${id}`
      );
      if (!player || generation !== detailGeneration) return;
      required("#detail-title").textContent = player.username;
      const profile = required("#detail-profile");
      profile.replaceChildren();
      for (const [label, value] of [
        ["Player ID", player.id],
        ["Email", player.email || "Not provided"],
        ["Role", player.admin ? "Administrator" : "Player"],
        ["Joined", date(player.created_at)],
        ["Updated", date(player.updated_at)],
        ["All-time clicks", number(player.clicks)],
        [
          "Day / month / year streak",
          `${player.day_streak} / ${player.month_streak} / ${player.year_streak}`
        ],
        ["Last click", date(player.last_clicked_at)],
        ["Last recorded sign-in", date(player.last_sign_in_at)],
        ["Active sessions", number(player.active_sessions)],
        ["Week streak at last click", number(player.counters.progress.week_streak)],
        [
          "Best day / week streaks",
          `${number(player.counters.progress.best_day_streak)} / ${number(player.counters.progress.best_week_streak)}`
        ]
      ]) {
        const entry = node("div");
        entry.append(node("dt", "", label), node("dd", "", String(value)));
        profile.append(entry);
      }
      renderPlayerAchievements(player);
      for (const [selector, columns] of [
        ["#detail-activity", 3],
        ["#detail-entities", 4]
      ]) {
        const body = required(selector);
        body.replaceChildren();
        emptyRow(body, columns, "Loading\u2026");
      }
      required("#detail-activity-pager").replaceChildren();
      required("#detail-entities-pager").replaceChildren();
      required("#detail-content").hidden = false;
      await Promise.all(
        [
          [detailActivity, "#detail-activity", 3, "Activity"],
          [detailEntities, "#detail-entities", 4, "Rails archive"]
        ].map(async ([load, selector, columns, label]) => {
          try {
            await load(generation);
          } catch (caught) {
            if (generation !== detailGeneration) return;
            const body = required(selector);
            body.replaceChildren();
            emptyRow(body, columns, `${label} could not load. ${requestError(caught).message}`);
          }
        })
      );
    } catch (caught) {
      const error = requestError(caught);
      if (generation === detailGeneration) notice("#detail-error", error.message, true);
    }
  }
  function busy(form, state, label) {
    const button = required("button[type=submit]", form);
    button.disabled = state;
    button.textContent = label;
    form.setAttribute("aria-busy", String(state));
  }
  required("#export-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (restoring) return;
    const form = event.currentTarget;
    busy(form, true, "Preparing backup\u2026");
    notice("#export-status", "Creating a consistent snapshot\u2026");
    const password = required("#export-password").value;
    required("#export-password").value = "";
    try {
      const blob = await request2(
        "/api/admin/backups/export",
        {
          ...jsonOptions({ password }),
          timeoutMilliseconds: 15e4
        },
        true
      );
      const url = URL.createObjectURL(blob);
      const link = node("a");
      link.href = url;
      link.download = `goclick-${(/* @__PURE__ */ new Date()).toISOString().replace(/[:.]/g, "-")}.db`;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 6e4);
      notice("#export-status", "Backup ready. Keep this file in a private recovery location.");
      await refreshAfterOperation();
    } catch (caught) {
      const error = requestError(caught);
      notice("#export-status", error.message, true);
    } finally {
      busy(form, false, "Download backup");
    }
  });
  required("#restore-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (restoring) return;
    const form = event.currentTarget;
    const file = required("#restore-file").files?.[0];
    if (!file || file.size > 128 * 1024 * 1024) {
      notice("#restore-status", "Choose a Go Click SQLite backup up to 128 MiB.", true);
      return;
    }
    const data = new FormData();
    data.append("password", required("#restore-password").value);
    data.append("confirmation", required("#restore-confirmation").value);
    data.append("backup", file);
    required("#restore-password").value = "";
    restoring = true;
    busy(form, true, "Restoring\u2026");
    notice(
      "#restore-status",
      "Validating the uploaded data and saving a recovery snapshot. Leave this page open until replacement completes."
    );
    try {
      const result = await request2("/api/admin/backups/restore", {
        timeoutMilliseconds: 15e4,
        method: "POST",
        body: data
      });
      required("#dashboard-body").hidden = true;
      required("#restore-success").hidden = false;
      required("#restore-summary").textContent = `${number(result.users)} accounts and ${number(result.entities)} archived entities restored. Recovery snapshot: ${result.recovery_backup}.`;
      required("#refresh").hidden = true;
    } catch (caught) {
      const error = requestError(caught);
      notice(
        "#restore-status",
        error.message + (error.uncertain ? " Sign in again and check the audit history before retrying; the connection may have failed after replacement." : ""),
        true
      );
    } finally {
      restoring = false;
      busy(form, false, "Restore database");
    }
  });
  for (const button of document.querySelectorAll("[data-tab]"))
    button.addEventListener("click", () => selectTab(button.dataset.tab));
  required("#view-activity").addEventListener("click", () => {
    activityPage = 1;
    activityFilter = { view: "summary", userID: "" };
    required("#activity-view").value = "summary";
    required("#activity-user").value = "";
    selectTab("activity");
  });
  required("#refresh").addEventListener("click", refresh);
  required("#player-search").addEventListener("submit", (event) => {
    event.preventDefault();
    playersPage = 1;
    loadPlayers().catch(report);
  });
  required("#activity-filter").addEventListener("submit", async (event) => {
    event.preventDefault();
    activityPage = 1;
    activityFilter = {
      view: required("#activity-view").value,
      userID: required("#activity-user").value.trim()
    };
    notice("#admin-error", "");
    await loadActivity().catch(report);
  });
  required("#detail-activity-view").addEventListener("change", () => {
    const generation = detailGeneration;
    detailActivityPage = 1;
    const body = required("#detail-activity");
    body.replaceChildren();
    emptyRow(body, 3, "Loading\u2026");
    required("#detail-activity-pager").replaceChildren();
    required("#detail-activity-hint").textContent = activityHints[required("#detail-activity-view").value];
    return detailActivity(generation).catch((error) => {
      if (generation !== detailGeneration) return;
      body.replaceChildren();
      reportDetail("#detail-activity-error", generation, error);
    });
  });
  required("#close-detail").addEventListener(
    "click",
    () => required("#player-dialog").close()
  );
  required("#player-dialog").addEventListener("close", () => {
    if (required("#player-dialog").open) return;
    detailGeneration++;
    selectedPlayer = null;
    for (const key of ["detail-profile", "detail-activity", "detail-entities"]) {
      pendingReads.get(key)?.abort();
      pendingReads.delete(key);
    }
  });
  (async () => {
    try {
      const user = await request2("/api/me");
      if (!user.admin) {
        denyAccess();
        return;
      }
      required("#admin-name").textContent = user.username;
      for (const input of document.querySelectorAll("[data-admin-username]"))
        input.value = user.username;
      await refresh();
    } catch (caught) {
      const error = requestError(caught);
      report(error);
    }
  })();
})();
