// model.js – reine Daten + Logik (kein DOM). Läuft im Browser und in Node.
// Ursprünglich aus der (inzwischen entfernten) nativen iOS-App portiert.

export const STORAGE_KEYS = {
  routines: "ironjournal.routines",
  sessions: "ironjournal.sessions",
  draft: "ironjournal.draft",
  settings: "ironjournal.settings",
};

export function uid() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  return "id-" + Math.random().toString(36).slice(2) + Date.now().toString(36);
}

// MARK: - Konstruktoren (entsprechen den Swift-Structs)

/// Deload: Arbeitsgewichte der nächsten Einheit auf 90 %.
export const DELOAD_FACTOR = 0.9;

export function setTarget(reps, weight, isWarmup = false) {
  return { id: uid(), reps, weight, isWarmup };
}

export function exercise(name, targets = [], increment = 2.5, note = "") {
  return { id: uid(), name, note, targets, increment };
}

export function routine(name, exercises = []) {
  return { id: uid(), name, exercises };
}

// MARK: - Abgeleitete Werte

/// Arbeitssätze für Steigerung, Bestwerte und Satzvorgaben – ohne Aufwärm- und
/// Dropsätze: Ein Dropsatz (isDrop) folgt ohne Pause mit weniger Gewicht auf
/// einen Arbeitssatz und sagt nichts über die Kraft im frischen Zustand.
export function workingSets(sets) {
  return sets.filter((s) => !s.isWarmup && !s.isDrop);
}

/// Alle Sätze, die als Trainingsarbeit zählen (Volumen, Satzzahl, offene Sätze):
/// Arbeitssätze plus Dropsätze.
export function countedSets(sets) {
  return sets.filter((s) => !s.isWarmup);
}

/// Kann dieser Satz ein Dropsatz sein? Nur nach einem Arbeitssatz.
export function canBeDrop(sets, i) {
  return !sets[i].isWarmup && workingSets(sets.slice(0, i)).length > 0;
}

/// Dropsätze ohne Arbeitssatz davor (z. B. nach dem Löschen) werden normal.
export function fixOrphanDrops(sets) {
  sets.forEach((s, i) => { if (s.isDrop && !canBeDrop(sets, i)) delete s.isDrop; });
}

// Seilzug: Bei 2 Rollen (lose Rolle) kommt nur die Hälfte des eingestellten
// Gewichts an. Gespeichert wird immer das, was am Gerät steckt, plus die
// Rollenzahl (logged.pulleys bzw. ex.pulleys, fehlend = 1). Volumen und
// Kraft-Index rechnen mit der echten Last; der Verlauf einer Übung wird auf ihre
// aktuelle Rollenzahl umgerechnet (Store.history).
export function pulleysOf(x) {
  return x?.pulleys === 2 ? 2 : 1;
}

/// Echte Last eines Satzes.
export function effectiveWeight(weight, x) {
  return weight / pulleysOf(x);
}

/// Geloggte Übung auf eine andere Rollenzahl umgerechnet (gleiche echte Last).
export function convertPulleys(logged, pulleys) {
  const f = pulleys / pulleysOf(logged);
  if (f === 1) return logged;
  return { ...logged, pulleys, converted: true, sets: logged.sets.map((s) => ({ ...s, weight: s.weight * f })) };
}

export function exerciseVolume(loggedExercise) {
  return countedSets(loggedExercise.sets)
    .reduce((sum, s) => sum + s.reps * effectiveWeight(s.weight, loggedExercise), 0);
}

export function exerciseTopWeight(loggedExercise) {
  const w = workingSets(loggedExercise.sets).map((s) => s.weight);
  return w.length ? Math.max(...w) : 0;
}

export function sessionVolume(session) {
  return session.exercises.reduce((sum, e) => sum + exerciseVolume(e), 0);
}

export function sessionCompletedSetCount(session) {
  return session.exercises.reduce(
    (sum, e) => sum + e.sets.filter((s) => s.completed && !s.isWarmup).length,
    0
  );
}

export function topTargetWeight(ex) {
  const w = ex.targets.map((t) => t.weight);
  return w.length ? Math.max(...w) : 0;
}

/// Geschätztes 1-Repetition-Maximum nach Epley: w · (1 + reps/30).
export function epley1RM(weight, reps) {
  if (weight <= 0 || reps <= 0) return 0;
  if (reps === 1) return weight;
  return weight * (1 + reps / 30);
}

/// Bestes geschätztes 1RM über die Arbeitssätze einer geloggten Übung.
export function best1RM(loggedExercise) {
  const vals = workingSets(loggedExercise.sets).map((s) => epley1RM(s.weight, s.reps));
  return vals.length ? Math.max(...vals) : 0;
}

/// Fortschrittssignal je Einheit: bestes e1RM – bei Körpergewicht (Gewicht 0)
/// zählen die Wiederholungen, damit auch dort Fortschritt erkennbar ist.
export function progressSignal(loggedExercise) {
  const ws = workingSets(loggedExercise.sets);
  if (!ws.length) return 0;
  return Math.max(...ws.map((s) => (s.weight === 0 ? s.reps : epley1RM(s.weight, s.reps))));
}

/// Der Arbeitssatz, der das Fortschrittssignal liefert (höchstes e1RM bzw.
/// meiste Wiederholungen bei Körpergewicht). null ohne Arbeitssätze.
export function bestWorkingSet(loggedExercise) {
  let best = null, bestSig = -Infinity;
  for (const s of workingSets(loggedExercise.sets)) {
    const sig = s.weight === 0 ? s.reps : epley1RM(s.weight, s.reps);
    if (sig > bestSig) { bestSig = sig; best = s; }
  }
  return best;
}

/// Rundet auf die nächste Schrittweite (Standard 2,5 kg – gängige Hantelstufe).
export function roundToStep(value, step = 2.5) {
  if (!(step > 0)) return value;
  return Math.round(value / step) * step;
}

/// Erzeugt Aufwärmsätze (isWarmup) als aufsteigende Rampe zum Arbeitsgewicht.
/// Forschungsbasiertes Standard-Schema: 40/60/80 % des Arbeitsgewichts mit
/// absteigenden Wiederholungen (8/5/3) – der schwere Satz bahnt, ohne zu
/// ermüden. Körpergewicht (Gewicht 0) → keine prozentualen Aufwärmsätze.
///
/// opts.later = true: Für spätere Übungen derselben Einheit (Muskulatur schon
/// warm) reicht laut Evidenz ein einzelner „Einpendel“-Satz zum Finden der
/// neuen Bewegungsbahn – Standard dann 1× 60 % × 5.
export function warmupTargets(workingWeight, opts = {}) {
  const later = opts.later ?? false;
  const scheme = opts.scheme ?? (later ? [0.6] : [0.4, 0.6, 0.8]);
  const reps = opts.reps ?? (later ? [5] : [8, 5, 3]);
  const step = opts.step ?? 2.5;
  if (!(workingWeight > 0)) return [];
  return scheme.map((pct, i) =>
    setTarget(reps[Math.min(i, reps.length - 1)], roundToStep(workingWeight * pct, step), true));
}

/// Schwerstes Arbeitssatz-Gewicht (ohne Aufwärmsätze) – Basis für die Rampe.
export function topWorkingWeight(sets) {
  const w = workingSets(sets).map((s) => s.weight);
  return w.length ? Math.max(...w) : 0;
}

/// Lineare Regression über (t, y)-Punkte → Trend/Prognose.
/// Liefert { slope (y pro ms), intercept } oder null bei zu wenig Daten.
export function linearTrend(points) {
  const n = points.length;
  if (n < 2) return null;
  let st = 0, sy = 0, stt = 0, sty = 0;
  for (const p of points) { st += p.t; sy += p.y; stt += p.t * p.t; sty += p.t * p.y; }
  const denom = n * stt - st * st;
  if (!denom) return null;
  const slope = (n * sty - st * sy) / denom;
  return { slope, intercept: (sy - slope * st) / n };
}

export const DAY_MS = 86400000;
export const WEEK_MS = 7 * DAY_MS;

