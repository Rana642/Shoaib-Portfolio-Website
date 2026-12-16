/**
 * The stretch of days the portal planner loads: one month and a week either
 * side of it. That covers the month view, and every 7-day view that starts in
 * the month, so the calendar only asks again when it moves past the edge.
 * Days are "YYYY-MM-DD" in UTC, like the calendar's own.
 */

const DAY = 24 * 60 * 60 * 1000;
const MONTH = /^20\d{2}-(0[1-9]|1[0-2])$/;

export type PlannerWindow = { month: string; from: string; to: string };

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** `month` is "YYYY-MM"; anything else means the current month. */
export function plannerWindow(month?: string | string[] | null, now = new Date()): PlannerWindow {
  const picked = typeof month === "string" && MONTH.test(month) ? month : now.toISOString().slice(0, 7);
  const [year, m] = picked.split("-").map(Number);
  return { month: picked, from: day(Date.UTC(year, m - 1, 1) - 7 * DAY), to: day(Date.UTC(year, m, 0) + 7 * DAY) };
}

/** The month to load so first..last can be shown, or null when it's already loaded. */
export function monthToLoad(loaded: PlannerWindow, first: string, last: string): string | null {
  return first >= loaded.from && last <= loaded.to ? null : first.slice(0, 7);
}
