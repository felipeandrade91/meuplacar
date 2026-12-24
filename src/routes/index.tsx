import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Trophy, Plus, Trash2, Calendar, Target, Handshake, Loader2, LogOut, Pencil, Check, X, Film,
  Flame, Timer, Activity, TrendingUp, TrendingDown, Share2, Download, Filter, User, Ruler, Info, ArrowUpRight, Play,
} from "lucide-react";
import { Search, Sparkles } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useNavigate, Link } from "@tanstack/react-router";
import { toast } from "sonner";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";

import { Button } from "@/components/ui/button";
import { MatchDatePicker } from "@/components/match-date-picker";
import { chronologicalMatches, lastFiveTotals, latestFiveMatches, withRollingParticipation } from "@/lib/recent-matches";
import { localMonthKey, rankCompletedMonths } from "@/lib/monthly-ranking";
import { filterByPeriod, summaryTotals, validPeriod, type PeriodKey } from "@/lib/performance-period";

type MatchType = "quinta" | "pelada";

interface Match {
  id: string;
  created_at: string;
  date: string;
  type: MatchType;
  location?: string;
  goals: number;
  assists: number;
  duration_minutes: number;
  my_team_score?: number | null;
  opponent_score?: number | null;
}

interface Profile {
  height_cm: number | null;
  weight_kg: number | null;
}

interface Sample {
  id: string;
  kind: "calories" | "distance";
  value: number;
  note: string | null;
  created_at: string;
}

const QUINTA_LOCATION = "Quadra Catão Roxo";
const MONTH_NAMES = ["Jan","Fev","Mar","Abr","Mai","Jun","Jul","Ago","Set","Out","Nov","Dez"];
const MONTH_FULL = ["Janeiro","Fevereiro","Março","Abril","Maio","Junho","Julho","Agosto","Setembro","Outubro","Novembro","Dezembro"];
const DEFAULT_CAL_PER_GAME = 681.4;
const DEFAULT_KM_PER_GAME = 4.2575;
const VICTORY_START = "2026-06-01"; // a partir de junho/2026

type MatchResult = "W" | "D" | "L";
function matchResult(m: Match): MatchResult | null {
  if (m.my_team_score == null || m.opponent_score == null) return null;
  if (m.my_team_score > m.opponent_score) return "W";
  if (m.my_team_score < m.opponent_score) return "L";
  return "D";
}

const PERIOD_OPTIONS: { key: PeriodKey; label: string }[] = [
  { key: "all", label: "Todos" },
  { key: "month", label: "Este mês" },
  { key: "30", label: "30 dias" },
  { key: "90", label: "90 dias" },
  { key: "year", label: "Este ano" },
];

interface Summary {
  label: string;
  games: number;
  goals: number;
  assists: number;
  ga: number;
  minutes: number;
  calories: number;
  km: number;
  gPerGame: number;
  aPerGame: number;
  best: Match;
  bestMonthLabel: string | null;
  resultsTotal: number;
  w: number;
  d: number;
  l: number;
}

function buildSummary(ms: Match[], label: string, withBestMonth: boolean, caloriesPerGame: number, kmPerGame: number): Summary | null {
  if (!ms.length) return null;
  const best = ms.reduce((b, m) => (m.goals + m.assists > b.goals + b.assists ? m : b));
  let bestMonthLabel: string | null = null;
  if (withBestMonth) {
    const mmap = new Map<string, number>();
    for (const m of ms) {
      const k = m.date.slice(5, 7);
      mmap.set(k, (mmap.get(k) ?? 0) + m.goals + m.assists);
    }
    let bestK = ""; let bestVal = -1;
    for (const [k, v] of mmap) if (v > bestVal) { bestVal = v; bestK = k; }
    bestMonthLabel = bestK ? MONTH_FULL[Number(bestK) - 1] : "—";
  }
  const withResult = ms.filter((m) => matchResult(m) != null);
  let w = 0, d = 0, l = 0;
  for (const m of withResult) {
    const r = matchResult(m);
    if (r === "W") w++; else if (r === "D") d++; else if (r === "L") l++;
  }
  return {
    label,
    ...summaryTotals(ms, caloriesPerGame, kmPerGame),
    best, bestMonthLabel, resultsTotal: withResult.length, w, d, l,
  };
}