/// Trainingsvolumen je Kalenderwoche (Montag-basiert) der letzten `weeks`
/// Wochen inkl. der aktuellen; älteste zuerst.
export function weeklyVolumes(sessions, weeks = 8, now = new Date()) {
  const monday = new Date(now);
  monday.setHours(0, 0, 0, 0);
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  const start = new Date(monday);
  start.setDate(start.getDate() - (weeks - 1) * 7);
  const buckets = Array.from({ length: weeks }, (_, i) => {
    const d = new Date(start);
    d.setDate(d.getDate() + i * 7);
    return { start: d, volume: 0, sessions: 0 };
  });
  for (const s of sessions) {
    const idx = Math.floor((new Date(s.date) - start) / WEEK_MS);
    if (idx >= 0 && idx < weeks) {
      buckets[idx].volume += sessionVolume(s);
      buckets[idx].sessions++;
    }
  }
  return buckets;
}

/// Startdatum (Mitternacht) für einen Zeitraum von `days` Tagen bis heute.
/// days = 0/null → null (= „alle", kein Filter).
export function rangeStart(days, now = new Date()) {
  if (!days) return null;
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - days + 1);
  return d;
}

/// Trainings-Heatmap: letzte `weeks` Kalenderwochen (Montag-basiert).
/// grid[woche][wochentag 0=Mo…6=So] = Trainingsvolumen des Tages (0 = kein Training).
export function trainingHeatmap(sessions, weeks = 12, now = new Date()) {
  const monday = new Date(now);
  monday.setHours(0, 0, 0, 0);
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  const start = new Date(monday);
  start.setDate(start.getDate() - (weeks - 1) * 7);
  const grid = Array.from({ length: weeks }, () => Array(7).fill(0));
  let maxVol = 0, days = 0;
  for (const s of sessions) {
    const d = new Date(s.date); d.setHours(0, 0, 0, 0);
    const dayIdx = Math.round((d - start) / DAY_MS);
    if (dayIdx < 0 || dayIdx >= weeks * 7) continue;
    const wk = Math.floor(dayIdx / 7), wd = (d.getDay() + 6) % 7;
    if (grid[wk][wd] === 0) days++;
    grid[wk][wd] += sessionVolume(s);
    if (grid[wk][wd] > maxVol) maxVol = grid[wk][wd];
  }
  return { grid, start, weeks, maxVol, days };
}

// MARK: - Statistik je Workout-Art (Push, Pull, Beine …)

/// Kraft-Index einer Einheit: Summe der besten e1RM je Übung. Anders als das
/// Volumen wächst er nicht durch zusätzliche Sätze, sondern nur durch stärkere
/// Sätze – ein Maß dafür, wie stark die Einheit war, nicht wie lang.
export function sessionStrengthIndex(session) {
  return session.exercises.reduce((sum, e) => sum + best1RM(e) / pulleysOf(e), 0);
}

/// Auswertbare Metriken je Einheit. `unit` steuert die Formatierung in der UI.
export const WORKOUT_METRICS = {
  volume: { key: "volume", label: "Volumen", unit: "kg", of: sessionVolume },
  strength: { key: "strength", label: "Kraft-Index", unit: "kg", of: sessionStrengthIndex },
  sets: { key: "sets", label: "Sätze", unit: "", of: sessionCompletedSetCount },
};

/// Gruppiert Einheiten nach Workout-Art und liefert je Art eine Zeitreihe der
/// gewählten Metrik (chronologisch). Gruppiert über routineId, damit umbenannte
/// Routinen zusammenbleiben; der Name der jüngsten Einheit gewinnt. Einheiten
/// gelöschter Routinen bleiben sichtbar, weil der Name in der Einheit steckt.
export function workoutSeries(sessions, opts = {}) {
  const metric = WORKOUT_METRICS[opts.metric] ?? WORKOUT_METRICS.volume;
  const start = opts.start ?? null;
  const groups = new Map();
  for (const s of sessions.slice().sort((a, b) => new Date(a.date) - new Date(b.date))) {
    if (start && new Date(s.date) < start) continue;
    const key = s.routineId ?? `name:${s.routineName}`;
    if (!groups.has(key)) groups.set(key, { key, routineId: s.routineId ?? null, name: s.routineName, pts: [] });
    const g = groups.get(key);
    g.name = s.routineName;
    g.pts.push({ t: +new Date(s.date), y: metric.of(s), id: s.id });
  }
  return [...groups.values()].filter((g) => g.pts.length);
}

/// Kennzahlen je Workout-Art: Anzahl Einheiten, Mittelwert, letzter/bester Wert
/// und der Trend als Änderung pro Woche (linear). `perWeek` ist null, wenn der
/// Zeitraum unter einer Woche liegt oder es zu wenige Einheiten sind – dann
/// wäre eine Trendaussage nicht belastbar.
export function workoutStats(sessions, opts = {}) {
  return workoutSeries(sessions, opts).map((g) => {
    const ys = g.pts.map((p) => p.y);
    const first = g.pts[0], last = g.pts[g.pts.length - 1];
    const spanWeeks = (last.t - first.t) / WEEK_MS;
    const trend = g.pts.length >= 3 && spanWeeks >= 1 ? linearTrend(g.pts) : null;
    return {
      ...g,
      count: g.pts.length,
      avg: ys.reduce((a, b) => a + b, 0) / ys.length,
      last: last.y,
      lastDate: new Date(last.t).toISOString(),
      best: Math.max(...ys),
      perWeek: trend ? trend.slope * WEEK_MS : null,
    };
  }).sort((a, b) => b.count - a.count);
}

/// Persönliche Bestwerte (höchstes geschätztes 1RM) je Übung, beste zuerst.
/// `fresh` = der Bestwert wurde in der jüngsten Einheit dieser Übung aufgestellt.
export function personalRecords(store) {
  const recs = [];
  for (const r of store.routines) {
    for (const ex of r.exercises.flatMap(variantsOf)) {
      const h = store.history(ex.id);
      if (!h.length) continue;
      let best = 0, bestDate = null, bestTop = 0;
      for (const e of h) {
        const v = best1RM(e.logged);
        if (v > best) { best = v; bestDate = e.date; bestTop = exerciseTopWeight(e.logged); }
      }
      if (best <= 0) continue;
      const fresh = h.at(-1).date === bestDate;
      recs.push({ routineId: r.id, exerciseId: ex.id, name: ex.name,
        e1rm: best, top: bestTop, date: bestDate, fresh });
    }
  }
  recs.sort((a, b) => b.e1rm - a.e1rm);
  return recs;
}

// MARK: - Progressive Overload: Doppelprogression
//
// Eine Regel für alles (Vorbefüllung, Hinweis, Status):
// • Jede Übung hat eine Wdh-Spanne (z. B. 8–12). Gleiches Gewicht, jedes Mal
//   +1 Wdh je Satz versuchen.
// • Alle Arbeitssätze an der Obergrenze → nächstes Mal ein Schritt mehr
//   Gewicht, zurück an die Untergrenze. Der Sprung ist klein und sicher: Wer
//   12 Wdh schafft, hat für 8 Wdh mit einem Schritt mehr reichlich Reserve
//   (Epley: 12 Wdh ≈ 140 % der Last, 8 Wdh ≈ 127 %).
// • Zweimal in Folge unter der Untergrenze → einen Schritt zurück. Ein
//   schlechter Tag allein ändert nichts.
// Grundlage: Doppelprogression (NSCA, Essentials of S&C); ACSM Position Stand
// 2009: steigern, sobald die Wdh-Obergrenze bzw. 1–2 Wdh über dem Ziel
// geschafft werden; Plotkin et al. 2022 (PeerJ 10:e14142): Wdh- und
// Laststeigerung bringen praktisch gleich viel.

const SMALL_KEYS = ["curl", "seitheb", "frontheb", "lateral", "raise", "fly", "flys", "butterfly",
  "extension", "strecker", "beuger", "trizeps", "bizeps", "triceps", "biceps", "waden", "calf",
  "kickback", "face pull", "facepull", "shrug", "abduktor", "adduktor", "abduct", "adduct",
  "pushdown", "crunch", "reverse", "unterarm", "wrist"];
const LOWER_KEYS = ["kniebeug", "squat", "kreuzheb", "deadlift", "beinpresse", "leg press",
  "hip thrust", "hipthrust", "ausfallschritt", "lunge", "rumän", "rdl", "good morning",
  "hackenschmidt", "glute bridge", "step up", "step-up"];

