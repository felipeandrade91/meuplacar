export type PeriodKey = "all" | "30" | "90" | "year" | "month" | `m:${string}` | `y:${string}`;

export function validPeriod(value: unknown): PeriodKey {
  return typeof value === "string" && (/^(all|30|90|year|month)$/.test(value) || /^y:\d{4}$/.test(value) || /^m:\d{4}-\d{2}$/.test(value))
    ? value as PeriodKey : "all";
}

export function filterByPeriod<T extends { date: string }>(list: T[], period: PeriodKey, now = new Date()): T[] {
  if (period === "all") return list;
  if (period.startsWith("y:")) return list.filter(m => m.date.slice(0, 4) === period.slice(2));
  if (period.startsWith("m:")) return list.filter(m => m.date.slice(0, 7) === period.slice(2));
  const from = period === "month" ? new Date(now.getFullYear(), now.getMonth(), 1)
    : period === "year" ? new Date(now.getFullYear(), 0, 1)
    : new Date(now.getTime() - Number(period) * 86400000);
  const key = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  return list.filter(m => m.date >= key(from) && m.date <= key(now));
}

export function summaryTotals(ms: readonly { goals: number; assists: number; duration_minutes: number }[], caloriesPerGame: number, kmPerGame: number) {
  const games = ms.length;
  const goals = ms.reduce((s, m) => s + m.goals, 0);
  const assists = ms.reduce((s, m) => s + m.assists, 0);
  return {
    games, goals, assists, ga: goals + assists,
    minutes: ms.reduce((s, m) => s + (m.duration_minutes || 60), 0),
    gPerGame: games ? goals / games : 0,
    aPerGame: games ? assists / games : 0,
    calories: games * caloriesPerGame, km: games * kmPerGame,
  };
}