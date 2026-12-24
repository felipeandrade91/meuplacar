import { describe, expect, test } from "bun:test";
import { filterByPeriod, summaryTotals } from "./performance-period";
import { lastFiveTotals } from "./recent-matches";

const games = Array.from({ length: 7 }, (_, i) => ({
  id: String(i), date: `2026-12-${20 + i}`, goals: i + 1, assists: 2, duration_minutes: 60,
}));
const nextYear = { id: "next", date: "2027-01-07", goals: 10, assists: 4, duration_minutes: 90 };
describe("filtro anual global", () => {
  test("cada ano usa apenas suas partidas e Todos mantém todos os anos", () => {
    const input = [...games, nextYear];
    expect(filterByPeriod(input, "y:2026")).toEqual(games);
    expect(filterByPeriod(input, "y:2027")).toEqual([nextYear]);
    expect(filterByPeriod(input, "all")).toHaveLength(8);
    expect(filterByPeriod(input, "y:2028")).toEqual([]);
    expect(input).toHaveLength(8);
  });
  test("últimos cinco são selecionados depois do ano, sem misturar janeiro e dezembro", () => {
    expect(lastFiveTotals(filterByPeriod([...games, nextYear].reverse(), "y:2026"))).toEqual({ games: 5, goals: 25, assists: 10, ga: 35 });
    expect(lastFiveTotals(filterByPeriod([...games, nextYear], "y:2027"))).toEqual({ games: 1, goals: 10, assists: 4, ga: 14 });
  });
  test("filtro adicional do time não pode reintroduzir jogos de outro ano", () => {
    expect(filterByPeriod(filterByPeriod([...games, nextYear], "y:2026"), "all")).toEqual(games);
    expect(filterByPeriod(filterByPeriod([...games, nextYear], "y:2026"), "m:2027-01")).toEqual([]);
  });
});
describe("resumo anual", () => {
  test("mantém totais e minutos e calcula médias separadas e estimativas por partida", () => {
    expect(summaryTotals([games[0], nextYear], 681.4, 4.2575)).toEqual({
      games: 2, goals: 11, assists: 6, ga: 17, minutes: 150,
      gPerGame: 5.5, aPerGame: 3, calories: 1362.8, km: 8.515,
    });
  });
  test("estimativas acompanham as médias editadas e anos vazios não dividem por zero", () => {
    expect(summaryTotals([nextYear], 700, 5).calories).toBe(700);
    expect(summaryTotals([nextYear], 700, 5).km).toBe(5);
    expect(summaryTotals([], 700, 5)).toEqual({ games: 0, goals: 0, assists: 0, ga: 0, minutes: 0, gPerGame: 0, aPerGame: 0, calories: 0, km: 0 });
  });
});