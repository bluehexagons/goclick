import { badgesFor } from "./achievements.js";
import type { Badge } from "./achievements.js";
import { required as $ } from "./dom.js";
import {
  currentLanguage,
  formatNumber,
  languageDirection,
  message as t,
  messagesFor,
  onLanguageChange,
} from "./i18n.js";
import type { ClickProgress, Counters } from "./types.js";

const screen = $("#achievement-view");
const list = $("#achievement-list");
const empty = $("#achievement-empty");
const spoiler = $<HTMLInputElement>("#achievement-spoilers");
const filters = {
  all: $("#achievement-all"),
  earned: $("#achievement-earned"),
  locked: $("#achievement-locked"),
};
const notice = $("#achievement-notice");
const noticeTitle = $("#achievement-notice-title");
const noticeNames = $("#achievement-notice-names");
const live = $("#achievement-announcement");
const game = $("#game-view");
const nextMilestone = $("#next-click-milestone");
const milestoneMeter = $<HTMLProgressElement>("#milestone-meter");
const nextMilestoneName = $("#next-click-milestone-name");
const nextMilestoneCount = $("#next-click-milestone-count");
const spoilerKey = "goclick.achievements.reveal.v1";
let filter: keyof typeof filters = "all";
let badges: Badge[] = [];
let badgeKey = "";
let noticeTimer = 0;
let noticeScheduled = false;
const pending = new Set<string>();
const visible = new Set<string>();

try {
  spoiler.checked = localStorage.getItem(spoilerKey) === "1";
} catch {
  // Revealing requirements still works for this visit.
}

function card(badge: Badge) {
  const item = document.createElement("li");
  item.className = badge.earned ? "achievement-card earned" : "achievement-card";

  const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  icon.setAttribute("class", "achievement-icon");
  icon.setAttribute("viewBox", "0 0 48 48");
  icon.setAttribute("aria-hidden", "true");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `./achievement-icons.svg#${badge.icon}`);
  icon.append(use);

  const text = document.createElement("div");
  const name = document.createElement("strong");
  name.lang = "en";
  name.dir = "ltr";
  name.textContent = badge.name;
  const description = document.createElement("p");
  description.className = "achievement-description";
  const showDetail = badge.earned || spoiler.checked;
  description.lang = showDetail ? currentLanguage() : "en";
  description.dir = languageDirection(showDetail ? currentLanguage() : "en");
  description.textContent = showDetail ? badge.description : badge.hint;

  const state = document.createElement("span");
  state.className = "achievement-state";
  state.textContent = t(badge.earned ? "earned" : "locked");
  text.append(name, description);
  if (showDetail) {
    const { count, total } = badge.meter;
    const row = document.createElement("div");
    row.className = "achievement-card-progress";
    const meter = document.createElement("progress");
    meter.max = total;
    meter.value = count;
    meter.lang = "en";
    meter.setAttribute("aria-label", badge.name);
    const amount = document.createElement("span");
    amount.textContent = t("outOf", { count: formatNumber(count), total: formatNumber(total) });
    row.append(meter, amount);
    text.append(row);
  }
  item.append(icon, state, text);
  return item;
}

export function paintAchievementList() {
  const cards = badges.filter(
    (badge) => filter === "all" || badge.earned === (filter === "earned"),
  );
  list.textContent = "";
  list.append(...cards.map(card));
  empty.hidden = cards.length > 0;
  if (!cards.length)
    empty.textContent = t(filter === "locked" ? "allAchievementsEarned" : "noAchievementsEarned");
}

for (const key of Object.keys(filters) as (keyof typeof filters)[]) {
  filters[key].addEventListener("click", () => {
    if (filter === key) return;
    filters[filter].setAttribute("aria-pressed", "false");
    filter = key;
    filters[key].setAttribute("aria-pressed", "true");
    paintAchievementList();
    // Keep the first result below the sticky filters, even after a long scroll.
    const tools = $(".achievement-tools");
    const overlap = list.getBoundingClientRect().top - tools.getBoundingClientRect().bottom;
    if (overlap < 0) window.scrollBy(0, overlap - 16);
  });
}
spoiler.addEventListener("change", () => {
  try {
    localStorage.setItem(spoilerKey, spoiler.checked ? "1" : "0");
  } catch {
    // The checkbox still applies when storage is blocked.
  }
  paintAchievementList();
});

export function pauseAchievementNotices() {
  window.clearTimeout(noticeTimer);
  notice.hidden = true;
}

export function hideAchievementNotice() {
  pauseAchievementNotices();
  visible.clear();
  live.textContent = "";
}

export function clearAchievementNotice() {
  pending.clear();
  hideAchievementNotice();
}

function queueNotice(names: string[]) {
  if (!names.length || (game.hidden && screen.hidden)) return;
  for (const name of names) pending.add(name);
  showAchievementNotices();
}

function unlockTitle(count: number) {
  return t(count === 1 ? "achievementUnlocked" : "achievementsUnlocked");
}
onLanguageChange(() => {
  if (visible.size) noticeTitle.textContent = unlockTitle(visible.size);
});

function canShowNotice() {
  return (
    (pending.size > 0 || (notice.hidden && visible.size > 0)) &&
    !game.hidden &&
    !document.hidden &&
    document.documentElement.dataset.immersion === undefined
  );
}

export function showAchievementNotices() {
  if (noticeScheduled || !canShowNotice()) return;
  noticeScheduled = true;
  void Promise.resolve().then(() => {
    noticeScheduled = false;
    if (!canShowNotice()) return;
    const earned = [...pending];
    pending.clear();
    for (const name of earned) visible.add(name);
    noticeTitle.textContent = unlockTitle(visible.size);
    noticeNames.textContent = [...visible].join(" · ");
    notice.hidden = false;
    if (earned.length) {
      const names = earned.join(". ");
      live.textContent = `${unlockTitle(earned.length)}. ${languageDirection() === "rtl" ? `\u2066${names}\u2069` : names}.`;
    }
    window.clearTimeout(noticeTimer);
    noticeTimer = window.setTimeout(hideAchievementNotice, 6500);
  });
}

export function renderAchievements(
  data: Counters,
  progress: ClickProgress,
  local: boolean,
  announce: boolean,
) {
  const language = currentLanguage();
  const next = badgesFor(data, progress, local, language, messagesFor(language));
  const key = `${currentLanguage()}:${next
    .map(({ earned, meter }) => `${Number(earned)}-${meter.count}`)
    .join(",")}`;
  if (key === badgeKey) return;
  if (announce && badges.length) {
    queueNotice(
      next.filter((badge, index) => badge.earned && !badges[index]?.earned).map(({ name }) => name),
    );
  }
  badges = next;
  badgeKey = key;
  const milestone = badges.find(
    ({ id, icon, earned }) => !earned && (id === "gone-click" || icon === "clicks"),
  );
  nextMilestone.hidden = !milestone;
  if (milestone) {
    milestoneMeter.max = milestone.meter.total;
    milestoneMeter.value = milestone.meter.count;
    nextMilestoneName.textContent = milestone.name;
    nextMilestoneCount.textContent = t("outOf", {
      count: formatNumber(milestone.meter.count),
      total: formatNumber(milestone.meter.total),
    });
  }
  const count = badges.filter(({ earned }) => earned).length;
  $("#achievement-count").textContent = t("outOf", {
    count: formatNumber(count),
    total: formatNumber(badges.length),
  });
  const meter = $<HTMLProgressElement>("#achievement-meter");
  meter.max = badges.length;
  meter.value = count;
  if (!screen.hidden) paintAchievementList();
}