/// Ordnet eine Übung grob über ihren Namen ein (Standard: Oberkörper-Grundübung).
export function liftClass(name = "") {
  const n = name.toLowerCase();
  if (SMALL_KEYS.some((k) => n.includes(k))) return "small";
  if (LOWER_KEYS.some((k) => n.includes(k))) return "lower";
  return "upper";
}

/// Wdh-Spanne einer Übung: selbst eingestellt bzw. aus dem Verlauf
/// festgeschrieben (ex.repRange, siehe backfillRepRanges) oder – bei neuen
/// Übungen – aus den Vorgaben: häufigste Ziel-Wdh als Untergrenze, +4 oben.
export function repRange(ex) {
  const r = ex.repRange;
  if (r && r.min > 0 && r.max >= r.min) return { min: r.min, max: r.max };
  const reps = ex.targets.filter((t) => !t.isWarmup && t.reps > 0).map((t) => t.reps);
  const count = new Map();
  for (const x of reps) count.set(x, (count.get(x) ?? 0) + 1);
  let min = 8, best = 0;
  for (const [x, n] of count) if (n > best || (n === best && x < min)) { min = x; best = n; }
  return { min, max: min + 4 };
}

/// Spanne aus den tatsächlich gemachten Wdh (Median der Arbeitssätze der
/// letzten bis zu 3 Einheiten) – für Übungen, deren Vorgaben veraltet sind.
export function repRangeFromHistory(history) {
  const reps = history.slice(-3)
    .flatMap((e) => workingSets(e.logged.sets).map((s) => s.reps))
    .filter((r) => r > 0)
    .sort((a, b) => a - b);
  if (!reps.length) return null;
  const min = Math.min(20, Math.max(3, reps[Math.floor((reps.length - 1) / 2)]));
  return { min, max: min + 4 };
}

/// Ab wann zählt der Verlauf für die Bewertung? Nach einer Trainingspause von
/// mehr als 3 Wochen (Kraftverlust ist dann normal, kein Stillstand) bzw. nach
/// einem Gerätewechsel (Arbeitsgewicht mehr als halbiert oder verdoppelt)
/// beginnt der Vergleich frisch. Liefert { index, reason } – index = erste
/// Einheit des aktuellen Abschnitts, reason ∈ null | "gap" | "equipment".
export const COMEBACK_DAYS = 21;
export function freshStart(entries) {
  for (let i = entries.length - 1; i > 0; i--) {
    const a = entries[i - 1], b = entries[i];
    if ((new Date(b.date) - new Date(a.date)) / DAY_MS > COMEBACK_DAYS) return { index: i, reason: "gap" };
    const wa = exerciseTopWeight(a.logged), wb = exerciseTopWeight(b.logged);
    if (wa > 0 && wb > 0 && (wb < wa * 0.5 || wb > wa * 2)) return { index: i, reason: "equipment" };
  }
  return { index: 0, reason: null };
}

const doneWorking = (logged) => workingSets(logged.sets).filter((s) => s.completed);

// MARK: - Urteil über ein Training
//
// Jeder geplante Arbeitssatz wird mit dem gemachten verglichen:
//   met  – geschafft: mindestens Plan (oder gleich starke Kombination, z. B. mehr
//          Gewicht bei weniger Wdh, gemessen am e1RM) → 1 Punkt
//   near – knapp: genau 1 Wdh zu wenig → ½ Punkt. Der Plan ist meist „+1 Wdh“;
//          wer die letzte Leistung nur hält, landet so bei „mittel“.
//   miss – weniger oder ausgelassen → 0 Punkte
// Punkte ÷ geplante Sätze = Prozent. Zusätzliche Sätze zählen nicht extra.
export const RATING_GOOD = 80;
export const RATING_OK = 50;
const MARK_POINTS = { met: 1, near: 0.5, miss: 0 };

export function ratingLevel(score) {
  return score >= RATING_GOOD ? "good" : score >= RATING_OK ? "ok" : "bad";
}

/// weight null = Gewicht frei (erstes Mal, da zählen nur die Wdh).
function plannedSets(sets, planKind) {
  return workingSets(sets).map((s) => ({ reps: s.reps, weight: planKind === "start" ? null : s.weight }));
}

export function setMark(planned, done) {
  if (!done) return "miss";
  const heavyEnough = planned.weight === null || done.weight >= planned.weight - 1e-6;
  if (heavyEnough && done.reps >= planned.reps) return "met";
  if (planned.weight > 0 && epley1RM(done.weight, done.reps) >= epley1RM(planned.weight, planned.reps) - 1e-6) return "met";
  return heavyEnough && done.reps > 0 && done.reps === planned.reps - 1 ? "near" : "miss";
}

/// Plan für die nächste Einheit aus dem bisherigen Verlauf (älteste zuerst).
/// Liefert { kind, range, step, from, to, … } mit kind ∈
///   start  – noch kein Verlauf (Vorgaben gelten)
///   up     – alle Sätze an der Obergrenze → +1 Schritt, Wdh auf Untergrenze
///   reps   – gleiches Gewicht, +1 Wdh je Satz (bis zur Obergrenze)
///   down   – zweimal unter der Untergrenze → −1 Schritt
///   deload – vorgemerkter Deload (−10 %)
///   manual – Arbeitsgewicht von Hand festgelegt
export function progressionPlan(ex, history) {
  const range = repRange(ex);
  const step = ex.increment > 0 ? ex.increment : 0;
  // Nach einem Deload oder leichten Tag zählt die Einheit davor.
  const real = history.filter((e) => !e.logged.deload && !e.logged.light);
  const last = real.at(-1) ?? history.at(-1);
  if (!last) return { kind: "start", range, step };
  // Nach einem Rollenwechsel auf ein einstellbares Gewicht runden.
  const top = exerciseTopWeight(last.logged);
  const from = last.logged.converted ? roundToStep(top, step || 2.5) : top;
  const base = { range, step, from, last: last.logged };
  if (ex.nextWeight > 0) return { ...base, kind: "manual", to: ex.nextWeight };
  if (ex.deloadNext) return { ...base, kind: "deload", to: roundToStep(from * DELOAD_FACTOR, step || 2.5) };
  const bodyweight = !(step > 0) || !(from > 0);
  const done = doneWorking(last.logged);
  const goals = ex.targets.filter((t) => !t.isWarmup).length;
  if (!bodyweight && done.length && done.length >= goals && done.every((s) => s.reps >= range.max)) {
    return { ...base, kind: "up", to: from + step };
  }
  const below = (e) => {
    const d = doneWorking(e.logged);
    return d.length > 0 && d.filter((s) => s.reps < range.min).length * 2 > d.length;
  };
  // Zu schwer nur innerhalb des aktuellen Abschnitts (nicht über Pause/Gerätewechsel hinweg).
  const seg = real.slice(freshStart(real).index);
  const prev = seg.length >= 2 ? seg.at(-2) : null;
  if (!bodyweight && prev && exerciseTopWeight(prev.logged) === from && below(last) && below(prev) && from - step > 0) {
    return { ...base, kind: "down", to: from - step };
  }
  return { ...base, kind: "reps", to: from, bodyweight };
}

// MARK: - Tagesform
//
// Vor dem Training gewählt (session.form). Die Vorgaben sind immer das Minimum,
// mehr ist erwünscht:
//   top – normaler Plan
//   ok  – mindestens wie letztes Mal (Gewicht wie geplant, keine +1 Wdh)
//   low – rund 10 %, mindestens einen Gewichtsschritt leichter. Wäre der kleinste
//         Schritt mehr als 30 % (z. B. 5 → 2,5 kg), bleibt das Gewicht und es
//         sind 2 Wdh weniger.
// Leichtere Übungen tragen logged.light und zählen nicht für die Steigerung,
// außer du schaffst trotzdem mindestens die Leistung von letztem Mal.
export const LIGHT_FACTOR = 0.9;
export const LIGHT_MAX_DROP = 0.3;

export function lightWeight(weight, step) {
  if (!(weight > 0) || !(step > 0)) return weight;
  const w = Math.min(weight - step, roundToStep(weight * LIGHT_FACTOR, step));
  return w >= weight * (1 - LIGHT_MAX_DROP) - 1e-9 ? w : weight;
}