export const Route = createFileRoute("/")({
  validateSearch: (search: Record<string, unknown>): { period?: string } =>
    typeof search["period"] === "string" ? { period: search["period"] } : {},
  head: () => ({ meta: [
    { title: "Meu Placar — Sua temporada de futebol" },
    { name: "description", content: "Seus jogos, gols, assistências e melhores momentos do futebol em um só lugar." },
    { property: "og:title", content: "Meu Placar — Sua temporada de futebol" },
    { property: "og:description", content: "Acompanhe os registros e estatísticas da sua temporada de futebol." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
  component: Index,
});

function Index() {
  const [matches, setMatches] = useState<Match[]>([]);
  const [profile, setProfile] = useState<Profile>({ height_cm: null, weight_kg: null });
  const [samples, setSamples] = useState<Sample[]>([]);
  const [loading, setLoading] = useState(true);
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const search = Route.useSearch();
  const period = validPeriod(search.period);
  const filterNavigate = Route.useNavigate();
  const setPeriod = (next: PeriodKey) => {
    setTeamPeriod("all");
    void filterNavigate({ search: next === "all" ? {} : { period: next }, replace: true });
  };
  const [confirmDelete, setConfirmDelete] = useState<Match | null>(null);
  const [profileOpen, setProfileOpen] = useState(false);
  const [samplesOpen, setSamplesOpen] = useState<null | "calories" | "distance">(null);
  const [historyQuery, setHistoryQuery] = useState("");
  const [historyFilter, setHistoryFilter] = useState<"all" | "quinta" | "pelada" | "W" | "D" | "L">("all");
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [teamPeriod, setTeamPeriod] = useState<PeriodKey>("all");
  const [monthSummaryKey, setMonthSummaryKey] = useState<string | null>(null);
  const navigate = useNavigate();
  const todayStr = new Date().toISOString().slice(0, 10);
  const [form, setForm] = useState({
    date: todayStr,
    type: "quinta" as MatchType,
    location: QUINTA_LOCATION,
    goals: 0,
    assists: 0,
    duration_minutes: 60,
    my_team_score: "" as string,
    opponent_score: "" as string,
  });

  useEffect(() => {
    let active = true;
    (async () => {
      const { data: sessionData } = await supabase.auth.getSession();
      if (!sessionData.session) {
        navigate({ to: "/login" });
        return;
      }
      setUserEmail(sessionData.session.user.email ?? null);
      const uid = sessionData.session.user.id;

      const [matchesRes, profileRes, samplesRes] = await Promise.all([
        supabase.from("matches").select("*").order("date", { ascending: false }),
        supabase.from("user_profile").select("height_cm, weight_kg").eq("user_id", uid).maybeSingle(),
        supabase.from("physical_samples").select("*").eq("user_id", uid).order("created_at", { ascending: false }),
      ]);
      if (!active) return;
      if (!matchesRes.error && matchesRes.data) {
        setMatches(matchesRes.data.map((m) => ({
          id: m.id,
          created_at: m.created_at,
          date: m.date,
          type: m.type as MatchType,
          location: m.location ?? undefined,
          goals: m.goals,
          assists: m.assists,
          duration_minutes: (m as { duration_minutes?: number }).duration_minutes ?? 60,
          my_team_score: (m as { my_team_score?: number | null }).my_team_score ?? null,
          opponent_score: (m as { opponent_score?: number | null }).opponent_score ?? null,
        })));
      }
      if (!profileRes.error && profileRes.data) {
        setProfile({
          height_cm: profileRes.data.height_cm ?? null,
          weight_kg: profileRes.data.weight_kg ? Number(profileRes.data.weight_kg) : null,
        });
      }
      if (!samplesRes.error && samplesRes.data) {
        setSamples(samplesRes.data.map((s) => ({
          id: s.id, kind: s.kind as "calories" | "distance",
          value: Number(s.value), note: s.note, created_at: s.created_at,
        })));
      }
      setLoading(false);
    })();
    return () => { active = false; };
  }, [navigate]);

  // ---- Filtered matches by period ----
  const filteredMatches = useMemo(() => filterByPeriod(matches, period), [matches, period]);

  // Months available in match history (newest first)
  const availableMonths = useMemo(() => {
    const set = new Set<string>();
    for (const m of matches) set.add(m.date.slice(0, 7));
    return [...set].sort((a, b) => b.localeCompare(a));
  }, [matches]);

  // ---- Calorie & distance stats from samples (with fallback) ----
  const physical = useMemo(() => {
    const compute = (kind: "calories" | "distance", fallback: number) => {
      const arr = samples.filter((s) => s.kind === kind).map((s) => s.value);
      const isDefault = arr.length === 0;
      const values = isDefault ? [fallback] : arr;
      const mean = values.reduce((a, b) => a + b, 0) / values.length;
      const variance = values.length > 1
        ? values.reduce((a, b) => a + (b - mean) ** 2, 0) / (values.length - 1)
        : 0;
      const std = Math.sqrt(variance);
      return { mean, std, count: arr.length, isDefault };
    };
    return {
      cal: compute("calories", DEFAULT_CAL_PER_GAME),
      km: compute("distance", DEFAULT_KM_PER_GAME),
    };
  }, [samples]);

  const stats = useMemo(() => {
    const goals = filteredMatches.reduce((s, m) => s + m.goals, 0);
    const assists = filteredMatches.reduce((s, m) => s + m.assists, 0);
    const games = filteredMatches.length;
    const ga = goals + assists;
    const minutes = filteredMatches.reduce((s, m) => s + (m.duration_minutes || 60), 0);
    const calories = games * physical.cal.mean;
    const km = games * physical.km.mean;
    return {
      goals, assists, games, ga, minutes, calories,
      km,
      gPerGame: games ? (goals / games).toFixed(2) : "0.00",
      aPerGame: games ? (assists / games).toFixed(2) : "0.00",
      gaPerGame: games ? (ga / games).toFixed(2) : "0.00",
    };
  }, [filteredMatches, physical]);

  const sorted = useMemo(
    () => chronologicalMatches(filteredMatches).reverse(),
    [filteredMatches],
  );


  // History search & filter (applied on top of the period-filtered list)
  const historySorted = useMemo(() => {
    const q = historyQuery.trim().toLowerCase();
    return sorted.filter((m) => {
      if (historyFilter === "quinta" || historyFilter === "pelada") {
        if (m.type !== historyFilter) return false;
      } else if (historyFilter === "W" || historyFilter === "D" || historyFilter === "L") {
        if (matchResult(m) !== historyFilter) return false;
      }
      if (q) {
        const hay = `${formatDate(m.date)} ${m.location ?? ""} ${
          m.type === "quinta" ? "futebol semanal" : "pelada"
        }`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [sorted, historyQuery, historyFilter]);

  const availableYears = useMemo(() => [...new Set([
    String(new Date().getFullYear()), String(new Date().getFullYear() + 1),
    ...matches.map(m => m.date.slice(0, 4)),
  ])].sort((a, b) => b.localeCompare(a)), [matches]);
  const selectedYear = period.startsWith("y:") ? period.slice(2)
    : period.startsWith("m:") ? period.slice(2, 6) : String(new Date().getFullYear());
  const yearSummary = useMemo(() => buildSummary(
    filterByPeriod(matches, `y:${selectedYear}`), selectedYear, true,
    physical.cal.mean, physical.km.mean,
  ), [matches, selectedYear, physical]);

  // Months already finished (available for "Resumo do mês")
  const closedMonths = useMemo(() => {
    const now = new Date();
    const curKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
    const set = new Set<string>();
    for (const m of filteredMatches) {
      const k = m.date.slice(0, 7);
      if (k < curKey) set.add(k);
    }
    return [...set].sort((a, b) => b.localeCompare(a));
  }, [filteredMatches]);

  const monthSummary = useMemo(() => {
    if (!monthSummaryKey) return null;
    const [y, mo] = monthSummaryKey.split("-");
    return buildSummary(
      filteredMatches.filter((m) => m.date.startsWith(monthSummaryKey)),
      `${MONTH_FULL[Number(mo) - 1]}/${y}`,
      false, physical.cal.mean, physical.km.mean,
    );
  }, [filteredMatches, monthSummaryKey, physical]);

  // ---- Sequences (based on all-time, chronological asc) ----
  const sequences = useMemo(() => {
    const asc = chronologicalMatches(filteredMatches);
    const compute = (pred: (m: Match) => boolean) => {
      let best = 0, cur = 0, currentNow = 0;
      for (const m of asc) {
        if (pred(m)) { cur += 1; if (cur > best) best = cur; }
        else cur = 0;
      }
      // currentNow = streak at the end
      for (let i = asc.length - 1; i >= 0; i--) {
        if (pred(asc[i])) currentNow += 1; else break;
      }
      return { current: currentNow, best };
    };
    return {
      goal: compute((m) => m.goals > 0),
      assist: compute((m) => m.assists > 0),
      participation: compute((m) => m.goals + m.assists > 0),
    };
  }, [filteredMatches]);

  // ---- Last five games in the selected period vs that period's average ----
  const recent = useMemo(() => {
    if (filteredMatches.length === 0) return null;
    const asc = chronologicalMatches(filteredMatches);
    const last5 = latestFiveMatches(filteredMatches);
    const avg = (arr: Match[], f: (m: Match) => number) =>
      arr.length ? arr.reduce((s, m) => s + f(m), 0) / arr.length : 0;
    const first = last5[0]?.date;
    const last = last5[last5.length - 1]?.date;
    const short = (iso: string) => {
      const [, mo, d] = iso.split("-");
      return `${d}/${mo}`;
    };
    return {
      ...lastFiveTotals(filteredMatches),
      periodGames: asc.length,
      span: first && last ? `${short(first)} – ${short(last)}` : "",
      goalsRecent: avg(last5, (m) => m.goals),
      goalsAll: avg(asc, (m) => m.goals),
      assistsRecent: avg(last5, (m) => m.assists),
      assistsAll: avg(asc, (m) => m.assists),
      gaRecent: avg(last5, (m) => m.goals + m.assists),
      gaAll: avg(asc, (m) => m.goals + m.assists),
    };
  }, [filteredMatches]);

  const comparisonMonth = useMemo(() => {
    if (period === "all" || period === "year" || period === "month" || period === "30" || period === "90") return localMonthKey(new Date());
    if (period.startsWith("m:")) return period.slice(2);
    if (selectedYear === String(new Date().getFullYear())) return localMonthKey(new Date());
    return chronologicalMatches(filteredMatches).at(-1)?.date.slice(0, 7) ?? `${selectedYear}-12`;
  }, [period, selectedYear, filteredMatches]);
  const comparisonPreviousMonth = localMonthKey(new Date(Number(comparisonMonth.slice(0, 4)), Number(comparisonMonth.slice(5, 7)) - 2, 1));
  const comparisonPreviousAvailable = !period.startsWith("m:") && (!period.startsWith("y:") || comparisonPreviousMonth.slice(0, 4) === selectedYear);
  const comparisonLabel = `${MONTH_FULL[Number(comparisonMonth.slice(5, 7)) - 1]}/${comparisonMonth.slice(0, 4)} vs ${MONTH_FULL[Number(comparisonPreviousMonth.slice(5, 7)) - 1]}/${comparisonPreviousMonth.slice(0, 4)}`;

  // ---- Month vs previous month ----
  const monthCompare = useMemo(() => {
    const cur = comparisonMonth;
    const prev = comparisonPreviousMonth;
    const agg = (k: string) => {
      const ms = filteredMatches.filter((m) => m.date.startsWith(k));
      return {
        goals: ms.reduce((s, m) => s + m.goals, 0),
        assists: ms.reduce((s, m) => s + m.assists, 0),
        ga: ms.reduce((s, m) => s + m.goals + m.assists, 0),
        games: ms.length,
      };
    };
    return { current: agg(cur), previous: agg(prev) };
  }, [filteredMatches, comparisonMonth, comparisonPreviousMonth]);

  const chartData = useMemo(
    () =>
      chronologicalMatches(filteredMatches)
        .map((m) => ({ date: m.date, goals: m.goals, assists: m.assists })),
    [filteredMatches],
  );

  const monthly = useMemo(() => {
    const map = new Map<string, { key: string; label: string; goals: number; assists: number; games: number }>();
    for (const m of filteredMatches) {
      const [y, mo] = m.date.split("-");
      const key = `${y}-${mo}`;
      const label = `${MONTH_NAMES[Number(mo) - 1]}/${y.slice(2)}`;
      const cur = map.get(key) ?? { key, label, goals: 0, assists: 0, games: 0 };
      cur.goals += m.goals;
      cur.assists += m.assists;
      cur.games += 1;
      map.set(key, cur);
    }
    return [...map.values()].sort((a, b) => a.key.localeCompare(b.key));
  }, [filteredMatches]);

  const currentMonthKey = localMonthKey(new Date());
  const { best: bestMonth, worst: worstMonth } = useMemo(
    () => rankCompletedMonths(monthly, m => m.goals + m.assists, currentMonthKey),
    [monthly, currentMonthKey],
  );

  const bestMatches = useMemo(() => {
    if (!filteredMatches.length) return null;
    const byGoals = filteredMatches.reduce((b, m) => (m.goals > b.goals ? m : b));
    const byAssists = filteredMatches.reduce((b, m) => (m.assists > b.assists ? m : b));
    const byGA = filteredMatches.reduce((b, m) => (m.goals + m.assists > b.goals + b.assists ? m : b));
    return { byGoals, byAssists, byGA };
  }, [filteredMatches]);

  // ---- Distribution ----
  const distribution = useMemo(() => {
    const total = filteredMatches.length;
    if (!total) return null;
    let onlyGoal = 0, goalAndAssist = 0, onlyAssist = 0, blank = 0;
    for (const m of filteredMatches) {
      if (m.goals > 0 && m.assists > 0) goalAndAssist += 1;
      else if (m.goals > 0) onlyGoal += 1;
      else if (m.assists > 0) onlyAssist += 1;
      else blank += 1;
    }
    return { total, onlyGoal, goalAndAssist, onlyAssist, blank };
  }, [filteredMatches]);

  // ===== Victory metrics (a partir de 2026-06-01) =====
  const resultsMatches = useMemo(
    () => filteredMatches.filter((m) => m.date >= VICTORY_START && matchResult(m) != null),
    [filteredMatches],
  );

  const filteredResultsMatches = useMemo(
    () => filteredMatches.filter((m) => m.date >= VICTORY_START && matchResult(m) != null),
    [filteredMatches],
  );

  const resultsStats = useMemo(() => {
    let w = 0, d = 0, l = 0;
    for (const m of filteredResultsMatches) {
      const r = matchResult(m);
      if (r === "W") w++; else if (r === "D") d++; else if (r === "L") l++;
    }
    const total = w + d + l;
    const points = w * 3 + d;
    const winRate = total ? Math.round((w / total) * 100) : 0;
    const efficiency = total ? Math.round((points / (total * 3)) * 100) : 0;
    return { w, d, l, total, points, winRate, efficiency };
  }, [filteredResultsMatches]);

  const resultSequences = useMemo(() => {
    const asc = chronologicalMatches(resultsMatches);
    const compute = (pred: (r: MatchResult) => boolean) => {
      let best = 0, cur = 0, currentNow = 0;
      for (const m of asc) {
        const r = matchResult(m)!;
        if (pred(r)) { cur += 1; if (cur > best) best = cur; }
        else cur = 0;
      }
      for (let i = asc.length - 1; i >= 0; i--) {
        const r = matchResult(asc[i])!;
        if (pred(r)) currentNow += 1; else break;
      }
      return { current: currentNow, best };
    };
    return {
      win: compute((r) => r === "W"),
      unbeaten: compute((r) => r === "W" || r === "D"),
      loss: compute((r) => r === "L"),
    };
  }, [resultsMatches]);

  const resultsDistribution = useMemo(() => {
    if (!resultsMatches.length) return null;
    let w = 0, d = 0, l = 0;
    for (const m of resultsMatches) {
      const r = matchResult(m);
      if (r === "W") w++; else if (r === "D") d++; else if (r === "L") l++;
    }
    return { total: resultsMatches.length, w, d, l };
  }, [resultsMatches]);


  const resultsMonthly = useMemo(() => {
    const map = new Map<string, { key: string; label: string; w: number; d: number; l: number; games: number }>();
    for (const m of resultsMatches) {
      const [y, mo] = m.date.split("-");
      const key = `${y}-${mo}`;
      const label = `${MONTH_NAMES[Number(mo) - 1]}/${y.slice(2)}`;
      const cur = map.get(key) ?? { key, label, w: 0, d: 0, l: 0, games: 0 };
      const r = matchResult(m);
      if (r === "W") cur.w += 1; else if (r === "D") cur.d += 1; else if (r === "L") cur.l += 1;
      cur.games += 1;
      map.set(key, cur);
    }
    return [...map.values()].sort((a, b) => a.key.localeCompare(b.key));
  }, [resultsMatches]);

  const { best: bestResultMonth, worst: worstResultMonth } = useMemo(
    () => rankCompletedMonths(resultsMonthly, m => m.w * 3 + m.d, currentMonthKey),
    [resultsMonthly, currentMonthKey],
  );

  const resultsMonthCompare = useMemo(() => {
    const cur = comparisonMonth;
    const prev = comparisonPreviousMonth;
    const agg = (k: string) => {
      const ms = resultsMatches.filter((m) => m.date.startsWith(k));
      let w = 0, d = 0, l = 0;
      for (const m of ms) {
        const r = matchResult(m);
        if (r === "W") w++; else if (r === "D") d++; else if (r === "L") l++;
      }
      return { w, d, l };
    };
    return { current: agg(cur), previous: agg(prev) };
  }, [resultsMatches, comparisonMonth, comparisonPreviousMonth]);

  // ===== Team goal stats (since jun/2026) =====
  const teamScored = useMemo(
    () =>
      filterByPeriod(filteredMatches, teamPeriod).filter(
        (m) => m.date >= VICTORY_START && m.my_team_score != null && m.opponent_score != null,
      ),
    [filteredMatches, teamPeriod],
  );

  const teamStats = useMemo(() => {
    const withScore = chronologicalMatches(teamScored);
    if (!withScore.length) return null;
    const teamGoals = withScore.reduce((s, m) => s + (m.my_team_score ?? 0), 0);
    const oppGoals = withScore.reduce((s, m) => s + (m.opponent_score ?? 0), 0);
    const myGoalsInThose = withScore.reduce((s, m) => s + m.goals, 0);
    const games = withScore.length;
    const withDiff = withScore.map((m) => ({
      m,
      diff: (m.my_team_score ?? 0) - (m.opponent_score ?? 0),
    }));
    const biggestWinItem = withDiff.reduce((b, c) => (c.diff > b.diff ? c : b));
    const biggestLossItem = withDiff.reduce((b, c) => (c.diff < b.diff ? c : b));
    const iScored = withScore.filter((m) => m.goals > 0);
    const winsWhenIScored = iScored.filter((m) => matchResult(m) === "W").length;
    const totalWins = withScore.filter((m) => matchResult(m) === "W").length;
    // Participação nos 5 jogos mais recentes com placar
    const last5 = latestFiveMatches(withScore);
    const last5TeamGoals = last5.reduce((s, m) => s + (m.my_team_score ?? 0), 0);
    const last5MyGoals = last5.reduce((s, m) => s + m.goals, 0);
    // Impacto decisivo: vitórias em que sua participação (G+A) foi >= margem do placar
    const wins = withScore.filter((m) => matchResult(m) === "W");
    const decisiveWins = wins.filter(
      (m) => m.goals + m.assists >= Math.abs((m.my_team_score ?? 0) - (m.opponent_score ?? 0)),
    ).length;
    return {

      games,
      teamGoals,
      oppGoals,
      diff: teamGoals - oppGoals,
      myGoalsInThose,
      participation: teamGoals > 0 ? (myGoalsInThose / teamGoals) * 100 : 0,
      avgFor: teamGoals / games,
      avgAgainst: oppGoals / games,
      biggestWin: biggestWinItem.diff > 0 ? biggestWinItem : null,
      biggestLoss: biggestLossItem.diff < 0 ? biggestLossItem : null,
      iScoredGames: iScored.length,
      winsWhenIScored,
      winRateWhenIScored: iScored.length ? (winsWhenIScored / iScored.length) * 100 : 0,
      totalWins,
      decisiveWins,
      decisivePct: totalWins ? (decisiveWins / totalWins) * 100 : 0,
      recent: {
        games: last5.length,

        myGoals: last5MyGoals,
        teamGoals: last5TeamGoals,
        pct: last5TeamGoals > 0 ? (last5MyGoals / last5TeamGoals) * 100 : 0,
      },
    };
  }, [teamScored]);

  // ===== Quão decisivo você foi (por partida) =====
  const decisiveStats = useMemo(() => {
    const wins = teamScored
      .filter((m) => matchResult(m) === "W")
      .map((m) => {
        const teamGoals = m.my_team_score ?? 0;
        const participations = m.goals + m.assists;
        const margin = Math.abs(teamGoals - (m.opponent_score ?? 0));
        return {
          m,
          teamGoals,
          participations,
          margin,
          surplus: participations - margin,
          decided: participations >= margin,
        };
      });
    if (!wins.length) return null;
    const decisive = wins.filter((x) => x.decided);
    const sorted = [...decisive].sort(
      (a, b) => b.surplus - a.surplus || b.participations - a.participations,
    );
    return {
      top: sorted.slice(0, 3),
      best: sorted[0] ?? null,
      worst: sorted[sorted.length - 1] ?? null,
    };
  }, [teamScored]);


  // ===== Meus números por resultado (vitória × empate × derrota) =====
  const byResultStats = useMemo(() => {
    if (!teamScored.length) return null;
    const group = (r: MatchResult) => {
      const ms = teamScored.filter((m) => matchResult(m) === r);
      const goals = ms.reduce((s, m) => s + m.goals, 0);
      const assists = ms.reduce((s, m) => s + m.assists, 0);
      const scored = ms.filter((m) => m.goals > 0).length;
      const participated = ms.filter((m) => m.goals + m.assists > 0).length;
      const games = ms.length;
      return {
        games, goals, assists, ga: goals + assists, scored, participated,
        gPerGame: games ? goals / games : 0,
        aPerGame: games ? assists / games : 0,
        gaPerGame: games ? (goals + assists) / games : 0,
      };
    };
    return { W: group("W"), D: group("D"), L: group("L") };
  }, [teamScored]);

  // At each point, use that game and up to four preceding games.
  const chartWithRolling = useMemo(() => withRollingParticipation(chartData), [chartData]);

  // Scatter data: team goals (x) × my goals (y)
  const scatterData = useMemo(
    () =>
      teamScored.map((m) => ({
          x: m.my_team_score ?? 0,
          y: m.goals,
          date: m.date,
          result: matchResult(m),
        })),
    [teamScored],
  );

  // ---- BMI ----
  const bmi = useMemo(() => {
    if (!profile.height_cm || !profile.weight_kg) return null;
    const h = profile.height_cm / 100;
    const v = profile.weight_kg / (h * h);
    let label = "Saudável";
    let tone: "ok" | "warn" | "bad" = "ok";
    if (v < 18.5) { label = "Abaixo do peso"; tone = "warn"; }
    else if (v < 25) { label = "Peso saudável"; tone = "ok"; }
    else if (v < 30) { label = "Sobrepeso"; tone = "warn"; }
    else { label = "Obesidade"; tone = "bad"; }
    return { value: v, label, tone };
  }, [profile]);

  async function addMatch(e: React.FormEvent) {
    e.preventDefault();
    const { data: sessionData } = await supabase.auth.getSession();
    const uid = sessionData.session?.user.id;
    if (!uid) { navigate({ to: "/login" }); return; }
    const myScoreRaw = form.my_team_score.trim();
    const oppScoreRaw = form.opponent_score.trim();
    const hasMy = myScoreRaw !== "";
    const hasOpp = oppScoreRaw !== "";
    if (hasMy !== hasOpp) {
      toast.error("Preencha os dois placares ou deixe ambos em branco");
      return;
    }
    const payload = {
      date: form.date,
      type: form.type,
      location: form.location || null,
      goals: Number(form.goals) || 0,
      assists: Number(form.assists) || 0,
      duration_minutes: Math.max(1, Number(form.duration_minutes) || 60),
      my_team_score: hasMy ? Math.max(0, Math.floor(Number(myScoreRaw))) : null,
      opponent_score: hasOpp ? Math.max(0, Math.floor(Number(oppScoreRaw))) : null,
      user_id: uid,
    };
    const { data, error } = await supabase.from("matches").insert(payload).select().single();
    if (!error && data) {
      setMatches((prev) => [{
        id: data.id, created_at: data.created_at, date: data.date, type: data.type as MatchType,
        location: data.location ?? undefined, goals: data.goals, assists: data.assists,
        duration_minutes: (data as { duration_minutes?: number }).duration_minutes ?? 60,
        my_team_score: (data as { my_team_score?: number | null }).my_team_score ?? null,
        opponent_score: (data as { opponent_score?: number | null }).opponent_score ?? null,
      }, ...prev]);
      setForm({ date: todayStr, type: "quinta", location: QUINTA_LOCATION, goals: 0, assists: 0, duration_minutes: 60, my_team_score: "", opponent_score: "" });
      toast.success("Jogo registrado");
    } else if (error) {
      toast.error("Não foi possível salvar", { description: error.message });
    }
  }

  async function removeMatch(id: string) {
    const prev = matches;
    setMatches((cur) => cur.filter((m) => m.id !== id));
    const { error } = await supabase.from("matches").delete().eq("id", id);
    if (error) { setMatches(prev); toast.error("Erro ao remover"); }
    else toast.success("Jogo removido");
  }

  async function saveMatchStats(
    id: string,
    goals: number,
    assists: number,
    myScore: number | null,
    oppScore: number | null,
    type: MatchType,
    location: string,
  ) {
    const safeLoc = location.trim() || null;
    const safeG = Math.max(0, Math.floor(goals) || 0);
    const safeA = Math.max(0, Math.floor(assists) || 0);
    const safeMy = myScore == null ? null : Math.max(0, Math.floor(myScore));
    const safeOpp = oppScore == null ? null : Math.max(0, Math.floor(oppScore));
    const prev = matches;
    setMatches((cur) => cur.map((m) => (m.id === id
      ? { ...m, goals: safeG, assists: safeA, my_team_score: safeMy, opponent_score: safeOpp, type, location: safeLoc ?? undefined }
      : m)));
    const { data: sessionData } = await supabase.auth.getSession();
    if (!sessionData.session?.user.id) {
      setMatches(prev);
      toast.error("Sessão expirada. Faça login novamente.");
      navigate({ to: "/login" });
      return false;
    }
    const { error } = await supabase.from("matches").update({
      goals: safeG, assists: safeA, my_team_score: safeMy, opponent_score: safeOpp,
      type, location: safeLoc,
    }).eq("id", id);
    if (error) { setMatches(prev); toast.error("Erro ao salvar"); return false; }
    toast.success("Jogo atualizado");
    return true;
  }

  async function saveProfile(height: number, weight: number) {
    const { data: sessionData } = await supabase.auth.getSession();
    const uid = sessionData.session?.user.id;
    if (!uid) return;
    const payload = { user_id: uid, height_cm: height, weight_kg: weight };
    const { error } = await supabase.from("user_profile").upsert(payload, { onConflict: "user_id" });
    if (error) { toast.error("Erro ao salvar perfil", { description: error.message }); return; }
    setProfile({ height_cm: height, weight_kg: weight });
    toast.success("Perfil atualizado");
    setProfileOpen(false);
  }

  async function addSample(kind: "calories" | "distance", value: number, note: string) {
    const { data: sessionData } = await supabase.auth.getSession();
    const uid = sessionData.session?.user.id;
    if (!uid) return;
    const { data, error } = await supabase
      .from("physical_samples")
      .insert({ user_id: uid, kind, value, note: note || null })
      .select()
      .single();
    if (error || !data) { toast.error("Erro ao salvar valor", { description: error?.message }); return; }
    setSamples((prev) => [{
      id: data.id, kind: data.kind as "calories" | "distance",
      value: Number(data.value), note: data.note, created_at: data.created_at,
    }, ...prev]);
    toast.success("Valor adicionado");
  }

  async function removeSample(id: string) {
    const prev = samples;
    setSamples((cur) => cur.filter((s) => s.id !== id));
    const { error } = await supabase.from("physical_samples").delete().eq("id", id);
    if (error) { setSamples(prev); toast.error("Erro ao remover"); }
  }

  function exportCsv() {
    const header = ["data", "tipo", "local", "gols", "assistencias", "duracao_min", "meu_time", "adversario", "placar", "resultado"];
    const rows = sorted.map((m) => {
      const mine = m.my_team_score;
      const opp = m.opponent_score;
      const hasScore = mine !== null && mine !== undefined && opp !== null && opp !== undefined;
      const placar = hasScore ? `${mine}-${opp}` : "";
      const resultado = hasScore ? (mine! > opp! ? "V" : mine! < opp! ? "D" : "E") : "";
      return [m.date, m.type, m.location ?? "", m.goals, m.assists, m.duration_minutes, mine ?? "", opp ?? "", placar, resultado];
    });
    const csv = [header, ...rows].map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `meu-placar-${todayStr}.csv`;
    a.click(); URL.revokeObjectURL(url);
  }

  async function shareBest() {
    if (!bestMatches) return;
    const m = bestMatches.byGA;
    const text = `🏆 Minha melhor partida: ${m.goals + m.assists} participações (${m.goals}G + ${m.assists}A) em ${formatDate(m.date)} — Meu Placar`;
    if (navigator.share) {
      try { await navigator.share({ title: "Meu Placar", text }); } catch { /* ignored */ }
    } else if (navigator.clipboard) {
      await navigator.clipboard.writeText(text);
      toast.success("Conquista copiada!");
    }
  }

  return (
    <main className="min-h-screen bg-background text-foreground">
      <div className="mx-auto max-w-3xl px-5 py-10">
        <header className="mb-10 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <img
              src="/icon-512.png"
              alt="Meu Placar"
              className="h-12 w-12 rounded-2xl ring-1 ring-border shadow-sm"
            />
            <div>
              <h1 className="text-2xl font-bold tracking-tight">Meu Placar</h1>
              <p className="text-sm text-muted-foreground">Gols, assistências e partidas da temporada</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setProfileOpen(true)}
              aria-label="Perfil"
              className="inline-flex items-center gap-1.5 rounded-md border-2 border-border px-2.5 py-1.5 text-xs text-muted-foreground hover:text-foreground"
            >
              <User className="h-3.5 w-3.5" /> Perfil
            </button>
            {userEmail && (
              <button
                onClick={async () => { await supabase.auth.signOut(); navigate({ to: "/login" }); }}
                className="inline-flex items-center gap-1.5 rounded-md border-2 border-border px-2.5 py-1.5 text-xs text-muted-foreground hover:text-foreground"
                title={userEmail}
              >
                <LogOut className="h-3.5 w-3.5" /> Sair
              </button>
            )}
          </div>
        </header>

        {loading ? (
          <div className="mb-8 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[0,1,2,3].map((i) => <Skeleton key={i} className="h-24 rounded-2xl" />)}
          </div>
        ) : matches.length === 0 ? (
          <EmptyState />
        ) : (
          <>
            {/* Period filter */}
            <div className="mb-4 flex flex-wrap items-center gap-2">
              <Filter className="h-3.5 w-3.5 text-muted-foreground" />
              {PERIOD_OPTIONS.map((p) => (
                <button
                  key={p.key}
                  onClick={() => setPeriod(p.key)}
                  aria-pressed={period === p.key}
                  className={`rounded-full border px-3 py-1 text-xs transition-colors ${
                    period === p.key
                      ? "border-primary bg-primary/15 text-primary"
                      : "border-border text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {p.label}
                </button>
              )).flatMap((button, i) => i === 0 ? [button,
                <select key="annual" aria-label="Filtrar por ano"
                  value={period.startsWith("y:") ? period : ""}
                  onChange={e => { if (e.target.value) setPeriod(e.target.value as PeriodKey); }}
                  className={`rounded-full border px-3 py-1 text-xs bg-background ${period.startsWith("y:") ? "border-primary text-primary" : "border-border text-muted-foreground"}`}>
                  <option value="">Ano…</option>
                  {availableYears.map(year => <option key={year} value={`y:${year}`}>{year}</option>)}
                </select>,
              ] : [button])}
              {availableMonths.length > 0 && (
                <select
                  value={typeof period === "string" && period.startsWith("m:") ? period : ""}
                  onChange={(e) => {
                    if (e.target.value) setPeriod(e.target.value as PeriodKey);
                  }}
                  className={`rounded-full border px-3 py-1 text-xs outline-none transition-colors ${
                    typeof period === "string" && period.startsWith("m:")
                      ? "border-primary bg-primary/15 text-primary"
                      : "border-border bg-transparent text-muted-foreground hover:text-foreground"
                  }`}
                >
                  <option value="">Mês específico…</option>
                  {availableMonths.map((k) => {
                    const [y, mo] = k.split("-");
                    return (
                      <option key={k} value={`m:${k}`}>
                        {MONTH_FULL[Number(mo) - 1]}/{y}
                      </option>
                    );
                  })}
                </select>
              )}
            </div>

            <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <h2 className="text-lg font-semibold">Desempenho geral</h2>
              <p className="text-xs text-muted-foreground">todos os jogos do período selecionado</p>
            </div>
            <section className="mb-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
              <StatCard label="Gols" value={stats.goals} accent />
              <StatCard label="Assistências" value={stats.assists} />
              <StatCard label="Participações" value={stats.ga} highlight />
              <StatCard label="Jogos" value={stats.games} />
            </section>
            <section className="mb-8 grid grid-cols-3 gap-3">
              <StatCard label="Gols / jogo" value={stats.gPerGame} small />
              <StatCard label="Assist. / jogo" value={stats.aPerGame} small />
              <StatCard label="G+A / jogo" value={stats.gaPerGame} small />
            </section>

            {filteredMatches.length === 0 && <p className="mb-6 rounded-xl border-2 border-dashed border-border p-4 text-sm text-muted-foreground">Nenhum jogo neste período. Selecione outro ano ou Todos para ver seus registros.</p>}
            {/* Recent window, aligned with the totals above */}
            {recent && (
              <section className="mb-8">
                <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                  <h2 className="text-lg font-semibold">
                    Desempenho recente · últimos {recent.games} {recent.games === 1 ? "jogo" : "jogos"}
                  </h2>
                  <p className="text-xs tabular-nums text-muted-foreground">
                    {recent.span ? `${recent.span} · ` : ""}
                    {recent.games} de {recent.periodGames} no período
                  </p>
                </div>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <RecentCard label="Gols" total={recent.goals} recentAvg={recent.goalsRecent} periodAvg={recent.goalsAll} accent />
                  <RecentCard label="Assist." total={recent.assists} recentAvg={recent.assistsRecent} periodAvg={recent.assistsAll} />
                  <RecentCard label="G+A" total={recent.ga} recentAvg={recent.gaRecent} periodAvg={recent.gaAll} highlight className="col-span-2 sm:col-span-1" />
                </div>
              </section>
            )}

            {/* Sequences */}
            <section className="mb-8 rounded-2xl border-2 border-border bg-card p-5">
              <h2 className="text-lg font-semibold">Sequências</h2>
              <p className="mb-4 text-xs text-muted-foreground">
                Jogos consecutivos com gol, assistência ou participação (gol + assistência). Mostra a sequência atual e o recorde no período selecionado.
              </p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <SequenceCard label="Com gol" current={sequences.goal.current} best={sequences.goal.best} />
                <SequenceCard label="Com assistência" current={sequences.assist.current} best={sequences.assist.best} />
                <SequenceCard label="Com participação" current={sequences.participation.current} best={sequences.participation.best} highlight />
              </div>
            </section>

            {bestMatches && (
              <section className="mb-8">
                <div className="mb-3 flex items-center justify-between">
                  <h2 className="text-lg font-semibold">Recordes pessoais</h2>
                  <button
                    onClick={shareBest}
                    className="inline-flex items-center gap-1.5 rounded-md border-2 border-border px-2.5 py-1.5 text-xs text-muted-foreground hover:text-foreground"
                  >
                    <Share2 className="h-3.5 w-3.5" /> Compartilhar
                  </button>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <BestMatchCard label="Partida com mais gols" value={bestMatches.byGoals.goals} date={bestMatches.byGoals.date} accent record />
                  <BestMatchCard label="Partida com mais assistências" value={bestMatches.byAssists.assists} date={bestMatches.byAssists.date} record />
                  <BestMatchCard label="Partida com mais participações" value={bestMatches.byGA.goals + bestMatches.byGA.assists} date={bestMatches.byGA.date} highlight record />
                </div>
              </section>
            )}

            {/* Distribution donut */}
            {distribution && (
              <section className="mb-8 rounded-2xl border-2 border-border bg-card p-5">
                <h2 className="mb-4 text-lg font-semibold">Distribuição dos jogos</h2>
                <DistributionDonut d={distribution} />
              </section>
            )}

            <section aria-labelledby="highlights-heading" className="mb-8 border-y-2 border-primary/40 py-6">
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-center gap-4">
                  <div className="relative flex h-16 w-16 shrink-0 items-center justify-center rounded-lg bg-primary/15 text-primary">
                    <Film className="h-8 w-8" />
                    <Play className="absolute bottom-1 right-1 h-4 w-4 fill-primary" />
                  </div>
                  <div>
                    <p className="mb-1 text-xs font-medium uppercase tracking-wide text-primary">Minha coleção em vídeo</p>
                    <h2 id="highlights-heading" className="text-xl font-semibold">Meus melhores lances</h2>
                    <p className="mt-1 text-sm text-muted-foreground">Gols, assistências e momentos memoráveis.</p>
                  </div>
                </div>
                <Button asChild size="lg" className="h-11 shrink-0 px-5">
                  <Link to="/melhores-lances">Ver meus vídeos <ArrowUpRight /></Link>
                </Button>
              </div>
            </section>

            {chartData.length > 1 && (
              <section className="mb-8 rounded-2xl border-2 border-border bg-card p-5">
                <h2 className="mb-1 text-lg font-semibold">Evolução no Futebol</h2>
                <p className="mb-4 text-xs text-muted-foreground">
                  Gols e assistências por jogo (futebol semanal e peladas). A linha tracejada é a média móvel de participações (G+A) nos últimos 5 jogos.
                </p>
                <LineChart data={chartWithRolling} />
              </section>
            )}

            {monthly.length > 0 && (
              <section className="mb-8 rounded-2xl border-2 border-border bg-card p-5">
                <h2 className="mb-1 text-lg font-semibold">Desempenho por mês</h2>
                <p className="mb-4 text-xs text-muted-foreground">Participações em gols ao longo do ano</p>
                <MonthlyBarChart data={monthly} />
                <div className="mt-5 overflow-x-auto">
                  <table className="w-full min-w-[420px] text-sm">
                    <thead>
                      <tr className="text-left text-xs uppercase text-muted-foreground">
                        <th className="py-2 font-medium">Mês</th>
                        <th className="py-2 font-medium">Jogos</th>
                        <th className="py-2 font-medium text-primary">Gols</th>
                        <th className="py-2 font-medium text-accent">Assist.</th>
                        <th className="py-2 font-medium">G+A</th>
                      </tr>
                    </thead>
                    <tbody>
                      {monthly.map((m) => (
                        <tr key={m.key} className="border-t border-border/60">
                          <td className="py-2">
                            {m.label}
                            {m.key === currentMonthKey && (
                              <span className="ml-2 rounded-md bg-accent/15 px-1.5 py-0.5 text-xs font-medium text-accent">Em andamento</span>
                            )}
                            {bestMonth?.key === m.key && (
                              <span className="ml-2 rounded-md bg-primary/15 px-1.5 py-0.5 text-[10px] font-medium text-primary">melhor</span>
                            )}
                            {worstMonth?.key === m.key && bestMonth?.key !== m.key && (
                              <span className="ml-2 rounded-md bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">pior</span>
                            )}
                          </td>
                          <td className="py-2">{m.games}</td>
                          <td className="py-2 text-primary">{m.goals}</td>
                          <td className="py-2 text-accent">{m.assists}</td>
                          <td className="py-2 font-medium">{m.goals + m.assists}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {/* Month compare (after monthly chart so all month-related metrics are together) */}
            <section className="mb-8 rounded-2xl border-2 border-border bg-card p-5">
              <h2 className="mb-4 text-lg font-semibold">{comparisonLabel}</h2>
              <div className="grid grid-cols-3 gap-3">
                <CompareCell label="Gols" cur={monthCompare.current.goals} prev={monthCompare.previous.goals} previousAvailable={comparisonPreviousAvailable} />
                <CompareCell label="Assist." cur={monthCompare.current.assists} prev={monthCompare.previous.assists} previousAvailable={comparisonPreviousAvailable} />
                <CompareCell label="Partic." cur={monthCompare.current.ga} prev={monthCompare.previous.ga} previousAvailable={comparisonPreviousAvailable} />
              </div>
            </section>

            {/* ===== Vitórias e derrotas (a partir de jun/2026) ===== */}
            <section className="mb-8">
              <div className="mb-3 flex items-center justify-between gap-2">
                <h2 className="text-lg font-semibold">Vitórias & derrotas</h2>
                <span className="rounded-full border-2 border-border bg-background/40 px-2 py-0.5 text-[10px] uppercase tracking-wide text-muted-foreground">
                  desde jun/2026
                </span>
              </div>
              {resultsMatches.length === 0 ? (
                <div className="rounded-2xl border-2 border-dashed border-border bg-card p-5 text-sm text-muted-foreground">
                  Registre o placar do seu time e do adversário em uma partida a partir de jun/2026 para começar a ver as métricas aqui.
                </div>
              ) : (
                <>
                  <div className="mb-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <StatCard label="Vitórias" value={resultsStats.w} accent />
                    <StatCard label="Empates" value={resultsStats.d} />
                    <StatCard label="Derrotas" value={resultsStats.l} />
                    <StatCard label="Aproveitamento" value={`${resultsStats.efficiency}%`} highlight />
                  </div>
                  <div className="mb-6 grid grid-cols-2 gap-3">
                    <StatCard label="Jogos com placar" value={resultsStats.total} small />
                    <StatCard label="Pontos (3-1-0)" value={`${resultsStats.points}/${resultsStats.total * 3}`} small />
                  </div>

                  <div className="mb-6 rounded-2xl border-2 border-border bg-card p-5">
                    <h3 className="text-base font-semibold">Sequências</h3>
                    <p className="mb-4 text-xs text-muted-foreground">
                      Jogos consecutivos vencidos, sem perder ou perdidos. Mostra a sequência atual e o recorde no período selecionado.
                    </p>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <SequenceCard label="Vitórias" current={resultSequences.win.current} best={resultSequences.win.best} highlight />
                      <SequenceCard label="Sem perder (V+E)" current={resultSequences.unbeaten.current} best={resultSequences.unbeaten.best} />
                      <SequenceCard label="Derrotas" current={resultSequences.loss.current} best={resultSequences.loss.best} />
                    </div>
                  </div>

                  {resultsDistribution && (
                    <div className="mb-6 rounded-2xl border-2 border-border bg-card p-5">
                      <h3 className="mb-4 text-base font-semibold">Distribuição dos jogos</h3>
                      <ResultsDonut d={resultsDistribution} />
                    </div>
                  )}

                  {teamStats && (
                    <div className="mb-6 rounded-2xl border-2 border-border bg-card p-5">
                      <div className="mb-1 flex items-center justify-between gap-2">
                        <h3 className="text-base font-semibold">Gols do time</h3>
                        <span className="rounded-full border-2 border-border bg-background/40 px-2 py-0.5 text-[10px] uppercase tracking-wide text-muted-foreground">
                          desde jun/2026
                        </span>
                      </div>
                      <p className="mb-4 text-xs text-muted-foreground">
                        Estatísticas de placar considerando jogos com o placar registrado.
                      </p>
                      <PeriodFilterBar
                        period={teamPeriod}
                        onChange={setTeamPeriod}
                        months={availableMonths}
                        className="mb-4"
                      />
                      {teamStats.games === 0 ? (
                        <p className="text-sm text-muted-foreground">Nenhum jogo com placar neste período.</p>
                      ) : (
                      <>
                      <div className="mb-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
                        <StatCard label="Jogos com placar" value={teamStats.games} />
                        <StatCard label="Gols pró" value={teamStats.teamGoals} accent />
                        <StatCard label="Gols contra" value={teamStats.oppGoals} />
                        <StatCard
                          label="Saldo"
                          value={`${teamStats.diff > 0 ? "+" : ""}${teamStats.diff}`}
                          highlight
                        />
                      </div>
                      <div className="mb-3 grid grid-cols-2 gap-3 sm:grid-cols-2">
                        <StatCard
                          label="Sua participação"
                          value={`${teamStats.participation.toFixed(0)}%`}
                          accent
                          sub={`${teamStats.myGoalsInThose} de ${teamStats.teamGoals} gols do time`}
                        />
                        <StatCard
                          label="Participação recente"
                          value={
                            teamStats.recent.games > 0
                              ? `${teamStats.recent.pct.toFixed(0)}%`
                              : "—"
                          }
                          highlight
                          sub={
                            teamStats.recent.games > 0
                              ? `${teamStats.recent.myGoals} de ${teamStats.recent.teamGoals} nos últimos ${teamStats.recent.games} jogos`
                              : "Sem jogos recentes"
                          }
                        />
                      </div>



                      <div className="mb-4 grid grid-cols-2 gap-3">
                        <StatCard
                          label="Gols pró / jogo"
                          value={teamStats.avgFor.toFixed(2)}
                          small
                        />
                        <StatCard
                          label="Gols contra / jogo"
                          value={teamStats.avgAgainst.toFixed(2)}
                          small
                        />
                      </div>
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        {teamStats.biggestWin && (
                          <BestMatchCard
                            label="Maior goleada aplicada"
                            value={teamStats.biggestWin.diff}
                            date={teamStats.biggestWin.m.date}
                            accent
                            score={`${teamStats.biggestWin.m.my_team_score}–${teamStats.biggestWin.m.opponent_score}`}
                          />
                        )}
                        {teamStats.biggestLoss && (
                          <BestMatchCard
                            label="Maior goleada sofrida"
                            value={Math.abs(teamStats.biggestLoss.diff)}
                            date={teamStats.biggestLoss.m.date}
                            danger
                            score={`${teamStats.biggestLoss.m.my_team_score}–${teamStats.biggestLoss.m.opponent_score}`}
                          />
                        )}
                      </div>
                      {scatterData.length > 1 && (
                        <div className="mt-6">
                          <h4 className="mb-1 text-sm font-semibold">Correlação time × você</h4>
                          <p className="mb-3 text-xs text-muted-foreground">
                            Cada ponto é uma partida: eixo X = gols do time, eixo Y = seus gols.
                          </p>
                          <ScatterChart data={scatterData} />
                        </div>
                      )}
                      {decisiveStats && (
                        <div className="mt-6 border-t-2 border-border pt-5">
                          <h4 className="mb-1 text-sm font-semibold">Quão decisivo você foi</h4>
                          <p className="mb-4 text-xs text-muted-foreground">
                            Uma vitória é considerada decisiva quando seus gols + assistências são
                            iguais ou maiores que a margem do placar. Exemplo: em uma vitória por
                            14–9, a margem é 5.
                          </p>
                          <div className="mb-3">
                            <StatCard
                              label="Impacto decisivo"
                              value={
                                teamStats.totalWins > 0
                                  ? `${teamStats.decisivePct.toFixed(0)}%`
                                  : "—"
                              }
                              accent
                              sub={
                                teamStats.totalWins > 0
                                  ? `${teamStats.decisiveWins} de ${teamStats.totalWins} vitórias em que seus gols + assistências foram iguais ou maiores que a margem do placar`
                                  : "Sem vitórias registradas"
                              }
                            />
                          </div>
                          {decisiveStats.best && decisiveStats.worst && (
                          <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                            <DecisiveMatchCard
                              label="Partida mais decisiva"
                              item={decisiveStats.best}
                              accent
                            />
                            <DecisiveMatchCard
                              label="Partida menos decisiva"
                              item={decisiveStats.worst}
                            />
                          </div>
                          )}
                          {decisiveStats.top.length > 0 && (
                          <>
                          <p className="mb-2 text-xs uppercase tracking-wide text-muted-foreground">
                            Top 3 partidas mais decisivas
                          </p>
                          <div className="space-y-2">
                            {decisiveStats.top.map((x, i) => (
                              <div
                                key={x.m.id}
                                className="flex items-center gap-3 rounded-xl border-2 border-border bg-background/40 px-3 py-2"
                              >
                                <span className="w-5 text-sm font-bold text-primary tabular-nums">
                                  {i + 1}º
                                </span>
                                <span className="w-24 shrink-0 text-xs font-medium text-foreground">
                                  {formatDate(x.m.date)}
                                </span>
                                <span className="flex-1 text-xs font-semibold text-foreground tabular-nums">
                                  {x.participations} participações · margem {x.margin}
                                </span>
                                <span className="text-right text-[11px] text-muted-foreground tabular-nums">
                                  {x.m.goals} de {x.teamGoals} gols do time
                                </span>

                              </div>
                            ))}
                          </div>
                          </>
                          )}
                        </div>
                      )}

                      </>
                      )}
                    </div>
                  )}

                  {byResultStats && byResultStats.W.games + byResultStats.L.games > 0 && (
                    <div className="mb-6 rounded-2xl border-2 border-border bg-card p-5">
                      <div className="mb-1 flex items-center justify-between gap-2">
                        <h3 className="text-base font-semibold">Seus números por resultado</h3>
                        <span className="rounded-full border-2 border-border bg-background/40 px-2 py-0.5 text-[10px] uppercase tracking-wide text-muted-foreground">
                          desde jun/2026
                        </span>
                      </div>
                      <p className="mb-4 text-xs text-muted-foreground">
                        Compara quantos gols e assistências você faz quando o time vence, empata ou perde
                        (usa o mesmo filtro de período da seção “Gols do time”).
                      </p>
                      <ResultSplitChart d={byResultStats} />
                      <div className="mt-5 grid grid-cols-2 gap-3">
                        <StatCard
                          label="Marcou em vitórias"
                          value={
                            byResultStats.W.games > 0
                              ? `${byResultStats.W.scored}/${byResultStats.W.games}`
                              : "—"
                          }
                          small
                          accent
                          sub={
                            byResultStats.W.games > 0
                              ? `${Math.round((byResultStats.W.scored / byResultStats.W.games) * 100)}% das vitórias`
                              : "Sem vitórias no período"
                          }
                        />
                        <StatCard
                          label="Marcou em derrotas"
                          value={
                            byResultStats.L.games > 0
                              ? `${byResultStats.L.scored}/${byResultStats.L.games}`
                              : "—"
                          }
                          small
                          sub={
                            byResultStats.L.games > 0
                              ? `${Math.round((byResultStats.L.scored / byResultStats.L.games) * 100)}% das derrotas`
                              : "Sem derrotas no período"
                          }
                        />
                      </div>
                      <div className="mt-3 grid grid-cols-2 gap-3">
                        <StatCard
                          label="G+A / jogo em vitórias"
                          value={byResultStats.W.gaPerGame.toFixed(2)}
                          small
                          highlight
                          sub={`${byResultStats.W.goals}G + ${byResultStats.W.assists}A em ${byResultStats.W.games} jogos`}
                        />
                        <StatCard
                          label="G+A / jogo em derrotas"
                          value={byResultStats.L.gaPerGame.toFixed(2)}
                          small
                          sub={`${byResultStats.L.goals}G + ${byResultStats.L.assists}A em ${byResultStats.L.games} jogos`}
                        />
                      </div>
                      {byResultStats.W.games > 0 && byResultStats.L.games > 0 && (
                        <p className="mt-4 rounded-lg border-2 border-dashed border-border bg-background/30 p-3 text-xs text-muted-foreground">
                          {(() => {
                            const W = byResultStats.W, L = byResultStats.L;
                            const ratio = (a: number, b: number) =>
                              b > 0 ? `${(a / b).toFixed(2).replace(".", ",")}×` : "—";
                            const fmt = (v: number) => v.toFixed(2).replace(".", ",");
                            const verdict = W.gPerGame > L.gPerGame
                              ? "Você marca mais gols por jogo nas vitórias — sua hipótese se confirma no período."
                              : W.gPerGame < L.gPerGame
                                ? "Curiosamente, você marca mais gols por jogo nas derrotas no período."
                                : "Sua média de gols é igual em vitórias e derrotas no período.";
                            return `${verdict} Gols por jogo: ${fmt(W.gPerGame)} nas vitórias vs ${fmt(L.gPerGame)} nas derrotas (${ratio(W.gPerGame, L.gPerGame)}). Gols + assistências por jogo: ${fmt(W.gaPerGame)} vs ${fmt(L.gaPerGame)} (${ratio(W.gaPerGame, L.gaPerGame)}).`;
                          })()}
                        </p>
                      )}
                    </div>
                  )}

                  {resultsMonthly.length > 0 && (
                    <div className="mb-6 rounded-2xl border-2 border-border bg-card p-5">
                      <h3 className="mb-1 text-base font-semibold">Desempenho por mês</h3>
                      <p className="mb-4 text-xs text-muted-foreground">Vitórias, empates e derrotas empilhados por mês</p>
                      <StackedResultsBarChart data={resultsMonthly} />
                      <div className="mt-5 overflow-x-auto">
                        <table className="w-full min-w-[420px] text-sm">
                          <thead>
                            <tr className="text-left text-xs uppercase text-muted-foreground">
                              <th className="py-2 font-medium">Mês</th>
                              <th className="py-2 font-medium">Jogos</th>
                              <th className="py-2 font-medium text-primary">V</th>
                              <th className="py-2 font-medium">E</th>
                              <th className="py-2 font-medium text-destructive">D</th>
                              <th className="py-2 font-medium">Pts</th>
                            </tr>
                          </thead>
                          <tbody>
                            {resultsMonthly.map((m) => (
                              <tr key={m.key} className="border-t border-border/60">
                                <td className="py-2">
                                  {m.label}
                                  {m.key === currentMonthKey && (
                                    <span className="ml-2 rounded-md bg-accent/15 px-1.5 py-0.5 text-xs font-medium text-accent">Em andamento</span>
                                  )}
                                  {bestResultMonth?.key === m.key && (
                                    <span className="ml-2 rounded-md bg-primary/15 px-1.5 py-0.5 text-[10px] font-medium text-primary">melhor</span>
                                  )}
                                  {worstResultMonth?.key === m.key && bestResultMonth?.key !== m.key && (
                                    <span className="ml-2 rounded-md bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">pior</span>
                                  )}
                                </td>
                                <td className="py-2">{m.games}</td>
                                <td className="py-2 text-primary">{m.w}</td>
                                <td className="py-2">{m.d}</td>
                                <td className="py-2 text-destructive">{m.l}</td>
                                <td className="py-2 font-medium">{m.w * 3 + m.d}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  <div className="rounded-2xl border-2 border-border bg-card p-5">
                    <h3 className="mb-4 text-base font-semibold">{comparisonLabel}</h3>
                    <div className="grid grid-cols-3 gap-3">
                      <CompareCell label="Vitórias" cur={resultsMonthCompare.current.w} prev={resultsMonthCompare.previous.w} previousAvailable={comparisonPreviousAvailable} />
                      <CompareCell label="Empates" cur={resultsMonthCompare.current.d} prev={resultsMonthCompare.previous.d} previousAvailable={comparisonPreviousAvailable} />
                      <CompareCell label="Derrotas" cur={resultsMonthCompare.current.l} prev={resultsMonthCompare.previous.l} previousAvailable={comparisonPreviousAvailable} />
                    </div>
                  </div>
                </>
              )}
            </section>

            {/* Physical performance (last metric section, above historical records) */}
            <section className="mb-8 rounded-2xl border-2 border-border bg-card p-5">
              <div className="mb-1 flex items-center justify-between">
                <h2 className="text-lg font-semibold">Performance física</h2>
                <button
                  onClick={() => setProfileOpen(true)}
                  aria-label="Editar perfil"
                  className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                >
                  <Pencil className="h-4 w-4" />
                </button>
              </div>
              <p className="mb-4 inline-flex items-start gap-1.5 text-xs text-muted-foreground">
                <Info className="mt-0.5 h-3 w-3 shrink-0" />
                Calorias e km são <strong className="mx-1 font-medium text-foreground">estimativas</strong> baseadas em médias dos seus valores brutos. Adicione mais medições do seu smartwatch para refinar.
              </p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <PhysicalStatCard
                  icon={<Flame className="h-4 w-4" />}
                  label="Calorias gastas"
                  value={Math.round(stats.calories).toLocaleString("pt-BR")}
                  hint={`~${physical.cal.mean.toFixed(0)}${physical.cal.std > 0 ? ` ± ${physical.cal.std.toFixed(0)}` : ""} cal / partida${physical.cal.isDefault ? " (padrão)" : ""}`}
                  onEdit={() => setSamplesOpen("calories")}
                  accent
                />
                <PhysicalStatCard
                  icon={<Ruler className="h-4 w-4" />}
                  label="Distância percorrida"
                  value={`${stats.km.toFixed(1).replace(".", ",")} km`}
                  hint={`~${physical.km.mean.toFixed(2).replace(".", ",")}${physical.km.std > 0 ? ` ± ${physical.km.std.toFixed(2).replace(".", ",")}` : ""} km / partida${physical.km.isDefault ? " (padrão)" : ""}`}
                  onEdit={() => setSamplesOpen("distance")}
                />
                <PhysicalCard
                  icon={<Timer className="h-4 w-4" />}
                  label="Tempo jogado"
                  value={`${stats.minutes.toLocaleString("pt-BR")} min`}
                  hint={formatHours(stats.minutes)}
                />
                <BMICard bmi={bmi} onEdit={() => setProfileOpen(true)} />
              </div>
            </section>

          </>
        )}

        <section className="mb-8 rounded-2xl border-2 border-border bg-card p-5">
          <h2 className="mb-4 text-lg font-semibold">Registrar jogo</h2>
          <form onSubmit={addMatch} className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5 text-sm">
              <span className="text-muted-foreground">Data</span>
              <MatchDatePicker value={form.date} onChange={(date) => setForm((current) => ({ ...current, date }))} />
            </div>
            <label className="flex flex-col gap-1.5 text-sm">
              <span className="text-muted-foreground">Tipo</span>
              <select value={form.type}
                onChange={(e) => {
                  const type = e.target.value as MatchType;
                  setForm({ ...form, type, location: type === "quinta" ? QUINTA_LOCATION : "" });
                }}
                className="rounded-lg border-2 border-border bg-input/40 px-3 py-2 text-foreground outline-none focus:border-primary">
                <option value="quinta">Futebol semanal</option>
                <option value="pelada">Pelada eventual</option>
              </select>
            </label>
            <label className="flex flex-col gap-1.5 text-sm sm:col-span-2">
              <span className="text-muted-foreground">Local (opcional)</span>
              <input type="text" placeholder="Ex: Quadra do bairro" value={form.location}
                onChange={(e) => setForm({ ...form, location: e.target.value })}
                className="rounded-lg border-2 border-border bg-input/40 px-3 py-2 text-foreground outline-none focus:border-primary" />
            </label>
            <label className="flex flex-col gap-1.5 text-sm">
              <span className="text-muted-foreground">Gols</span>
              <input type="number" onFocus={(e) => e.target.select()} min={0} value={form.goals}
                onChange={(e) => setForm({ ...form, goals: Number(e.target.value) })}
                className="rounded-lg border-2 border-border bg-input/40 px-3 py-2 text-foreground outline-none focus:border-primary" />
            </label>
            <label className="flex flex-col gap-1.5 text-sm">
              <span className="text-muted-foreground">Assistências</span>
              <input type="number" onFocus={(e) => e.target.select()} min={0} value={form.assists}
                onChange={(e) => setForm({ ...form, assists: Number(e.target.value) })}
                className="rounded-lg border-2 border-border bg-input/40 px-3 py-2 text-foreground outline-none focus:border-primary" />
            </label>
            <label className="flex flex-col gap-1.5 text-sm sm:col-span-2">
              <span className="text-muted-foreground">Duração (minutos)</span>
              <input type="number" onFocus={(e) => e.target.select()} min={1} value={form.duration_minutes}
                onChange={(e) => setForm({ ...form, duration_minutes: Number(e.target.value) })}
                className="rounded-lg border-2 border-border bg-input/40 px-3 py-2 text-foreground outline-none focus:border-primary" />
            </label>
            <div className="sm:col-span-2 rounded-lg border-2 border-dashed border-border bg-background/30 p-3">
              <p className="mb-2 text-xs text-muted-foreground">
                Placar do jogo (opcional, a partir de jun/2026)
              </p>
              <div className="grid grid-cols-2 gap-3">
                <label className="flex flex-col gap-1.5 text-sm">
                  <span className="inline-flex items-center gap-1 text-primary">
                    <Trophy className="h-3.5 w-3.5" /> Meu time
                  </span>
                  <input type="number" onFocus={(e) => e.target.select()} min={0} placeholder="Ex: 4" value={form.my_team_score}
                    onChange={(e) => setForm({ ...form, my_team_score: e.target.value })}
                    className="rounded-lg border-2 border-border bg-input/40 px-3 py-2 text-foreground outline-none focus:border-primary" />
                </label>
                <label className="flex flex-col gap-1.5 text-sm">
                  <span className="text-muted-foreground">Adversário</span>
                  <input type="number" onFocus={(e) => e.target.select()} min={0} placeholder="Ex: 2" value={form.opponent_score}
                    onChange={(e) => setForm({ ...form, opponent_score: e.target.value })}
                    className="rounded-lg border-2 border-border bg-input/40 px-3 py-2 text-foreground outline-none focus:border-primary" />
                </label>
              </div>
            </div>
            <button type="submit"
              className="sm:col-span-2 inline-flex items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2.5 font-medium text-primary-foreground transition-opacity hover:opacity-90">
              <Plus className="h-4 w-4" /> Adicionar jogo
            </button>
          </form>
        </section>

        <section>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-semibold">Histórico</h2>
            <div className="flex flex-wrap items-center gap-2">
              {(
                <button onClick={() => setSummaryOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-md border-2 border-primary/40 bg-primary/10 px-2.5 py-1.5 text-xs font-medium text-primary hover:bg-primary/20">
                  <Sparkles className="h-3.5 w-3.5" /> Resumo de {selectedYear}
                </button>
              )}
              {closedMonths.length > 0 && (
                <select
                  value=""
                  onChange={(e) => { if (e.target.value) setMonthSummaryKey(e.target.value); }}
                  className="rounded-md border-2 border-primary/40 bg-primary/10 px-2.5 py-1.5 text-xs font-medium text-primary outline-none hover:bg-primary/20"
                  aria-label="Resumo do mês"
                >
                  <option value="">✨ Resumo do mês…</option>
                  {closedMonths.map((k) => {
                    const [y, mo] = k.split("-");
                    return (
                      <option key={k} value={k}>
                        {MONTH_FULL[Number(mo) - 1]}/{y}
                      </option>
                    );
                  })}
                </select>
              )}
              {sorted.length > 0 && (

                <button onClick={exportCsv}
                  className="inline-flex items-center gap-1.5 rounded-md border-2 border-border px-2.5 py-1.5 text-xs text-muted-foreground hover:text-foreground">
                  <Download className="h-3.5 w-3.5" /> Exportar CSV
                </button>
              )}
            </div>
          </div>
          {sorted.length > 0 && (
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <div className="relative flex-1 min-w-[180px]">
                <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <input
                  type="text"
                  value={historyQuery}
                  onChange={(e) => setHistoryQuery(e.target.value)}
                  placeholder="Buscar por data ou local…"
                  className="w-full rounded-lg border-2 border-border bg-input/40 py-1.5 pl-8 pr-3 text-sm text-foreground outline-none focus:border-primary"
                />
              </div>
              <select
                value={historyFilter}
                onChange={(e) => setHistoryFilter(e.target.value as typeof historyFilter)}
                className="rounded-lg border-2 border-border bg-input/40 px-3 py-1.5 text-sm text-foreground outline-none focus:border-primary"
              >
                <option value="all">Todos os tipos</option>
                <option value="quinta">Futebol semanal</option>
                <option value="pelada">Pelada</option>
                <option value="W">Só vitórias</option>
                <option value="D">Só empates</option>
                <option value="L">Só derrotas</option>
              </select>
            </div>
          )}
          {sorted.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {matches.length === 0 ? "Nenhum jogo registrado ainda." : "Nenhum jogo neste período."}
            </p>
          ) : historySorted.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nenhum jogo com esses filtros.</p>
          ) : (
            <ul className="space-y-2">
              {historySorted.map((m) => (
                <MatchRow key={m.id} match={m}
                  onSave={saveMatchStats}
                  onRequestRemove={() => setConfirmDelete(m)} />
              ))}
            </ul>
          )}
        </section>
      </div>

      {/* Delete confirmation */}
      <AlertDialog open={!!confirmDelete} onOpenChange={(o) => !o && setConfirmDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remover jogo?</AlertDialogTitle>
            <AlertDialogDescription>
              {confirmDelete && (
                <>Jogo de <strong>{formatDate(confirmDelete.date)}</strong> com {confirmDelete.goals} gol(s) e {confirmDelete.assists} assistência(s).</>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (confirmDelete) removeMatch(confirmDelete.id);
                setConfirmDelete(null);
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Remover
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <ProfileDialog
        open={profileOpen}
        onOpenChange={setProfileOpen}
        profile={profile}
        onSave={saveProfile}
      />

      <SamplesDialog
        kind={samplesOpen}
        onOpenChange={(o) => { if (!o) setSamplesOpen(null); }}
        samples={samples.filter((s) => s.kind === samplesOpen)}
        defaultValue={samplesOpen === "calories" ? DEFAULT_CAL_PER_GAME : DEFAULT_KM_PER_GAME}
        onAdd={(v, n) => samplesOpen && addSample(samplesOpen, v, n)}
        onRemove={removeSample}
      />

      <SummaryDialog open={summaryOpen} onOpenChange={setSummaryOpen} summary={yearSummary} />
      <SummaryDialog
        open={!!monthSummaryKey}
        onOpenChange={(o) => !o && setMonthSummaryKey(null)}
        summary={monthSummary}
      />
    </main>
  );
}

// ---- Components ----

function useCountUp(value: number, duration = 700) {
  const [display, setDisplay] = useState(value);
  const displayRef = useRef(value);
  useEffect(() => {
    displayRef.current = display;
  }, [display]);
  useEffect(() => {
    const from = displayRef.current;
    const to = value;
    if (from === to) return;
    const start = performance.now();
    let raf = 0;
    const tick = (t: number) => {
      const p = Math.min(1, (t - start) / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      const next = p < 1 ? from + (to - from) * eased : to;
      displayRef.current = next;
      setDisplay(next);
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, duration]);
  return display;
}

function StatCard({
  label, value, accent, highlight, small, sub,
}: {
  label: string; value: number | string; accent?: boolean; highlight?: boolean; small?: boolean; sub?: string;
}) {
  const animate = typeof value === "number" && Number.isFinite(value);
  const displayed = useCountUp(animate ? value : 0);
  return (
    <div className={`rounded-2xl border p-4 transition-colors ${highlight ? "border-primary/40 bg-primary/10" : "border-border bg-card"}`}>
      <p className="text-xs uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className={`mt-1 font-bold tabular-nums ${small ? "text-2xl" : "text-3xl"} ${accent || highlight ? "text-primary" : "text-foreground"}`}>
        {animate ? Math.round(displayed).toLocaleString("pt-BR") : value}
      </p>
      {sub && <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">{sub}</p>}
    </div>
  );
}

function PeriodFilterBar({
  period, onChange, months, className = "",
}: {
  period: PeriodKey;
  onChange: (p: PeriodKey) => void;
  months: string[];
  className?: string;
}) {
  const isMonth = typeof period === "string" && period.startsWith("m:");
  return (
    <div className={`flex flex-wrap items-center gap-2 ${className}`}>
      <Filter className="h-3.5 w-3.5 text-muted-foreground" />
      {PERIOD_OPTIONS.map((p) => (
        <button
          key={p.key}
          onClick={() => onChange(p.key)}
          className={`rounded-full border px-3 py-1 text-xs transition-colors ${
            period === p.key
              ? "border-primary bg-primary/15 text-primary"
              : "border-border text-muted-foreground hover:text-foreground"
          }`}
        >
          {p.label}
        </button>
      ))}
      {months.length > 0 && (
        <select
          value={isMonth ? period : ""}
          onChange={(e) => { if (e.target.value) onChange(e.target.value as PeriodKey); }}
          className={`rounded-full border px-3 py-1 text-xs outline-none transition-colors ${
            isMonth
              ? "border-primary bg-primary/15 text-primary"
              : "border-border bg-transparent text-muted-foreground hover:text-foreground"
          }`}
        >
          <option value="">Mês específico…</option>
          {months.map((k) => {
            const [y, mo] = k.split("-");
            return (
              <option key={k} value={`m:${k}`}>
                {MONTH_FULL[Number(mo) - 1]}/{y}
              </option>
            );
          })}
        </select>
      )}
    </div>
  );
}

function ResultSplitChart({
  d,
}: {
  d: Record<"W" | "D" | "L", { games: number; goals: number; assists: number; gPerGame: number; aPerGame: number; gaPerGame: number }>;
}) {
  const rows: { key: "W" | "D" | "L"; label: string }[] = [
    { key: "W", label: "Vitórias" },
    { key: "D", label: "Empates" },
    { key: "L", label: "Derrotas" },
  ];
  const max = Math.max(
    0.01,
    ...rows.map((r) => Math.max(d[r.key].gPerGame, d[r.key].aPerGame)),
  );
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-4 text-xs">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm bg-primary" /> Gols / jogo
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm bg-accent" /> Assist. / jogo
        </span>
      </div>
      {rows.map((r) => {
        const s = d[r.key];
        return (
          <div key={r.key}>
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <span className="text-base font-bold text-foreground">
                {r.label}{" "}
                <span className="text-xs font-medium text-muted-foreground">({s.games} jogos)</span>
              </span>
              <span className="text-sm font-semibold tabular-nums text-foreground">
                {s.games ? `${s.gaPerGame.toFixed(2)} G+A / jogo` : "—"}
              </span>
            </div>

            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <div className="h-3.5 flex-1 overflow-hidden rounded-sm bg-muted/40">
                  <div className="h-full rounded-sm bg-primary" style={{ width: `${(s.gPerGame / max) * 100}%` }} />
                </div>
                <span className="w-10 text-right text-xs tabular-nums text-primary">{s.gPerGame.toFixed(2)}</span>
              </div>
              <div className="flex items-center gap-2">
                <div className="h-3.5 flex-1 overflow-hidden rounded-sm bg-muted/40">
                  <div className="h-full rounded-sm bg-accent" style={{ width: `${(s.aPerGame / max) * 100}%` }} />
                </div>
                <span className="w-10 text-right text-xs tabular-nums text-accent">{s.aPerGame.toFixed(2)}</span>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function PhysicalCard({
  icon, label, value, hint, accent,
}: { icon: React.ReactNode; label: string; value: string; hint?: string; accent?: boolean }) {
  return (
    <div className={`rounded-xl border p-4 ${accent ? "border-primary/40 bg-primary/5" : "border-border bg-background/40"}`}>
      <p className={`inline-flex items-center gap-1.5 text-xs uppercase tracking-wide ${accent ? "text-primary" : "text-muted-foreground"}`}>
        {icon} {label}
      </p>
      <p className={`mt-1.5 text-2xl font-bold tabular-nums ${accent ? "text-primary" : "text-foreground"}`}>{value}</p>
      {hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

function PhysicalStatCard({
  icon, label, value, hint, onEdit, accent,
}: { icon: React.ReactNode; label: string; value: string; hint?: string; onEdit: () => void; accent?: boolean }) {
  return (
    <div className={`relative rounded-xl border p-4 ${accent ? "border-primary/40 bg-primary/5" : "border-border bg-background/40"}`}>
      <button
        onClick={onEdit}
        aria-label="Ver valores brutos"
        className="absolute right-2 top-2 rounded-md p-1 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
      >
        <Pencil className="h-3.5 w-3.5" />
      </button>
      <p className={`inline-flex items-center gap-1.5 text-xs uppercase tracking-wide ${accent ? "text-primary" : "text-muted-foreground"}`}>
        {icon} {label}
      </p>
      <p className={`mt-1.5 text-2xl font-bold tabular-nums ${accent ? "text-primary" : "text-foreground"}`}>{value}</p>
      {hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

function BMICard({ bmi, onEdit }: { bmi: { value: number; label: string; tone: "ok" | "warn" | "bad" } | null; onEdit: () => void }) {
  if (!bmi) {
    return (
      <button onClick={onEdit} className="rounded-xl border-2 border-dashed border-border bg-background/40 p-4 text-left transition-colors hover:border-primary/60">
        <p className="inline-flex items-center gap-1.5 text-xs uppercase tracking-wide text-muted-foreground">
          <Activity className="h-4 w-4" /> IMC
        </p>
        <p className="mt-1.5 text-sm text-muted-foreground">Toque para inserir altura e peso</p>
      </button>
    );
  }
  const toneClass =
    bmi.tone === "ok" ? "text-primary" : bmi.tone === "warn" ? "text-foreground" : "text-destructive";
  return (
    <div className="rounded-xl border-2 border-border bg-background/40 p-4">
      <p className="inline-flex items-center gap-1.5 text-xs uppercase tracking-wide text-muted-foreground">
        <Activity className="h-4 w-4" /> IMC
      </p>
      <p className={`mt-1.5 text-2xl font-bold tabular-nums ${toneClass}`}>{bmi.value.toFixed(1)}</p>
      <p className="mt-1 text-xs text-muted-foreground">{bmi.label}</p>
    </div>
  );
}

function SequenceCard({ label, current, best, highlight }: { label: string; current: number; best: number; highlight?: boolean }) {
  return (
    <div className={`rounded-xl border p-4 ${highlight ? "border-primary/40 bg-primary/5" : "border-border bg-background/40"}`}>
      <p className="text-xs uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className={`mt-1.5 text-2xl font-bold tabular-nums ${current > 0 ? "text-primary" : "text-muted-foreground"}`}>
        {current}<span className="text-sm font-normal text-muted-foreground"> atual</span>
      </p>
      <p className="mt-1 text-xs text-muted-foreground">Recorde: {best}</p>
    </div>
  );
}

function RecentCard({
  label, total, recentAvg, periodAvg, accent, highlight, className = "",
}: {
  label: string; total: number; recentAvg: number; periodAvg: number;
  accent?: boolean; highlight?: boolean; className?: string;
}) {
  const displayed = useCountUp(total);
  const diff = recentAvg - periodAvg;
  const up = diff > 0.01;
  const down = diff < -0.01;
  return (
    <div className={`rounded-2xl border p-4 transition-colors ${highlight ? "border-primary/40 bg-primary/10" : "border-border bg-card"} ${className}`}>
      <p className="text-xs uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className={`mt-1 text-3xl font-bold tabular-nums ${accent || highlight ? "text-primary" : "text-foreground"}`}>
        {Math.round(displayed).toLocaleString("pt-BR")}
      </p>
      <p className="mt-1 flex items-baseline gap-1.5 text-xs tabular-nums text-muted-foreground">
        <span>{recentAvg.toFixed(2)}/jogo</span>
        <span className={`inline-flex items-center gap-0.5 ${up ? "text-primary" : down ? "text-destructive" : ""}`}>
          {up ? <TrendingUp className="h-3 w-3" /> : down ? <TrendingDown className="h-3 w-3" /> : null}
          {diff >= 0 ? "+" : ""}{diff.toFixed(2)}
        </span>
      </p>
      <p className="text-[10px] tabular-nums text-muted-foreground">média do período: {periodAvg.toFixed(2)}/jogo</p>
    </div>
  );
}

function CompareCell({ label, cur, prev, previousAvailable = true }: { label: string; cur: number; prev: number; previousAvailable?: boolean }) {
  const diff = cur - prev;
  const pct = prev > 0 ? Math.round((diff / prev) * 100) : cur > 0 ? 100 : 0;
  const up = previousAvailable && diff > 0;
  const down = previousAvailable && diff < 0;
  return (
    <div className="rounded-xl border-2 border-border bg-background/40 p-4 text-center">
      <p className="text-xs uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className="mt-1 text-2xl font-bold tabular-nums text-foreground">{cur}</p>
      <p className={`mt-1 inline-flex items-center gap-0.5 text-xs ${up ? "text-primary" : down ? "text-destructive" : "text-muted-foreground"}`}>
        {up ? <TrendingUp className="h-3 w-3" /> : down ? <TrendingDown className="h-3 w-3" /> : null}
        {previousAvailable && prev > 0 ? `${pct > 0 ? "+" : ""}${pct}%` : "—"}
      </p>
      <p className="text-[10px] text-muted-foreground">{previousAvailable ? `vs ${prev}` : "Mês anterior fora do período"}</p>
    </div>
  );
}

function DistributionDonut({ d }: { d: { total: number; onlyGoal: number; goalAndAssist: number; onlyAssist: number; blank: number } }) {
  const segs = [
    { label: "Só gol(s)", value: d.onlyGoal, color: "var(--primary)" },
    { label: "Gol(s) + assist.", value: d.goalAndAssist, color: "color-mix(in oklab, var(--primary) 55%, white)" },
    { label: "Só assist.", value: d.onlyAssist, color: "var(--accent)" },
    { label: "Em branco", value: d.blank, color: "var(--muted-foreground)" },
  ];
  const size = 140, stroke = 18, r = (size - stroke) / 2, c = 2 * Math.PI * r;
  let offset = 0;
  return (
    <div className="flex flex-wrap items-center gap-6">
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="shrink-0">
        <circle cx={size/2} cy={size/2} r={r} fill="none" className="stroke-muted" strokeWidth={stroke} />
        {segs.map((s, i) => {
          const frac = d.total ? s.value / d.total : 0;
          const len = frac * c;
          const dasharray = `${len} ${c - len}`;
          const dashoffset = -offset;
          offset += len;
          return (
            <circle key={i} cx={size/2} cy={size/2} r={r} fill="none"
              stroke={s.color} strokeWidth={stroke}
              strokeDasharray={dasharray} strokeDashoffset={dashoffset}
              transform={`rotate(-90 ${size/2} ${size/2})`} />
          );
        })}
        <text x={size/2} y={size/2 - 4} textAnchor="middle" className="fill-foreground" style={{ fontSize: 18, fontWeight: 700 }}>
          {d.total}
        </text>
        <text x={size/2} y={size/2 + 14} textAnchor="middle" className="fill-muted-foreground" style={{ fontSize: 10 }}>
          jogos
        </text>
      </svg>
      <div className="flex flex-col gap-2 text-sm">
        {segs.map((s, i) => {
          const pct = d.total ? Math.round((s.value / d.total) * 100) : 0;
          return (
            <div key={i} className="flex items-center gap-2">
              <span className="h-3 w-3 rounded-sm" style={{ background: s.color }} />
              <span className="text-foreground">{s.label}</span>
              <span className="text-muted-foreground">— {s.value} ({pct}%)</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function SamplesDialog({
  kind, onOpenChange, samples, defaultValue, onAdd, onRemove,
}: {
  kind: "calories" | "distance" | null;
  onOpenChange: (o: boolean) => void;
  samples: Sample[];
  defaultValue: number;
  onAdd: (value: number, note: string) => void;
  onRemove: (id: string) => void;
}) {
  const [value, setValue] = useState("");
  const [note, setNote] = useState("");
  useEffect(() => { if (kind) { setValue(""); setNote(""); } }, [kind]);
  if (!kind) return null;
  const isCal = kind === "calories";
  const unit = isCal ? "cal" : "km";
  const title = isCal ? "Calorias por partida" : "Distância por partida";
  const placeholder = isCal ? "Ex: 681" : "Ex: 4.30";
  const values = samples.map((s) => s.value);
  const total = values.reduce((a, b) => a + b, 0);
  const mean = values.length ? total / values.length : defaultValue;
  const std = values.length > 1
    ? Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / (values.length - 1))
    : 0;
  return (
    <AlertDialog open={!!kind} onOpenChange={onOpenChange}>
      <AlertDialogContent className="max-w-lg max-h-[90dvh] overflow-y-auto">
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>
            Adicione medições do seu smartwatch para que a média seja calculada com base nos seus dados reais. Quanto mais valores, mais precisa fica a estimativa.
          </AlertDialogDescription>
        </AlertDialogHeader>

        <div className="rounded-xl border-2 border-border bg-background/40 p-3 text-sm">
          {values.length === 0 ? (
            <p className="text-muted-foreground">
              Sem medições ainda. Usando valor padrão de <strong className="text-foreground">{defaultValue.toString().replace(".", ",")} {unit}</strong> por partida.
            </p>
          ) : (
            <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
              <span className="text-foreground">
                Média: <strong className="text-primary">{isCal ? mean.toFixed(1).replace(".", ",") : mean.toFixed(2).replace(".", ",")} {unit}</strong>
              </span>
              {std > 0 && (
                <span className="text-muted-foreground">
                  ± {isCal ? std.toFixed(1).replace(".", ",") : std.toFixed(2).replace(".", ",")}
                </span>
              )}
              <span className="text-muted-foreground">
                · {values.length} medição{values.length > 1 ? "ões" : ""}
              </span>
              <span className="text-muted-foreground">
                · total {isCal ? Math.round(total).toLocaleString("pt-BR") : total.toFixed(2).replace(".", ",")} {unit}
              </span>
            </div>
          )}
        </div>

        <div className="space-y-2">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Adicionar nova medição</p>
          <div className="flex flex-wrap gap-2">
            <input
              type="number" step={isCal ? "1" : "0.01"} min={0}
              value={value} onChange={(e) => setValue(e.target.value)}
              placeholder={placeholder}
              className="w-28 rounded-lg border-2 border-border bg-input/40 px-3 py-2 text-sm outline-none focus:border-primary"
            />
            <input
              type="text" value={note} onChange={(e) => setNote(e.target.value)}
              placeholder="Nota (opcional)"
              className="min-w-0 flex-1 rounded-lg border-2 border-border bg-input/40 px-3 py-2 text-sm outline-none focus:border-primary"
            />
            <button
              onClick={() => {
                const v = Number(value.replace(",", "."));
                if (!v || v <= 0) { toast.error("Informe um valor válido"); return; }
                onAdd(v, note);
                setValue(""); setNote("");
              }}
              className="inline-flex items-center gap-1 rounded-lg bg-primary px-3 py-2 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90"
            >
              <Plus className="h-3.5 w-3.5" /> Salvar
            </button>
          </div>
        </div>

        {samples.length > 0 && (
          <div className="max-h-56 space-y-1.5 overflow-y-auto">
            {samples.map((s) => (
              <div key={s.id} className="flex items-center justify-between gap-2 rounded-lg border-2 border-border bg-background/40 px-3 py-2 text-sm">
                <div className="min-w-0">
                  <span className="font-medium tabular-nums">
                    {isCal ? s.value.toFixed(0) : s.value.toFixed(2).replace(".", ",")} {unit}
                  </span>
                  {s.note && <span className="ml-2 text-xs text-muted-foreground">— {s.note}</span>}
                </div>
                <button
                  onClick={() => onRemove(s.id)} aria-label="Remover"
                  className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-secondary hover:text-destructive"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}

        <AlertDialogFooter>
          <AlertDialogCancel>Fechar</AlertDialogCancel>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function EmptyState() {
  return (
    <div className="rounded-2xl border-2 border-dashed border-border bg-card p-8 text-center">
      <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-primary/15 text-primary">
        <Trophy className="h-7 w-7" />
      </div>
      <h2 className="text-lg font-semibold">Comece registrando seu primeiro jogo</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Suas métricas, sequências e calorias aparecem aqui assim que você adicionar uma partida.
      </p>
    </div>
  );
}

function formatHours(min: number) {
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h === 0) return `${m} min`;
  return `${h}h ${m}min`;
}

function formatDate(iso: string) {
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}

function BestMatchCard({
  label, value, date, accent, highlight, record, danger, score,
}: {
  label: string; value: number; date: string;
  accent?: boolean; highlight?: boolean; record?: boolean; danger?: boolean; score?: string;
}) {
  return (
    <div className={`relative rounded-2xl border p-4 ${
      highlight ? "border-primary/40 bg-primary/10"
      : danger ? "border-destructive/40 bg-destructive/10"
      : "border-border bg-card"
    }`}>
      {record && (
        <span className="absolute -top-2 -right-2 inline-flex items-center gap-1 rounded-full bg-primary px-2 py-0.5 text-[10px] font-semibold text-primary-foreground shadow">
          🏆 Recorde
        </span>
      )}
      <p className="text-xs uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className={`mt-1 text-2xl font-bold ${
        danger ? "text-destructive"
        : (accent || highlight) ? "text-primary"
        : "text-foreground"
      }`}>
        {danger ? "-" : ""}{value}
        {score && <span className="ml-2 text-sm font-normal text-muted-foreground">({score})</span>}
      </p>
      <p className="mt-2 inline-flex items-center gap-1.5 text-sm font-medium text-foreground">
        <Calendar className={`h-3.5 w-3.5 ${danger ? "text-destructive" : "text-primary"}`} /> {formatDate(date)}
      </p>
    </div>
  );
}

function DecisiveMatchCard({
  label, item, accent,
}: {
  label: string;
  item: {
    m: Match; participations: number; teamGoals: number;
    margin: number; surplus: number; decided: boolean;
  };
  accent?: boolean;
}) {
  return (
    <div className={`rounded-2xl border-2 p-4 ${accent ? "border-primary/40 bg-primary/10" : "border-border bg-card"}`}>
      <p className="text-xs uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className={`mt-1 text-2xl font-bold tabular-nums ${accent ? "text-primary" : "text-foreground"}`}>
        {item.participations} participações
        <span className="ml-2 text-sm font-normal text-muted-foreground">
          margem {item.margin}
        </span>

      </p>
      <p className="mt-2 inline-flex items-center gap-1.5 text-sm font-medium text-foreground">
        <Calendar className={`h-3.5 w-3.5 ${accent ? "text-primary" : "text-muted-foreground"}`} />
        {formatDate(item.m.date)}
      </p>
      <p className="mt-1 text-xs text-muted-foreground tabular-nums">
        Vitória {item.m.my_team_score}–{item.m.opponent_score} · {item.m.goals}G {item.m.assists}A
        {" "}= {item.participations} participações · {item.m.goals} de {item.teamGoals} gols do time
      </p>

    </div>
  );
}



function MatchRow({
  match, onSave, onRequestRemove,
}: {
  match: Match;
  onSave: (
    id: string, goals: number, assists: number,
    myScore: number | null, oppScore: number | null,
    type: MatchType, location: string,
  ) => Promise<boolean>;
  onRequestRemove: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [goals, setGoals] = useState(match.goals);
  const [assists, setAssists] = useState(match.assists);
  const [myScore, setMyScore] = useState<string>(match.my_team_score?.toString() ?? "");
  const [oppScore, setOppScore] = useState<string>(match.opponent_score?.toString() ?? "");
  const [type, setType] = useState<MatchType>(match.type);
  const [location, setLocation] = useState(match.location ?? "");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!editing) {
      setType(match.type); setLocation(match.location ?? "");
      setGoals(match.goals); setAssists(match.assists);
      setMyScore(match.my_team_score?.toString() ?? "");
      setOppScore(match.opponent_score?.toString() ?? "");
    }
  }, [match.goals, match.assists, match.my_team_score, match.opponent_score, match.type, match.location, editing]);

  async function handleSave() {
    setSaving(true);
    const hasMy = myScore.trim() !== "";
    const hasOpp = oppScore.trim() !== "";
    if (hasMy !== hasOpp) {
      toast.error("Preencha os dois placares ou deixe ambos em branco");
      setSaving(false);
      return;
    }
    const ok = await onSave(
      match.id, goals, assists,
      hasMy ? Number(myScore) : null,
      hasOpp ? Number(oppScore) : null,
      type, location,
    );
    setSaving(false);
    if (ok) setEditing(false);
  }

  function handleCancel() {
    setType(match.type); setLocation(match.location ?? "");
    setGoals(match.goals); setAssists(match.assists);
    setMyScore(match.my_team_score?.toString() ?? "");
    setOppScore(match.opponent_score?.toString() ?? "");
    setEditing(false);
  }

  const result = matchResult(match);
  const resultBadge = result === "W"
    ? { label: "V", cls: "bg-primary/20 text-primary" }
    : result === "L"
    ? { label: "D", cls: "bg-destructive/20 text-destructive" }
    : result === "D"
    ? { label: "E", cls: "bg-muted text-muted-foreground" }
    : null;

  return (
    <li className="flex items-center justify-between gap-3 rounded-xl border-2 border-border bg-card px-3 py-2 transition-all hover:border-primary/50 hover:bg-primary/[0.02]">
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <p className="text-xs font-medium text-foreground">{formatDate(match.date)}</p>
            {resultBadge && !editing && (
              <span className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${resultBadge.cls}`}>
                {resultBadge.label} {match.my_team_score}–{match.opponent_score}
              </span>
            )}
          </div>
          {editing && (
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
              <select value={type} aria-label="Tipo de jogo"
                onChange={(e) => {
                  const t = e.target.value as MatchType;
                  setType(t);
                  if (t === "quinta" && !location.trim()) setLocation(QUINTA_LOCATION);
                }}
                className="rounded-md border-2 border-border bg-input/40 px-1 py-0.5 text-foreground outline-none focus:border-primary">
                <option value="quinta">Futebol semanal</option>
                <option value="pelada">Pelada eventual</option>
              </select>
              <input type="text" value={location} aria-label="Quadra" placeholder="Quadra"
                onChange={(e) => setLocation(e.target.value)}
                className="min-w-0 flex-1 rounded-md border-2 border-border bg-input/40 px-1.5 py-0.5 text-foreground outline-none focus:border-primary" />
            </div>
          )}
          {!editing && match.location && (
            <p className="truncate text-[11px] leading-tight text-muted-foreground">{match.location}</p>
          )}
          {editing && (
            <div className="mt-1.5 flex items-center gap-1.5 text-[11px]">
              <span className="text-primary">Meu time</span>
              <input type="number" onFocus={(e) => e.target.select()} min={0} value={myScore}
                onChange={(e) => setMyScore(e.target.value)}
                placeholder="—"
                className="w-11 rounded-md border-2 border-border bg-input/40 px-1 py-0.5 text-center text-foreground outline-none focus:border-primary" />
              <span className="text-muted-foreground">x</span>
              <input type="number" onFocus={(e) => e.target.select()} min={0} value={oppScore}
                onChange={(e) => setOppScore(e.target.value)}
                placeholder="—"
                className="w-11 rounded-md border-2 border-border bg-input/40 px-1 py-0.5 text-center text-foreground outline-none focus:border-primary" />
              <span className="text-muted-foreground">Adversário</span>
            </div>
          )}
        </div>
      </div>
      <div className="flex items-center gap-2 text-sm">
        <span className="inline-flex items-center gap-1 text-primary">
          <Target className="h-3.5 w-3.5" aria-label="Gols" />
          {editing ? (
            <input type="number" onFocus={(e) => e.target.select()} min={0} value={goals} onChange={(e) => setGoals(Number(e.target.value))}
              className="w-11 rounded-md border-2 border-border bg-input/40 px-1 py-0.5 text-center text-foreground outline-none focus:border-primary" />
          ) : (
            <span className="w-5 text-center text-xs font-medium tabular-nums">{match.goals}</span>
          )}
        </span>
        <span className="inline-flex items-center gap-1 text-accent">
          <Handshake className="h-3.5 w-3.5" aria-label="Assistências" />
          {editing ? (
            <input type="number" onFocus={(e) => e.target.select()} min={0} value={assists} onChange={(e) => setAssists(Number(e.target.value))}
              className="w-11 rounded-md border-2 border-border bg-input/40 px-1 py-0.5 text-center text-foreground outline-none focus:border-primary" />
          ) : (
            <span className="w-5 text-center text-xs font-medium tabular-nums">{match.assists}</span>
          )}
        </span>
        {editing ? (
          <>
            <button onClick={handleSave} disabled={saving} aria-label="Salvar"
              className="rounded-md p-1 text-primary transition-colors hover:bg-primary/10 disabled:opacity-50">
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
            </button>
            <button onClick={handleCancel} disabled={saving} aria-label="Cancelar"
              className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground">
              <X className="h-3.5 w-3.5" />
            </button>
          </>
        ) : (
          <>
            <button onClick={() => setEditing(true)} aria-label="Editar"
              className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground">
              <Pencil className="h-3.5 w-3.5" />
            </button>
            <button onClick={onRequestRemove} aria-label="Remover"
              className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-secondary hover:text-destructive">
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </>
        )}
      </div>
    </li>
  );
}


function ProfileDialog({
  open, onOpenChange, profile, onSave,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  profile: Profile;
  onSave: (height: number, weight: number) => void;
}) {
  const [height, setHeight] = useState<string>(profile.height_cm?.toString() ?? "");
  const [weight, setWeight] = useState<string>(profile.weight_kg?.toString() ?? "");
  useEffect(() => {
    setHeight(profile.height_cm?.toString() ?? "");
    setWeight(profile.weight_kg?.toString() ?? "");
  }, [profile, open]);
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Meu perfil</AlertDialogTitle>
          <AlertDialogDescription>
            Usamos altura e peso só para calcular o seu IMC.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1.5 text-sm">
            <span className="text-muted-foreground">Altura (cm)</span>
            <input type="number" onFocus={(e) => e.target.select()} min={50} max={250} value={height}
              onChange={(e) => setHeight(e.target.value)}
              placeholder="175"
              className="rounded-lg border-2 border-border bg-input/40 px-3 py-2 text-foreground outline-none focus:border-primary" />
          </label>
          <label className="flex flex-col gap-1.5 text-sm">
            <span className="text-muted-foreground">Peso (kg)</span>
            <input type="number" onFocus={(e) => e.target.select()} min={20} max={300} step="0.1" value={weight}
              onChange={(e) => setWeight(e.target.value)}
              placeholder="78.5"
              className="rounded-lg border-2 border-border bg-input/40 px-3 py-2 text-foreground outline-none focus:border-primary" />
          </label>
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancelar</AlertDialogCancel>
          <AlertDialogAction
            onClick={(e) => {
              e.preventDefault();
              const h = Number(height), w = Number(weight);
              if (!h || !w || h < 50 || h > 250 || w < 20 || w > 300) {
                toast.error("Informe altura (50–250 cm) e peso (20–300 kg) válidos");
                return;
              }
              onSave(h, w);
            }}
          >
            Salvar
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function shortDate(iso: string) {
  const [, m, d] = iso.split("-");
  return `${d}/${m}`;
}

function LineChart({ data }: { data: { date: string; goals: number; assists: number; rolling?: number }[] }) {
  const width = 600;
  const height = 240;
  const padding = { top: 16, right: 16, bottom: 28, left: 28 };
  const innerW = width - padding.left - padding.right;
  const innerH = height - padding.top - padding.bottom;
  const maxY = Math.max(3, ...data.flatMap((d) => [d.goals, d.assists, d.rolling ?? 0]));
  const stepX = data.length > 1 ? innerW / (data.length - 1) : 0;
  const pointsFor = (key: "goals" | "assists") =>
    data.map((d, i) => ({
      x: padding.left + i * stepX,
      y: padding.top + innerH - (d[key] / maxY) * innerH,
    }));
  const goalsPts = pointsFor("goals");
  const assistsPts = pointsFor("assists");
  const OFFSET = 2.5;
  const goalsAdj = goalsPts.map((p, i) => ({ x: p.x, y: data[i].goals === data[i].assists ? p.y - OFFSET : p.y }));
  const assistsAdj = assistsPts.map((p, i) => ({ x: p.x, y: data[i].goals === data[i].assists ? p.y + OFFSET : p.y }));
  const rollingPts = data.some((d) => typeof d.rolling === "number")
    ? data.map((d, i) => ({
        x: padding.left + i * stepX,
        y: padding.top + innerH - ((d.rolling ?? 0) / maxY) * innerH,
      }))
    : null;
  const toPath = (pts: { x: number; y: number }[]) =>
    pts.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  const yTicks = Array.from({ length: maxY + 1 }, (_, i) => i);
  return (
    <div className="w-full">
      <div className="mb-3 flex flex-wrap items-center gap-4 text-xs">
        <span className="inline-flex items-center gap-1.5 text-muted-foreground">
          <span className="h-2.5 w-2.5 rounded-full bg-primary" /> Gols
        </span>
        <span className="inline-flex items-center gap-1.5 text-muted-foreground">
          <span className="h-2.5 w-2.5 rounded-full bg-accent" /> Assistências
        </span>
        {rollingPts && (
          <span className="inline-flex items-center gap-1.5 text-muted-foreground">
            <span className="inline-block h-0 w-4 border-t-2 border-dashed border-foreground/70" />
            Média móvel G+A (5 jogos)
          </span>
        )}
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full" role="img" aria-label="Gráfico de gols e assistências por semana">
        {yTicks.map((t) => {
          const y = padding.top + innerH - (t / maxY) * innerH;
          return (
            <g key={t}>
              <line x1={padding.left} x2={width - padding.right} y1={y} y2={y}
                className="stroke-border" strokeDasharray="3 4" strokeWidth={1} />
              <text x={padding.left - 6} y={y + 3} textAnchor="end" className="fill-muted-foreground" style={{ fontSize: 10 }}>{t}</text>
            </g>
          );
        })}
        {data.length > 0 && (
          <>
            <text x={padding.left} y={height - 8} className="fill-muted-foreground" style={{ fontSize: 10 }}>{shortDate(data[0].date)}</text>
            <text x={width - padding.right} y={height - 8} textAnchor="end" className="fill-muted-foreground" style={{ fontSize: 10 }}>{shortDate(data[data.length - 1].date)}</text>
          </>
        )}
        {rollingPts && (
          <path d={toPath(rollingPts)} fill="none"
            className="stroke-foreground/70" strokeWidth={1.8}
            strokeDasharray="5 4" strokeLinejoin="round" strokeLinecap="round" />
        )}
        <path d={toPath(assistsAdj)} fill="none" className="stroke-accent" strokeWidth={2.5} strokeLinejoin="round" strokeLinecap="round" />
        <path d={toPath(goalsAdj)} fill="none" className="stroke-primary" strokeWidth={2.5} strokeLinejoin="round" strokeLinecap="round" />
        {assistsAdj.map((p, i) => (<circle key={`a-${i}`} cx={p.x} cy={p.y} r={3} className="fill-accent" />))}
        {goalsAdj.map((p, i) => (<circle key={`g-${i}`} cx={p.x} cy={p.y} r={3} className="fill-primary" />))}
      </svg>
    </div>
  );
}

function MonthlyBarChart({
  data,
}: {
  data: { key: string; label: string; goals: number; assists: number }[];
}) {
  const width = 600;
  const height = 220;
  const padding = { top: 16, right: 12, bottom: 32, left: 28 };
  const innerW = width - padding.left - padding.right;
  const innerH = height - padding.top - padding.bottom;
  const maxY = Math.max(3, ...data.flatMap((d) => [d.goals, d.assists]));
  const groupW = data.length ? innerW / data.length : 0;
  const barW = Math.min(18, (groupW - 6) / 2);
  const yTicks = Array.from({ length: maxY + 1 }, (_, i) => i);
  return (
    <div className="w-full">
      <div className="mb-3 flex flex-wrap items-center gap-4 text-xs">
        <span className="inline-flex items-center gap-1.5 text-muted-foreground">
          <span className="h-2.5 w-2.5 rounded-sm bg-primary" /> Gols
        </span>
        <span className="inline-flex items-center gap-1.5 text-muted-foreground">
          <span className="h-2.5 w-2.5 rounded-sm bg-accent" /> Assistências
        </span>
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full" role="img" aria-label="Histograma de gols e assistências por mês">
        {yTicks.map((t) => {
          const y = padding.top + innerH - (t / maxY) * innerH;
          return (
            <g key={t}>
              <line x1={padding.left} x2={width - padding.right} y1={y} y2={y}
                className="stroke-border" strokeDasharray="3 4" strokeWidth={1} />
              <text x={padding.left - 6} y={y + 3} textAnchor="end" className="fill-muted-foreground" style={{ fontSize: 10 }}>{t}</text>
            </g>
          );
        })}
        {data.map((d, i) => {
          const cx = padding.left + i * groupW + groupW / 2;
          const gH = (d.goals / maxY) * innerH;
          const aH = (d.assists / maxY) * innerH;
          const gx = cx - barW - 1;
          const ax = cx + 1;
          return (
            <g key={d.key}>
              <rect x={gx} y={padding.top + innerH - gH} width={barW} height={gH} rx={2} className="fill-primary" />
              <rect x={ax} y={padding.top + innerH - aH} width={barW} height={aH} rx={2} className="fill-accent" />
              <text x={cx} y={height - 14} textAnchor="middle" className="fill-muted-foreground" style={{ fontSize: 10 }}>{d.label}</text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function SummaryDialog({
  open, onOpenChange, summary,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  summary: Summary | null;
}) {
  async function shareSummary() {
    if (!summary) return;
    const text =
      `⚽ Meu Placar — ${summary.label}\n` +
      `${summary.games} jogos · ${summary.goals} gols · ${summary.assists} assistências (${summary.ga} participações)\n` +
      `${summary.gPerGame.toFixed(2)} gols/jogo · ${summary.aPerGame.toFixed(2)} assistências/jogo · ${(summary.gPerGame + summary.aPerGame).toFixed(2)} G+A/jogo\n` +
      `${summary.minutes} minutos · ~${summary.km.toFixed(1)} km · ~${summary.calories.toFixed(0)} kcal (estimativas baseadas nas médias atuais)\n` +
      (summary.bestMonthLabel ? `Melhor mês: ${summary.bestMonthLabel}\n` : "") +
      (summary.resultsTotal ? `Resultados: ${summary.w}V ${summary.d}E ${summary.l}D\n` : "") +
      `Melhor partida: ${summary.best.goals}G + ${summary.best.assists}A em ${formatDate(summary.best.date)}`;
    if (navigator.share) {
      try { await navigator.share({ title: "Meu Placar", text }); } catch { /* ignored */ }
    } else if (navigator.clipboard) {
      await navigator.clipboard.writeText(text);
      toast.success("Resumo copiado!");
    }
  }
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent className="max-w-lg max-h-[90dvh] overflow-y-auto">
        <AlertDialogHeader>
          <AlertDialogTitle>
            <span className="inline-flex items-center gap-2">
              <Sparkles className="h-5 w-5 text-primary" /> Resumo de {summary?.label ?? ""}
            </span>
          </AlertDialogTitle>
          <AlertDialogDescription>
            Seus números do período — pronto para imprimir ou compartilhar.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {summary && (
          <div className="my-2 space-y-4 rounded-xl border-2 border-primary/40 bg-gradient-to-br from-primary/10 to-transparent p-5">
            <div className="grid grid-cols-3 gap-3 text-center">
              <div>
                <p className="text-3xl font-bold text-primary">{summary.goals}</p>
                <p className="text-[10px] uppercase tracking-wide text-muted-foreground">gols</p>
              </div>
              <div>
                <p className="text-3xl font-bold text-accent">{summary.assists}</p>
                <p className="text-[10px] uppercase tracking-wide text-muted-foreground">assistências</p>
              </div>
              <div>
                <p className="text-3xl font-bold text-foreground">{summary.games}</p>
                <p className="text-[10px] uppercase tracking-wide text-muted-foreground">jogos</p>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3 text-sm">
              {[
                { label: "Participações (G+A)", value: summary.ga.toLocaleString("pt-BR") },
                { label: "Gols por partida", value: summary.gPerGame.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) },
                { label: "Assistências por partida", value: summary.aPerGame.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) },
                { label: "Distância estimada", value: `~${summary.km.toLocaleString("pt-BR", { maximumFractionDigits: 1 })} km` },
                { label: "Calorias estimadas", value: `~${summary.calories.toLocaleString("pt-BR", { maximumFractionDigits: 0 })} kcal` },
              ].map(item => <div key={item.label} className="rounded-lg border-2 border-border bg-background/40 p-3">
                <p className="text-xs text-muted-foreground">{item.label}</p>
                <p className="mt-0.5 text-lg font-semibold tabular-nums">{item.value}</p>
              </div>)}
              <div className="rounded-lg border-2 border-border bg-background/40 p-3">
                <p className="text-[10px] uppercase tracking-wide text-muted-foreground">G+A por jogo</p>
                <p className="mt-0.5 text-lg font-semibold tabular-nums">
                  {(summary.gPerGame + summary.aPerGame).toFixed(2)}
                </p>
              </div>
              {summary.bestMonthLabel ? (
                <div className="rounded-lg border-2 border-border bg-background/40 p-3">
                  <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Melhor mês</p>
                  <p className="mt-0.5 text-lg font-semibold">{summary.bestMonthLabel}</p>
                </div>
              ) : (
                <div className="rounded-lg border-2 border-border bg-background/40 p-3">
                  <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Participações</p>
                  <p className="mt-0.5 text-lg font-semibold tabular-nums">{summary.ga}</p>
                </div>
              )}
              <div className="rounded-lg border-2 border-border bg-background/40 p-3">
                <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Minutos jogados</p>
                <p className="mt-0.5 text-lg font-semibold tabular-nums">
                  {summary.minutes.toLocaleString("pt-BR")}
                </p>
              </div>
              <div className="rounded-lg border-2 border-border bg-background/40 p-3">
                <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Melhor partida</p>
                <p className="mt-0.5 text-lg font-semibold tabular-nums">
                  {summary.best.goals}G + {summary.best.assists}A
                </p>
                <p className="text-[10px] text-muted-foreground">{formatDate(summary.best.date)}</p>
              </div>
            </div>
            <p className="text-xs text-muted-foreground">Distância e calorias são estimativas: jogos do período × médias atuais das suas medições, ou os valores padrão quando não há medições.</p>
            {summary.resultsTotal > 0 && (
              <div className="rounded-lg border-2 border-border bg-background/40 p-3">
                <p className="mb-1 text-[10px] uppercase tracking-wide text-muted-foreground">Resultados</p>
                <div className="flex items-center gap-3 text-sm font-semibold tabular-nums">
                  <span className="text-primary">{summary.w} V</span>
                  <span className="text-muted-foreground">{summary.d} E</span>
                  <span className="text-destructive">{summary.l} D</span>
                </div>
              </div>
            )}
          </div>
        )}
        {!summary && <p className="py-4 text-sm text-muted-foreground">Nenhum jogo registrado no ano selecionado.</p>}
        <AlertDialogFooter>
          <AlertDialogCancel>Fechar</AlertDialogCancel>
          <AlertDialogAction onClick={(e) => { e.preventDefault(); shareSummary(); }}>
            <Share2 className="mr-1.5 h-3.5 w-3.5" /> Compartilhar
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function ResultsDonut({ d }: { d: { total: number; w: number; d: number; l: number } }) {
  const segs = [
    { label: "Vitórias", value: d.w, color: "var(--primary)" },
    { label: "Empates", value: d.d, color: "var(--muted-foreground)" },
    { label: "Derrotas", value: d.l, color: "var(--destructive)" },
  ];
  const size = 140, stroke = 18, r = (size - stroke) / 2, c = 2 * Math.PI * r;
  let offset = 0;
  return (
    <div className="flex flex-wrap items-center gap-6">
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="shrink-0">
        <circle cx={size/2} cy={size/2} r={r} fill="none" className="stroke-muted" strokeWidth={stroke} />
        {segs.map((s, i) => {
          const frac = d.total ? s.value / d.total : 0;
          const len = frac * c;
          const dasharray = `${len} ${c - len}`;
          const dashoffset = -offset;
          offset += len;
          return (
            <circle key={i} cx={size/2} cy={size/2} r={r} fill="none"
              stroke={s.color} strokeWidth={stroke}
              strokeDasharray={dasharray} strokeDashoffset={dashoffset}
              transform={`rotate(-90 ${size/2} ${size/2})`} />
          );
        })}
        <text x={size/2} y={size/2 - 4} textAnchor="middle" className="fill-foreground" style={{ fontSize: 18, fontWeight: 700 }}>
          {d.total}
        </text>
        <text x={size/2} y={size/2 + 14} textAnchor="middle" className="fill-muted-foreground" style={{ fontSize: 10 }}>
          jogos
        </text>
      </svg>
      <div className="flex flex-col gap-2 text-sm">
        {segs.map((s, i) => {
          const pct = d.total ? Math.round((s.value / d.total) * 100) : 0;
          return (
            <div key={i} className="flex items-center gap-2">
              <span className="h-3 w-3 rounded-sm" style={{ background: s.color }} />
              <span className="text-foreground">{s.label}</span>
              <span className="text-muted-foreground">— {s.value} ({pct}%)</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}


function ResultsBarChart({
  data,
}: {
  data: { key: string; label: string; w: number; d: number; l: number }[];
}) {
  const width = 600;
  const height = 220;
  const padding = { top: 16, right: 12, bottom: 32, left: 28 };
  const innerW = width - padding.left - padding.right;
  const innerH = height - padding.top - padding.bottom;
  const maxY = Math.max(3, ...data.flatMap((d) => [d.w, d.l]));
  const groupW = data.length ? innerW / data.length : 0;
  const barW = Math.min(18, (groupW - 6) / 2);
  const yTicks = Array.from({ length: maxY + 1 }, (_, i) => i);
  return (
    <div className="w-full">
      <div className="mb-3 flex flex-wrap items-center gap-4 text-xs">
        <span className="inline-flex items-center gap-1.5 text-muted-foreground">
          <span className="h-2.5 w-2.5 rounded-sm bg-primary" /> Vitórias
        </span>
        <span className="inline-flex items-center gap-1.5 text-muted-foreground">
          <span className="h-2.5 w-2.5 rounded-sm bg-destructive" /> Derrotas
        </span>
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full" role="img" aria-label="Vitórias e derrotas por mês">
        {yTicks.map((t) => {
          const y = padding.top + innerH - (t / maxY) * innerH;
          return (
            <g key={t}>
              <line x1={padding.left} x2={width - padding.right} y1={y} y2={y}
                className="stroke-border" strokeDasharray="3 4" strokeWidth={1} />
              <text x={padding.left - 6} y={y + 3} textAnchor="end" className="fill-muted-foreground" style={{ fontSize: 10 }}>{t}</text>
            </g>
          );
        })}
        {data.map((d, i) => {
          const cx = padding.left + i * groupW + groupW / 2;
          const wH = (d.w / maxY) * innerH;
          const lH = (d.l / maxY) * innerH;
          const wx = cx - barW - 1;
          const lx = cx + 1;
          return (
            <g key={d.key}>
              <rect x={wx} y={padding.top + innerH - wH} width={barW} height={wH} rx={2} className="fill-primary" />
              <rect x={lx} y={padding.top + innerH - lH} width={barW} height={lH} rx={2} className="fill-destructive" />
              <text x={cx} y={height - 14} textAnchor="middle" className="fill-muted-foreground" style={{ fontSize: 10 }}>{d.label}</text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function StackedResultsBarChart({
  data,
}: {
  data: { key: string; label: string; w: number; d: number; l: number; games: number }[];
}) {
  const width = 600;
  const height = 220;
  const padding = { top: 16, right: 12, bottom: 32, left: 28 };
  const innerW = width - padding.left - padding.right;
  const innerH = height - padding.top - padding.bottom;
  const maxY = Math.max(3, ...data.map((d) => d.games));
  const groupW = data.length ? innerW / data.length : 0;
  const barW = Math.min(30, groupW - 8);
  const yTicks = Array.from({ length: maxY + 1 }, (_, i) => i);
  return (
    <div className="w-full">
      <div className="mb-3 flex flex-wrap items-center gap-4 text-xs">
        <span className="inline-flex items-center gap-1.5 text-muted-foreground">
          <span className="h-2.5 w-2.5 rounded-sm bg-primary" /> Vitórias
        </span>
        <span className="inline-flex items-center gap-1.5 text-muted-foreground">
          <span className="h-2.5 w-2.5 rounded-sm bg-muted-foreground" /> Empates
        </span>
        <span className="inline-flex items-center gap-1.5 text-muted-foreground">
          <span className="h-2.5 w-2.5 rounded-sm bg-destructive" /> Derrotas
        </span>
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full" role="img" aria-label="V-E-D empilhado por mês">
        {yTicks.map((t) => {
          const y = padding.top + innerH - (t / maxY) * innerH;
          return (
            <g key={t}>
              <line x1={padding.left} x2={width - padding.right} y1={y} y2={y}
                className="stroke-border" strokeDasharray="3 4" strokeWidth={1} />
              <text x={padding.left - 6} y={y + 3} textAnchor="end" className="fill-muted-foreground" style={{ fontSize: 10 }}>{t}</text>
            </g>
          );
        })}
        {data.map((d, i) => {
          const cx = padding.left + i * groupW + groupW / 2;
          const x = cx - barW / 2;
          const wH = (d.w / maxY) * innerH;
          const dH = (d.d / maxY) * innerH;
          const lH = (d.l / maxY) * innerH;
          const baseY = padding.top + innerH;
          return (
            <g key={d.key}>
              <rect x={x} y={baseY - wH} width={barW} height={wH} className="fill-primary" />
              <rect x={x} y={baseY - wH - dH} width={barW} height={dH} className="fill-muted-foreground" />
              <rect x={x} y={baseY - wH - dH - lH} width={barW} height={lH} className="fill-destructive" />
              <text x={cx} y={height - 14} textAnchor="middle" className="fill-muted-foreground" style={{ fontSize: 10 }}>{d.label}</text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function ScatterChart({
  data,
}: {
  data: { x: number; y: number; date: string; result: MatchResult | null }[];
}) {
  const width = 520;
  const height = 320;
  const padding = { top: 20, right: 20, bottom: 48, left: 46 };
  const innerW = width - padding.left - padding.right;
  const innerH = height - padding.top - padding.bottom;
  const maxX = Math.max(3, ...data.map((d) => d.x));
  const maxY = Math.max(3, ...data.map((d) => d.y));
  const xTicks = Array.from({ length: maxX + 1 }, (_, i) => i);
  const yTicks = Array.from({ length: maxY + 1 }, (_, i) => i);
  // Cluster points at the same (x,y) so overlaps are visible
  const counts = new Map<string, number>();
  const points = data.map((d) => {
    const k = `${d.x}-${d.y}`;
    const idx = counts.get(k) ?? 0;
    counts.set(k, idx + 1);
    return { ...d, idx };
  });
  const colorFor = (r: MatchResult | null) =>
    r === "W" ? "var(--primary)" : r === "L" ? "var(--destructive)" : "var(--muted-foreground)";
  return (
    <div className="w-full">
      <div className="mb-2 flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-primary" />V</span>
        <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-muted-foreground" />E</span>
        <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-destructive" />D</span>
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full" role="img" aria-label="Dispersão gols do time × meus gols">
        {yTicks.map((t) => {
          const y = padding.top + innerH - (t / maxY) * innerH;
          return (
            <g key={`y${t}`}>
              <line x1={padding.left} x2={width - padding.right} y1={y} y2={y}
                className="stroke-border" strokeDasharray="3 4" strokeWidth={1} />
              <text x={padding.left - 8} y={y + 4} textAnchor="end" className="fill-muted-foreground" style={{ fontSize: 13 }}>{t}</text>
            </g>
          );
        })}
        {xTicks.map((t) => {
          const x = padding.left + (t / maxX) * innerW;
          return (
            <text key={`x${t}`} x={x} y={height - 24} textAnchor="middle"
              className="fill-muted-foreground" style={{ fontSize: 13 }}>{t}</text>
          );
        })}
        <text x={width / 2} y={height - 6} textAnchor="middle" className="fill-foreground" style={{ fontSize: 13, fontWeight: 600 }}>
          Gols do time
        </text>
        <text x={14} y={padding.top + innerH / 2} textAnchor="middle"
          transform={`rotate(-90 14 ${padding.top + innerH / 2})`}
          className="fill-foreground" style={{ fontSize: 13, fontWeight: 600 }}>Meus gols</text>
        {points.map((p, i) => {
          const cx = padding.left + (p.x / maxX) * innerW + (p.idx % 3 - 1) * 4;
          const cy = padding.top + innerH - (p.y / maxY) * innerH + Math.floor(p.idx / 3) * 4;
          const pct = p.x > 0 ? Math.round((p.y / p.x) * 100) : null;
          return (
            <circle key={i} cx={cx} cy={cy} r={7}
              fill={colorFor(p.result)} fillOpacity={0.8}
              stroke="var(--background)" strokeWidth={1.5}>
              <title>
                {formatDate(p.date)} — time {p.x}, você {p.y}
                {pct != null ? ` (${pct}%)` : ""}
              </title>
            </circle>
          );
        })}
      </svg>
    </div>
  );
}