function lightenSets(sets, step, min) {
  const before = topWorkingWeight(sets);
  const out = sets.map((s) => {
    if (s.isWarmup || s.isDrop) return s;
    const weight = lightWeight(s.weight, step);
    return { ...s, weight, reps: weight < s.weight ? Math.max(s.reps, min) : Math.max(1, s.reps - 2) };
  });
  const after = topWorkingWeight(out);
  if (after < before) for (const s of out) {
    if (s.isDrop) s.weight = roundToStep(s.weight * after / before, step);
    // Aufwärmsätze bleiben leichter als die Arbeitssätze.
    else if (s.isWarmup && s.weight >= after) s.weight = Math.max(0, after - step);
  }
  return out;
}

// MARK: - Varianten & automatischer Wechsel
//
// Eine Übung im Workout kann Varianten haben (ex.alts), z. B. Brustpresse mit
// Schrägbankdrücken. Jede Variante ist eine vollwertige Übung mit eigenem
// Verlauf, Gewicht und eigener Wdh-Spanne. ex.rotateEvery = N wechselt nach N
// Einheiten automatisch zur nächsten; 0/fehlend = kein Wechsel, es gilt die
// Hauptübung. Wer dran ist, wird immer aus dem Verlauf abgeleitet – Löschen,
// Rückgängig und Tauschen im Training stimmen dadurch von selbst.

export const DEFAULT_ROTATE = 4;

/// Hauptübung + Varianten.
export function variantsOf(slot) {
  return [slot, ...(slot.alts ?? [])];
}

/// Wer ist dran? { active, next, position, every } – position = die wievielte
/// Einheit mit der aktiven Variante als Nächstes kommt (1 = frisch gewechselt).
export function rotationState(slot, sessions) {
  const all = variantsOf(slot);
  const every = slot.rotateEvery > 0 ? slot.rotateEvery : 0;
  if (!every || all.length < 2) return { active: slot, next: null, position: 0, every: 0 };
  let idx = 0, streak = 0;
  for (const s of sessions.slice().sort((a, b) => new Date(b.date) - new Date(a.date))) {
    const i = all.findIndex((v) => s.exercises.some((e) => e.exerciseId === v.id && workingSets(e.sets).length));
    if (i < 0) continue;            // andere Workouts bzw. übersprungen
    if (streak && i !== idx) break;
    idx = i; streak++;
  }
  if (streak >= every) { idx = (idx + 1) % all.length; streak = 0; }
  return { active: all[idx], next: all[(idx + 1) % all.length], position: streak + 1, every };
}

/// Neue Variante passend zur Hauptübung: gleiche Satzzahl und Wdh-Spanne, aber
/// ohne Gewicht – das ist je Übung anders und wird beim ersten Mal eingetragen.
export function makeVariant(slot, name) {
  const work = slot.targets.filter((t) => !t.isWarmup);
  const loaded = work.some((t) => t.weight > 0);
  const range = loaded ? repRange(slot) : { min: 8, max: 12 };
  const v = exercise(name, Array.from({ length: Math.max(1, work.length) }, () => setTarget(range.min, 0)),
    slot.increment > 0 ? slot.increment : 2.5);
  v.repRange = range;
  return v;
}

/// Hängt eine Variante an. Bei Grundübungen startet mit der ersten Variante der
/// automatische Wechsel; Isolationsübungen wechseln nur auf Wunsch.
export function addVariant(slot, variant) {
  slot.alts = [...(slot.alts ?? []), variant];
  if (slot.rotateEvery === undefined) slot.rotateEvery = liftClass(slot.name) === "small" ? 0 : DEFAULT_ROTATE;
}

function rebuildSlot(head, alts, { rotateEvery, superset }) {
  if (superset) head.superset = superset;   // hängt am Platz, nicht an der Variante
  delete head.alts; delete head.rotateEvery;
  for (const a of alts) { delete a.alts; delete a.rotateEvery; delete a.superset; }
  if (alts.length) { head.alts = alts; head.rotateEvery = rotateEvery ?? 0; }
  return head;
}

/// Macht eine Variante zur Hauptübung; die bisherige bleibt als Variante.
export function promoteVariant(routine, slotIndex, variantId) {
  const slot = routine.exercises[slotIndex], all = variantsOf(slot);
  const head = all.find((v) => v.id === variantId);
  if (!head) return;
  routine.exercises[slotIndex] = rebuildSlot(head, all.filter((v) => v !== head), { ...slot });
}

/// Entfernt eine Variante (auch die Hauptübung – dann rückt die nächste nach).
export function removeVariant(routine, slotIndex, variantId) {
  const slot = routine.exercises[slotIndex];
  const rest = variantsOf(slot).filter((v) => v.id !== variantId);
  if (!rest.length) routine.exercises.splice(slotIndex, 1);
  else routine.exercises[slotIndex] = rebuildSlot(rest[0], rest.slice(1), { ...slot });
}

// Vorschläge je Bewegungsmuster (nur Grundübungen).
const VARIANT_GROUPS = [
  [["schulterpresse", "schulterdrück", "overhead", "military"],
    ["Schulterpresse", "Kurzhantel-Schulterdrücken", "Langhantel-Schulterdrücken", "Arnold Press"]],
  [["kniebeug", "squat", "beinpresse", "leg press", "hackenschmidt", "ausfallschritt", "lunge"],
    ["Kniebeugen", "Beinpresse", "Hackenschmidt-Kniebeugen", "Bulgarian Split Squats", "Ausfallschritte"]],
  [["kreuzheb", "deadlift", "rumän", "rdl", "good morning", "hip thrust"],
    ["Kreuzheben", "Rumänisches Kreuzheben", "Hip Thrust", "Good Mornings"]],
  [["latzug", "klimmz", "lat pull", "pull-up", "pullup"],
    ["Latzug", "Klimmzüge", "Latzug enger Griff", "Latzug neutraler Griff"]],
  [["rudern", "rowing", "t-bar"],
    ["Rudern", "Langhantelrudern", "Kurzhantelrudern", "T-Bar-Rudern", "Kabelrudern"]],
  [["brustpresse", "bankdrück", "brustdrück", "bench", "dips", "liegestütz"],
    ["Brustpresse", "Bankdrücken", "Schrägbankdrücken", "Kurzhantel-Bankdrücken", "Dips"]],
];

/// Passende Varianten zum Antippen, ohne schon vorhandene.
export function variantSuggestions(slot) {
  if (liftClass(slot.name) === "small") return [];
  const n = slot.name.toLowerCase();
  const group = VARIANT_GROUPS.find(([keys]) => keys.some((k) => n.includes(k)));
  const have = new Set(variantsOf(slot).map((v) => v.name.trim().toLowerCase()));
  return group ? group[1].filter((x) => !have.has(x.toLowerCase())) : [];
}

// MARK: - Supersets
//
// Zwei Übungen im Wechsel ohne Pause dazwischen (z. B. Facepulls + Bizeps).
// Beide tragen dieselbe Kennung `superset` – in der Einheit und, wenn dauerhaft,
// am Übungsplatz im Workout. Fehlt der Partner (gelöscht, übersprungen), läuft
// die andere Übung von selbst normal weiter.

/// Alle Übungen des Supersets in Reihenfolge; ohne aktiven Partner nur [ex].
export function supersetOf(exercises, ex) {
  if (!ex.superset || ex.skipped) return [ex];
  return exercises.filter((e) => e.superset === ex.superset && !e.skipped);
}

/// Verbindet zwei Übungen; die hintere rückt direkt hinter die vordere.
export function linkSuperset(exercises, a, b) {
  unlinkSuperset(exercises, a);
  unlinkSuperset(exercises, b);
  a.superset = b.superset = uid();
  const [first, second] = exercises.indexOf(a) < exercises.indexOf(b) ? [a, b] : [b, a];
  exercises.splice(exercises.indexOf(second), 1);
  exercises.splice(exercises.indexOf(first) + 1, 0, second);
}

export function unlinkSuperset(exercises, ex) {
  const id = ex.superset;
  if (id) for (const e of exercises) if (e.superset === id) delete e.superset;
}

/// Ablauf der Einheit: ein Block je Übung bzw. Superset, mit den Sätzen in der
/// Reihenfolge, in der sie dran sind: [{ members, rows: [{ ex, set, round }] }].
/// Im Superset erst alle Aufwärmsätze (round 0), dann Runde für Runde; ein
/// Dropsatz gehört zur Runde seines Arbeitssatzes.
export function sessionBlocks(exercises) {
  const seen = new Set(), blocks = [];
  for (const e of exercises) {
    if (seen.has(e)) continue;
    const members = supersetOf(exercises, e);
    const rows = members.flatMap((ex) => {
      let round = 0;
      return ex.sets.map((set) => {
        if (!set.isWarmup && (!set.isDrop || !round)) round++;
        return { ex, set, round: set.isWarmup ? 0 : round };
      });
    });
    if (members.length > 1) rows.sort((x, y) => x.round - y.round);   // stabil
    for (const m of members) seen.add(m);
    blocks.push({ members, rows });
  }
  return blocks;
}

/// Ist die Superset-Runde dieses Satzes noch nicht fertig? Dann keine Pause.
export function supersetRoundOpen(exercises, set) {
  const block = sessionBlocks(exercises).find((b) => b.rows.some((r) => r.set === set));
  if (!block || block.members.length < 2) return false;
  const round = block.rows.find((r) => r.set === set).round;
  return round > 0 && block.rows.some((r) => r.round === round && !r.set.completed);
}

// MARK: - Pausenzeit je Übungsart
//
// Grundübungen brauchen mehr Erholung zwischen den Sätzen als Isolations-
// übungen: Längere Pausen (≈ 3 min) bringen bei Mehrgelenksübungen mehr Kraft-
// und Muskelzuwachs als 1 min (Schoenfeld et al., J Strength Cond Res
// 30(7):1805–1812, 2016); für kleine Muskelgruppen reichen 60–90 s
// (NSCA, Essentials of S&C). Einordnung wie beim Steigerungsvorschlag.
export const REST_SECONDS = { lower: 180, upper: 150, small: 90 };

export function restSeconds(name = "") {
  return REST_SECONDS[liftClass(name)];
}

// MARK: - Rotation & Wochenziel

/// Nächstes Workout der festen Rotation: das auf die zuletzt trainierte
/// Routine folgende (zyklisch). Ohne Verlauf bzw. wenn die letzte Routine
/// gelöscht wurde, die erste mit Übungen. null ohne Routinen.
export function nextRoutine(routines, sessions) {
  const usable = routines.filter((r) => r.exercises.length);
  if (!usable.length) return null;
  const last = sessions.slice().sort((a, b) => new Date(b.date) - new Date(a.date))
    .find((s) => usable.some((r) => r.id === s.routineId));
  if (!last) return usable[0];
  const i = usable.findIndex((r) => r.id === last.routineId);
  return usable[(i + 1) % usable.length];
}

function mondayOf(date) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d;
}

/// Wochenziel: Einheiten diese Woche und Serie = wie viele Wochen in Folge das
/// Ziel erreicht wurde. Die laufende Woche zählt erst mit, wenn das Ziel schon
/// erreicht ist – eine noch offene Woche bricht die Serie nicht.
export function weekGoalStatus(sessions, goal = 3, now = new Date()) {
  const counts = new Map();
  for (const s of sessions) {
    const k = +mondayOf(s.date);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const thisMon = mondayOf(now);
  const thisWeek = counts.get(+thisMon) ?? 0;
  let streak = thisWeek >= goal ? 1 : 0;
  const d = new Date(thisMon);
  for (;;) {
    d.setDate(d.getDate() - 7);
    if ((counts.get(+d) ?? 0) >= goal) streak++;
    else break;
  }
  return { thisWeek, goal, streak, met: thisWeek >= goal };
}

// MARK: - Zusammenfassung nach dem Training

/// Kennzahlen einer (noch nicht gespeicherten) Einheit plus Vergleich zur
/// letzten Einheit desselben Workouts und neue Bestwerte (e1RM) je Übung.
export function sessionSummary(store, session, now = new Date()) {
  const start = new Date(session.date);
  const end = session.endDate ? new Date(session.endDate) : now;
  const done = (e) => countedSets(e.sets).filter((s) => s.completed);
  const vol = session.exercises.reduce((sum, e) =>
    sum + exerciseVolume({ ...e, sets: done(e) }), 0);
  const setsDone = session.exercises.reduce((n, e) => n + done(e).length, 0);
  const setsOpen = session.exercises.reduce((n, e) =>
    n + countedSets(e.sets).filter((s) => !s.completed).length, 0);

  const prev = store.sessions
    .filter((s) => s.id !== session.id && s.routineId === session.routineId &&
      new Date(s.date) < start)
    .sort((a, b) => new Date(b.date) - new Date(a.date))[0] ?? null;

  const prs = [];
  for (const e of session.exercises) {
    const sets = done(e);
    if (!sets.length) continue;
    const cur = best1RM(convertPulleys({ ...e, sets }, pulleysOf(store.exercise(e.exerciseId) ?? e)));
    const before = store.history(e.exerciseId)
      .filter((h) => h.id !== session.id && new Date(h.date) < start)
      .map((h) => best1RM(h.logged));
    if (before.length && cur > Math.max(...before) + 0.01) {
      prs.push({ name: e.name, e1rm: cur, prev: Math.max(...before) });
    }
  }
  return {
    duration: Math.max(0, Math.round((end - start) / 1000)),
    volume: vol, setsDone, setsOpen, prs,
    prev: prev && {
      date: prev.date,
      volume: sessionVolume(prev),
      duration: prev.endDate ? Math.round((new Date(prev.endDate) - new Date(prev.date)) / 1000) : null,
    },
  };
}

/// Offene Arbeitssätze vor dem Speichern klären: "drop" verwirft sie,
/// "complete" hakt sie ab. Aufwärmsätze bleiben unberührt.
export function resolveOpenSets(session, mode) {
  for (const e of session.exercises) {
    if (mode === "drop") e.sets = e.sets.filter((s) => s.isWarmup || s.completed);
    else for (const s of e.sets) if (!s.isWarmup) s.completed = true;
    fixOrphanDrops(e.sets);
  }
}

// MARK: - Store

export class Store {
  constructor(storage) {
    this.storage = storage;
    const r = this._load(STORAGE_KEYS.routines);
    const s = this._load(STORAGE_KEYS.sessions);
    this.routines = r ?? seedRoutines();
    this.sessions = s ?? [];
    this.onChange = null;   // Hook für den Gist-Sync (wird nach jedem Speichern gerufen)
    if (!r || !s) this._save();
    else if (this.backfillRepRanges()) this._save();
  }

  /// Übungen mit Verlauf, aber ohne eigene Spanne: Spanne einmalig
  /// festschreiben – aus den Vorgaben, wenn deine echten Wdh hineinpassen, sonst
  /// aus den tatsächlich gemachten Wdh (alte Vorgaben stammen oft noch aus
  /// Notizen und passen nicht). Festgeschrieben, damit die Spanne nicht mit
  /// jeder Einheit mitwandert. Liefert true, wenn etwas geändert wurde.
  backfillRepRanges() {
    let changed = false;
    for (const r of this.routines) for (const ex of r.exercises.flatMap(variantsOf)) {
      if (ex.repRange) continue;
      const range = repRangeFromHistory(this.history(ex.id));
      if (!range) continue;
      // Liegen deine echten Wdh innerhalb der Spanne aus den Vorgaben, passt
      // sie – dann bleibt sie (sonst ginge eine fällige Erhöhung verloren).
      const fromTargets = repRange({ ...ex, repRange: null });
      ex.repRange = range.min >= fromTargets.min && range.min <= fromTargets.max ? fromTargets : range;
      changed = true;
    }
    return changed;
  }

  _load(key) {
    try {
      const raw = this.storage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  _save() {
    this.storage.setItem(STORAGE_KEYS.routines, JSON.stringify(this.routines));
    this.storage.setItem(STORAGE_KEYS.sessions, JSON.stringify(this.sessions));
    if (this.onChange) this.onChange();
  }

  // -- Einstellungen (Wochenziel, Gist-Sync) – bewusst NICHT im Backup,
  //    damit das GitHub-Token nie in einem Gist landet --
  get settings() {
    return { weekGoal: 3, ...(this._load(STORAGE_KEYS.settings) ?? {}) };
  }

  updateSettings(patch) {
    this.storage.setItem(STORAGE_KEYS.settings, JSON.stringify({ ...this.settings, ...patch }));
  }

  // Eine neue Einheit aus einer Routine: vorbefüllt mit den zuletzt
  // tatsächlich ausgeführten Sätzen (Fallback: Vorgaben) – bei erreichtem
  // Wiederholungsziel automatisch um die Schrittweite erhöht.
  // form = Tagesform (top | ok | low), siehe „Tagesform“ oben.
  makeSession(rt, form = "top") {
    return {
      id: uid(),
      routineId: rt.id,
      routineName: rt.name,
      date: new Date().toISOString(),
      note: "",
      tags: [],
      form,
      exercises: rt.exercises.map((slot) => {
        const logged = this.makeLoggedExercise(this.active(slot), form);
        if (slot.superset) logged.superset = slot.superset;
        return logged;
      }),
    };
  }

  /// Geloggte Übung mit Vorbefüllung (auch zum Tauschen/Hinzufügen im Training).
  makeLoggedExercise(ex, form = "top") {
    const logged = { id: uid(), exerciseId: ex.id, name: ex.name, sets: this._prefillSets(ex, form) };
    if (this._isLight(ex, form)) logged.light = true;
    if (ex.pulleys) logged.pulleys = ex.pulleys;
    if (ex.deloadNext) logged.deload = true;
    // Was heute geplant war – Grundlage für das Urteil „gut/mittel/schlecht“.
    logged.planned = plannedSets(logged.sets, this.plan(ex).kind);
    return logged;
  }

  /// Rollenzahl (1 | 2) im laufenden Training wählen; merkt sie sich für die
  /// Übung. Beim allerersten Mal bekommt der bisherige Verlauf ohne
  /// Angabe die Rollenzahl `past`; ist sie gleich, wird nur beschriftet und die
  /// Gewichte bleiben. Sonst und danach ist es ein echter Wechsel: Offene Sätze werden auf die gleiche echte Last
  /// umgerechnet, abgehakte bleiben wie eingetragen. Liefert eine
  /// Rückgängig-Funktion.
  setPulleys(logged, pulleys, past = pulleys) {
    const ex = this.exercise(logged.exerciseId);
    const known = ex ? ex.pulleys : logged.pulleys;
    const oldPlanned = logged.planned;
    const oldLogged = logged.pulleys;
    const oldEx = ex && structuredClone(ex);
    const oldWeights = logged.sets.map((s) => [s, s.weight]);
    const stamped = [];
    const step = ex?.increment > 0 ? ex.increment : 2.5;
    const f = pulleys / (known ? pulleysOf(logged) : past);
    if (f !== 1)
      for (const s of logged.sets) if (!s.completed) s.weight = roundToStep(s.weight * f, step);
    if (f !== 1 && logged.planned)
      logged.planned = logged.planned.map((p) => (p.weight ? { ...p, weight: roundToStep(p.weight * f, step) } : p));
    logged.pulleys = pulleys;
    if (ex) {
      if (!known) {
        for (const s of this.sessions) for (const e of s.exercises)
          if (e.exerciseId === ex.id && !e.pulleys) { e.pulleys = past; stamped.push(e); }
      }
      if ((known ?? past) !== pulleys) {
        const g = pulleys / (known ?? past);
        for (const t of ex.targets) t.weight = roundToStep(t.weight * g, step);
        if (ex.nextWeight > 0) ex.nextWeight = roundToStep(ex.nextWeight * g, step);
      }
      ex.pulleys = pulleys;
      this._save();
    }
    const restore = (o, key, v) => { if (v === undefined) delete o[key]; else o[key] = v; };
    return () => {
      for (const [s, w] of oldWeights) s.weight = w;
      restore(logged, "pulleys", oldLogged);
      restore(logged, "planned", oldPlanned);
      for (const e of stamped) delete e.pulleys;
      if (ex) {
        for (const k of ["pulleys", "nextWeight", "targets"]) restore(ex, k, oldEx[k]);
        this._save();
      }
    };
  }

  /// Rollenzahl aller Einheiten einer Übung vor einem Datum richtigstellen; die
  /// eingetragenen Gewichte bleiben. Liefert eine Rückgängig-Funktion.
  correctPulleysBefore(exerciseId, date, pulleys) {
    const changed = [];
    for (const s of this.sessions) if (new Date(s.date) < new Date(date))
      for (const e of s.exercises) if (e.exerciseId === exerciseId) { changed.push([e, e.pulleys]); e.pulleys = pulleys; }
    this._save();
    return () => {
      for (const [e, old] of changed) { if (old) e.pulleys = old; else delete e.pulleys; }
      this._save();
    };
  }

  /// Ad-hoc-Übung nur für diese Einheit (nicht in einem Workout hinterlegt).
  makeAdhocExercise(name) {
    return { id: uid(), exerciseId: uid(), name, adhoc: true,
      sets: [{ id: uid(), reps: 8, weight: 0, isWarmup: false, completed: false }] };
  }

  /// Die Variante, die bei dieser Übung als Nächstes dran ist.
  active(slot) {
    return rotationState(slot, this.sessions).active;
  }

  /// Übungen eines Workouts für Listen: was dran ist plus Varianten mit Verlauf.
  trackedExercises(rt) {
    return rt.exercises.flatMap((slot) => {
      const active = this.active(slot);
      return variantsOf(slot).filter((v) => v === active || this.lastSession(v.id));
    });
  }

  /// Übung (oder Variante) per ID, über alle Workouts.
  exercise(id) {
    for (const r of this.routines) {
      const ex = r.exercises.flatMap(variantsOf).find((e) => e.id === id);
      if (ex) return ex;
    }
    return null;
  }

  /// Plan für die nächste Einheit dieser Übung (ohne laufende Einheit).
  plan(ex, history = this.history(ex.id)) {
    return progressionPlan(ex, history);
  }

  // Deload und von Hand festgelegtes Gewicht gelten auch an schlechten Tagen.
  _isLight(ex, form, history = this.history(ex.id)) {
    return form === "low" && ["reps", "up", "down"].includes(this.plan(ex, history).kind);
  }

  /// Tagesform im laufenden Training ändern: Übungen ohne abgehakten Satz werden
  /// neu vorbefüllt. Liefert eine Rückgängig-Funktion.
  applyForm(session, form) {
    const before = { form: session.form, ex: session.exercises.map((e) => ({ e, sets: e.sets, light: e.light, planned: e.planned })) };
    session.form = form;
    for (const e of session.exercises) {
      const ex = this.exercise(e.exerciseId);
      if (!ex || e.skipped || e.sets.some((s) => s.completed)) continue;
      const fresh = this.makeLoggedExercise(ex, form);
      e.sets = fresh.sets;
      e.planned = fresh.planned;
      if (fresh.light) e.light = true; else delete e.light;
    }
    return () => {
      session.form = before.form;
      for (const { e, sets, light, planned } of before.ex) {
        e.sets = sets;
        if (planned) e.planned = planned; else delete e.planned;
        if (light) e.light = true; else delete e.light;
      }
    };
  }

  // Leichter Tag, aber trotzdem mindestens so stark wie beim letzten normalen
  // Training? Dann zählt die Übung ganz normal für die Steigerung.
  _earnedDespiteLight(session, logged) {
    const pulleys = pulleysOf(this.exercise(logged.exerciseId));
    const ref = this.history(logged.exerciseId)
      .filter((h) => h.id !== session.id && !h.logged.light && !h.logged.deload &&
        new Date(h.date) < new Date(session.date)).at(-1);
    if (!ref) return true;
    const now = convertPulleys({ ...logged, sets: doneWorking(logged) }, pulleys);
    return exerciseTopWeight(now) >= exerciseTopWeight(ref.logged) &&
      progressSignal(now) >= progressSignal(ref.logged);
  }

  _prefillSets(ex, form = "top", history = this.history(ex.id)) {
    const p = this.plan(ex, history);
    if (p.kind === "start") {
      return ex.targets.map((t) => ({
        id: uid(), reps: t.reps, weight: t.weight, isWarmup: t.isWarmup, completed: false,
      }));
    }
    const sets = p.last.sets.map((s) => ({ reps: s.reps, weight: s.weight, isWarmup: s.isWarmup, isDrop: s.isDrop }));
    // Wurden letztes Mal Sätze ausgelassen (offene Sätze verworfen), fällt die
    // Satzzahl nicht unter deine übliche – das Maximum der letzten 3 Einheiten
    // (bei weniger als 2 Einheiten mindestens die Vorgabe). Fehlende Sätze
    // kommen mit dem letzten Arbeitsgewicht und der Wdh-Untergrenze dazu.
    const recent = history.filter((e) => !e.logged.deload && !e.logged.light).slice(-3);
    let want = Math.max(0, ...recent.map((e) => workingSets(e.logged.sets).length));
    if (recent.length < 2) want = Math.max(want, ex.targets.filter((t) => !t.isWarmup).length);
    if (p.last.converted) for (const s of sets) s.weight = roundToStep(s.weight, p.step || 2.5);
    const work = workingSets(sets);
    for (let i = work.length; i < want; i++)
      sets.push({ reps: p.range.min, weight: work.at(-1)?.weight ?? 0, isWarmup: false });

    const { min, max } = p.range;
    const step = p.step || 2.5;
    const filled = sets.map((s) => {
      let { reps, weight } = s;
      if (s.isDrop) {
        // Dropsatz wie letztes Mal; ändert sich das Arbeitsgewicht, zieht er im
        // gleichen Verhältnis mit.
        if (p.from > 0 && p.to !== p.from) weight = roundToStep(weight * p.to / p.from, step);
      } else if (!s.isWarmup) {
        if (p.kind === "up") { weight += p.step; reps = min; }
        else if (p.kind === "down") { weight = Math.max(0, weight - p.step); reps = min; }
        else if (p.kind === "deload") weight = roundToStep(weight * DELOAD_FACTOR, step);
        else if (p.kind === "manual") weight = p.to;
        else if (p.kind === "reps" && form === "top") reps = p.bodyweight ? reps + 1 : Math.min(reps + 1, max);
      }
      return { id: uid(), reps, weight, isWarmup: s.isWarmup, ...(s.isDrop && { isDrop: true }), completed: false };
    });
    return this._isLight(ex, form, history) ? lightenSets(filled, p.step, min) : filled;
  }

  // -- Urteil: Wie gut war das Training, gemessen am Plan? --

  /// Geplante Arbeitssätze einer geloggten Übung. Einheiten von vor dem Urteil
  /// haben keinen gespeicherten Plan; er wird aus dem Verlauf davor nachgerechnet.
  /// null = nicht bewertbar (nur heute hinzugefügt, gelöscht, erstes Mal).
  _plannedFor(session, logged, historyOf) {
    if (logged.planned) return logged.planned;
    const ex = this.exercise(logged.exerciseId);
    if (!ex) return null;
    const before = historyOf(ex.id).filter((h) => h.id !== session.id && new Date(h.date) < new Date(session.date));
    if (!before.length) return null;
    const then = { ...ex, nextWeight: 0, deloadNext: !!logged.deload };
    const f = pulleysOf(logged) / pulleysOf(ex);
    return plannedSets(this._prefillSets(then, session.form ?? "top", before), "reps")
      .map((p) => ({ ...p, weight: p.weight * f }));
  }

  /// Urteil einer Einheit oder null, wenn es keinen Plan zum Vergleichen gibt:
  /// { score 0–100, level, total, met, near, exercises: [{ name, planned, done,
  ///   marks, score }] }. historyOf erlaubt einen Zwischenspeicher für Listen.
  rateSession(session, historyOf = (id) => this.history(id)) {
    const exercises = [];
    for (const e of session.exercises) {
      const planned = this._plannedFor(session, e, historyOf);
      if (!planned?.length) continue;
      const done = e.skipped ? [] : doneWorking(e);
      // Anderes Gerät (Gewicht mehr als halbiert/verdoppelt): nicht vergleichbar.
      const a = Math.max(...planned.map((p) => p.weight ?? 0)), b = topWorkingWeight(done);
      if (a > 0 && b > 0 && (b < a * 0.5 || b > a * 2)) continue;
      const marks = planned.map((p, i) => setMark(p, done[i]));
      exercises.push({ id: e.exerciseId, name: e.name, planned, done, marks,
        score: marks.reduce((n, k) => n + MARK_POINTS[k], 0) / marks.length });
    }
    const all = exercises.flatMap((e) => e.marks);
    if (!all.length) return null;
    const score = Math.round(100 * all.reduce((n, k) => n + MARK_POINTS[k], 0) / all.length);
    return { score, level: ratingLevel(score), total: all.length,
      met: all.filter((k) => k === "met").length, near: all.filter((k) => k === "near").length, exercises };
  }

  /// Urteile vieler Einheiten (Map id → Urteil | null), Verlauf nur einmal je Übung.
  rateSessions(sessions = this.sessions) {
    const cache = new Map();
    const historyOf = (id) => {
      if (!cache.has(id)) cache.set(id, this.history(id));
      return cache.get(id);
    };
    return new Map(sessions.map((s) => [s.id, this.rateSession(s, historyOf)]));
  }

  // -- Deload per Tipp: nächste Einheit der Übung mit −10 % --
  scheduleDeload(exerciseId, on = true) {
    const ex = this.exercise(exerciseId);
    if (!ex) return;
    if (on) ex.deloadNext = true; else delete ex.deloadNext;
    this._save();
  }

  saveSession(session) {
    for (const e of session.exercises) if (e.light && this._earnedDespiteLight(session, e)) delete e.light;
    const idx = this.sessions.findIndex((s) => s.id === session.id);
    if (idx >= 0) this.sessions[idx] = session;
    else this.sessions.unshift(session);
    // Absolvierter Deload bzw. von Hand gesetztes Gewicht → Vormerkung erledigt.
    for (const e of session.exercises) {
      const ex = this.exercise(e.exerciseId);
      if (!ex || !workingSets(e.sets).length) continue;
      if (e.deload) delete ex.deloadNext;
      delete ex.nextWeight;
    }
    // Bewusst KEINE automatische Gewichtserhöhung mehr: Der Tracker prüft den
    // Fortschritt (progressionStatus) und schlägt vor – erhöhen tut der Nutzer
    // selbst über applySuggestedIncrease.
    this._save();
  }

  deleteSession(id) {
    this.sessions = this.sessions.filter((s) => s.id !== id);
    this._save();
  }

  // Verlauf einer Übung, chronologisch (älteste zuerst). `logged` ist auf die
  // aktuelle Rollenzahl der Übung umgerechnet, `raw` ist wie eingetragen.
  history(exerciseId) {
    const pulleys = pulleysOf(this.exercise(exerciseId));
    return this.sessions
      .slice()
      .sort((a, b) => new Date(a.date) - new Date(b.date))
      .map((s) => {
        // Übersprungene Übungen (keine Arbeitssätze) zählen nicht als Einheit –
        // sonst würden sie als „kein Fortschritt“ in die Stagnation eingehen.
        const logged = s.exercises.find((e) => e.exerciseId === exerciseId && workingSets(e.sets).length);
        return logged ? { id: s.id, date: s.date, logged: convertPulleys(logged, pulleys), raw: logged } : null;
      })
      .filter(Boolean);
  }

  lastSession(exerciseId) {
    const h = this.history(exerciseId);
    return h.length ? h[h.length - 1] : null;
  }

  /// Verlauf inkl. einer laufenden (noch nicht gespeicherten) Einheit: Die
  /// Live-Einheit ersetzt ggf. ihre bereits gespeicherte Fassung (gleiche ID)
  /// und zählt als neueste Einheit – so spiegelt der Status live wider, was
  /// gerade eingetragen ist (z. B. mehr Gewicht → „Fortschritt“).
  _historyWithLive(exerciseId, liveSession) {
    const h = this.history(exerciseId);
    const logged = liveSession?.exercises.find((e) => e.exerciseId === exerciseId && workingSets(e.sets).length);
    if (!logged) return h;
    return [...h.filter((e) => e.id !== liveSession.id),
      { id: liveSession.id, date: liveSession.date, raw: logged,
        logged: convertPulleys(logged, pulleysOf(this.exercise(exerciseId))) }];
  }

  /// Status einer Übung für Steigerung-Tab und „Warum?“. kind ∈ noData |
  /// progressing | maintaining | readyToIncrease | tooHeavy | stalled |
  /// deloadSuggested | deloadPlanned | deloaded | fresh (nach Pause/Gerätewechsel).
  /// liveSession (optional): laufende Einheit, die als neueste mitzählt.
  progressionStatus(ex, liveSession = null) {
    // Leichte Tage (Tagesform) sind kein Rückschritt.
    const all = this._historyWithLive(ex.id, liveSession).filter((e) => !e.logged.light);
    if (ex.deloadNext && !(all.at(-1)?.logged.deload)) return { kind: "deloadPlanned" };
    // Nach einem Deload beginnt die Bewertung frisch.
    const dl = all.findLastIndex((e) => e.logged.deload);
    if (dl >= 0 && dl === all.length - 1) return { kind: "deloaded" };
    const afterDeload = dl >= 0 ? all.slice(dl + 1) : all;
    // Nach Pause bzw. Gerätewechsel zählt nur der aktuelle Abschnitt.
    const fresh = freshStart(afterDeload);
    const entries = afterDeload.slice(fresh.index);
    if (entries.length === 0) return { kind: "noData" };
    if (fresh.reason && entries.length === 1) {
      const p = progressionPlan({ ...ex, deloadNext: false, nextWeight: 0 }, entries);
      if (p.kind !== "up") return { kind: "fresh", reason: fresh.reason };
    }
    const last = entries[entries.length - 1];

    // 1) Obergrenze in allen Sätzen geschafft bzw. zweimal zu schwer?
    const plan = progressionPlan({ ...ex, deloadNext: false, nextWeight: 0 }, entries);
    if (plan.kind === "up") return { kind: "readyToIncrease", suggested: plan.to, delta: plan.step };
    if (plan.kind === "down") return { kind: "tooHeavy", suggested: plan.to, delta: plan.step };

    // 2) Festgefahren? Wie viele Einheiten ist der letzte Bestwert her?
    const signals = entries.map((e) => progressSignal(e.logged));
    let bestIdx = 0;
    for (let i = 1; i < signals.length; i++) if (signals[i] > signals[bestIdx]) bestIdx = i;
    const sinceBest = (entries.length - 1) - bestIdx;
    if (sinceBest >= 5) return { kind: "deloadSuggested", sessions: sinceBest };
    if (sinceBest >= 3) return { kind: "stalled", sessions: sinceBest };

    // 3) Fortschritt gegenüber der vorletzten Einheit?
    if (entries.length < 2) return { kind: "progressing", delta: 0 };
    const delta = progressSignal(last.logged) - progressSignal(entries[entries.length - 2].logged);
    return delta > 0.01 ? { kind: "progressing", delta } : { kind: "maintaining" };
  }

  /// Kennzahlen der letzten beiden Einheiten einer Übung – Datenbasis für die
  /// „Warum?“-Erklärung hinter der Status-Pille. null bei < 2 Einheiten.
  progressComparison(exerciseId, liveSession = null) {
    const h = this._historyWithLive(exerciseId, liveSession).filter((e) => !e.logged.light);
    if (h.length < 2) return null;
    const metrics = (e) => {
      const ws = workingSets(e.logged.sets);
      return {
        date: e.date,
        best: bestWorkingSet(e.logged),
        e1rm: best1RM(e.logged),
        top: exerciseTopWeight(e.logged),
        reps: ws.reduce((n, s) => n + s.reps, 0),
        volume: exerciseVolume(e.logged),
        sets: ws.length,
        signal: progressSignal(e.logged),
      };
    };
    return { prev: metrics(h[h.length - 2]), last: metrics(h[h.length - 1]) };
  }

  /// Arbeitsgewicht von Hand festlegen: gilt für alle Arbeitssätze der
  /// nächsten Einheit (und als Vorgabe, falls es noch keinen Verlauf gibt).
  setTargetWeight(weight, routineId, exerciseId) {
    const ex = this.exercise(exerciseId);
    if (!ex) return;
    for (const t of ex.targets) if (!t.isWarmup) t.weight = weight;
    if (this.history(exerciseId).length) ex.nextWeight = weight;
    this._save();
  }

  upsertRoutine(rt) {
    const idx = this.routines.findIndex((r) => r.id === rt.id);
    if (idx >= 0) this.routines[idx] = rt;
    else this.routines.push(rt);
    this._save();
  }

  deleteRoutine(id) {
    this.routines = this.routines.filter((r) => r.id !== id);
    this._save();
  }

  // -- Entwurf einer laufenden Einheit (übersteht Reload/App-Schließen) --

  saveDraft(session) {
    this.storage.setItem(STORAGE_KEYS.draft, JSON.stringify(session));
  }

  loadDraft() {
    return this._load(STORAGE_KEYS.draft);
  }

  clearDraft() {
    if (this.storage.removeItem) this.storage.removeItem(STORAGE_KEYS.draft);
    else this.storage.setItem(STORAGE_KEYS.draft, "");
  }

  // -- Backup --

  exportData() {
    return JSON.stringify(
      { app: "iron-journal", version: 1, exportedAt: new Date().toISOString(),
        routines: this.routines, sessions: this.sessions },
      null, 2
    );
  }

  /// Importiert ein Backup. Liefert true bei Erfolg, false bei ungültigen Daten.
  importData(json) {
    try {
      const d = JSON.parse(json);
      if (!Array.isArray(d.routines) || !Array.isArray(d.sessions)) return false;
      this.routines = d.routines;
      this.sessions = d.sessions;
      this.backfillRepRanges();
      this._save();
      return true;
    } catch {
      return false;
    }
  }
}

// MARK: - Seed-Daten (aus den Notizen, identisch zur iOS-App)

export function seedRoutines() {
  const t = setTarget;
  return [
    routine("Push", [
      exercise("Brustpresse", [t(8, 15), t(8, 20), t(6, 25), t(8, 25)], 2.5),
      exercise("Fly", [t(6, 25), t(7, 25), t(8, 27.5), t(8, 27.5)], 2.5),
      exercise("Trizeps", [t(8, 16.25), t(8, 21.25), t(8, 21.25), t(8, 21.25)], 1.25),
      exercise("Seitheben", [t(10, 20), t(8, 25), t(8, 25), t(8, 25)], 2.5),
      exercise("Schulterpresse", [t(8, 7.5), t(8, 10), t(6, 10)], 2.5),
    ]),
    routine("Rücken", [
      exercise("Latzug", [t(8, 35, true), t(8, 42.5), t(10, 42.5), t(8, 42.5)], 2.5),
      exercise("Rudern", [t(8, 35), t(6, 42.5), t(5, 42.5), t(5, 42.5)], 2.5),
      exercise("Überzug", [t(8, 13.6), t(8, 15.9), t(6, 15.9), t(6, 15.9)], 2.3),
      exercise("Facepulls", [t(15, 15), t(15, 15), t(15, 15)], 2.5, "Gewicht nach Gefühl"),
      exercise("Bizeps (Preacher, Z-Stange)", [t(8, 5), t(10, 5), t(10, 5), t(12, 5)], 1.25),
    ]),
    routine("Zuhause", [exercise("Liegestütze", [t(25, 0)], 0, "Körpergewicht")]),
  ];
}

// MARK: - Formatierung (de-DE)

const nf = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 2 });

export function fmtWeight(value) {
  if (value === 0) return "–";
  return nf.format(value) + " kg";
}

export function fmtWeightShort(value) {
  if (value === 0) return "KG"; // Körpergewicht
  return nf.format(value);
}

/// Kompakte Darstellung großer kg-Werte (Trainingsvolumen): ab 1 t in Tonnen,
/// damit vierstellige Zahlen die Kacheln nicht sprengen.
export function fmtVolume(value) {
  if (!value) return "–";
  if (Math.abs(value) >= 1000) {
    return new Intl.NumberFormat("de-DE", { maximumFractionDigits: 1 }).format(value / 1000) + " t";
  }
  return Math.round(value) + " kg";
}

/// Wert einer Workout-Metrik für die UI (kg-Metriken kompakt, Sätze als Zahl).
export function fmtMetric(value, metric) {
  if (!metric || metric.unit !== "kg") return nf.format(Math.round(value));
  return metric.key === "volume" ? fmtVolume(value) : nf.format(Math.round(value)) + " kg";
}

export function fmtDate(iso) {
  return new Date(iso).toLocaleDateString("de-DE", {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
}
