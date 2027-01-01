// Node-Tests für den portierten Progressive-Overload-Tracker
// Ausführen:  node web/test.mjs
import {
  Store, routine, exercise, setTarget,
  exerciseVolume, sessionVolume, exerciseTopWeight, epley1RM, best1RM, progressSignal,
  bestWorkingSet, warmupTargets, roundToStep, topWorkingWeight,
  linearTrend, weeklyVolumes, rangeStart, trainingHeatmap, personalRecords,
  workoutStats, WORKOUT_METRICS, sessionStrengthIndex, fmtVolume, fmtMetric, uid,
  liftClass, repRange, progressionPlan,
  restSeconds, nextRoutine, weekGoalStatus, sessionSummary, resolveOpenSets,
  setMark, repRangeFromHistory, freshStart, lightWeight,
  rotationState, makeVariant, addVariant, promoteVariant, removeVariant, variantSuggestions,
  supersetOf, linkSuperset, sessionBlocks, supersetRoundOpen,
} from "./model.js";

// In-Memory-Storage als localStorage-Ersatz.
function memStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, v),
    removeItem: (k) => m.delete(k),
  };
}

let pass = 0, fail = 0;
function eq(actual, expected, msg) {
  const ok = Math.abs(actual - expected) < 1e-6;
  if (ok) { pass++; }
  else { fail++; console.error(`✗ ${msg}\n    erwartet ${expected}, war ${actual}`); }
}
function eqs(actual, expected, msg) {
  if (actual === expected) { pass++; }
  else { fail++; console.error(`✗ ${msg}\n    erwartet ${expected}, war ${actual}`); }
}
function freshStore(routines) {
  const s = new Store(memStorage());
  s.sessions = [];
  s.routines = routines;
  return s;
}
function completeAllWorking(session) {
  for (const e of session.exercises)
    for (const set of e.sets) if (!set.isWarmup) set.completed = true;
}
const w = (s, i = 0) => s.routines[0].exercises[0].targets[i].weight;

// Loggt eine Einheit mit explizit gesetzten Arbeitssätzen: sets = [[reps, weight, completed], …]
function logSession(s, r, secs, sets) {
  const ses = s.makeSession(r);
  ses.date = new Date(secs).toISOString();
  ses.exercises[0].sets = sets.map(([reps, weight, completed]) => ({
    id: "x", reps, weight, isWarmup: false, completed,
  }));
  s.saveSession(ses);
}
const ex0 = (s) => s.routines[0].exercises[0];

// ---------- Kein Auto-Increase mehr beim Speichern ----------
// 1
{
  const r = routine("Push", [exercise("Bankdrücken", [setTarget(8, 20)], 2.5)]);
  const s = freshStore([r]);
  const ses = s.makeSession(r); completeAllWorking(ses); s.saveSession(ses);
  eq(w(s), 20, "Speichern erhöht das Gewicht NICHT mehr automatisch");
}
// 2
{
  const r = routine("Push", [exercise("Bankdrücken", [setTarget(8, 15, true), setTarget(8, 20)], 2.5)]);
  const s = freshStore([r]);
  const ses = s.makeSession(r); completeAllWorking(ses); s.saveSession(ses);
  eq(w(s, 0), 15, "Aufwärmsatz unverändert");
  eq(w(s, 1), 20, "Arbeitssatz nach Speichern unverändert");
}

// ---------- Arbeitsgewicht von Hand ----------
// 3: ohne Verlauf → Vorgabe ändern
{
  const r = routine("Push", [exercise("Bankdrücken", [setTarget(8, 15, true), setTarget(8, 20)], 2.5)]);
  const s = freshStore([r]);
  s.setTargetWeight(30, r.id, ex0(s).id);
  eq(w(s, 0), 15, "Aufwärmsatz bleibt");
  eq(s.makeSession(r).exercises[0].sets[1].weight, 30, "ohne Verlauf: neue Vorgabe wird vorbefüllt");
}
// 4: mit Verlauf → gilt für die nächste Einheit, danach wieder Automatik
{
  const r = routine("Push", [exercise("Bankdrücken", [setTarget(8, 20), setTarget(8, 20)], 2.5)]);
  const s = freshStore([r]);
  logSession(s, r, 1000, [[8, 20, true], [8, 20, true]]);
  s.setTargetWeight(25, r.id, ex0(s).id);
  const ses = s.makeSession(r);
  eq(ses.exercises[0].sets[0].weight, 25, "von Hand gesetztes Gewicht wird vorbefüllt");
  eq(ses.exercises[0].sets[1].weight, 25, "für alle Arbeitssätze");
  ses.date = new Date(2000).toISOString(); completeAllWorking(ses); s.saveSession(ses);
  eqs(ex0(s).nextWeight, undefined, "nach dem Training erledigt");
}

// ---------- Doppelprogression: Spanne ----------
{
  eqs(JSON.stringify(repRange(exercise("Brustpresse", [setTarget(8, 15), setTarget(8, 20), setTarget(6, 25), setTarget(8, 25)]))),
    '{"min":8,"max":12}', "Spanne aus häufigster Ziel-Wdh (8) → 8–12");
  eqs(JSON.stringify(repRange(exercise("Rudern", [setTarget(8, 35), setTarget(6, 40), setTarget(5, 40), setTarget(5, 40)]))),
    '{"min":5,"max":9}', "Rudern: meist 5 → 5–9");
  const own = exercise("Seitheben", [setTarget(8, 10)]); own.repRange = { min: 10, max: 15 };
  eqs(JSON.stringify(repRange(own)), '{"min":10,"max":15}', "eigene Spanne gewinnt");
}

// ---------- Doppelprogression: Vorbefüllung ----------
// P1: ohne Verlauf → Vorgaben
{
  const r = routine("Push", [exercise("Bankdrücken", [setTarget(8, 15, true), setTarget(8, 20)], 2.5)]);
  const s = freshStore([r]);
  const ses = s.makeSession(r);
  eq(ses.exercises[0].sets.length, 2, "Vorbefüllung ohne Verlauf: Satzanzahl aus Vorgaben");
  eq(ses.exercises[0].sets[1].weight, 20, "Vorbefüllung ohne Verlauf: Gewicht aus Vorgaben");
  eqs(s.plan(ex0(s)).kind, "start", "Plan: start");
}
// P2: unter der Obergrenze → gleiches Gewicht, +1 Wdh je Satz
{
  const r = routine("Push", [exercise("Bankdrücken", [setTarget(8, 15, true), setTarget(8, 20), setTarget(8, 20)], 2.5)]);
  const s = freshStore([r]);
  const ses = s.makeSession(r);
  ses.exercises[0].sets[1].completed = true; ses.exercises[0].sets[2].completed = true;
  ses.exercises[0].sets[2].reps = 7;
  s.saveSession(ses);
  const next = s.makeSession(r);
  eqs(s.plan(ex0(s)).kind, "reps", "Plan: Wdh steigern");
  eq(next.exercises[0].sets[0].weight, 15, "Aufwärmsatz unverändert");
  eq(next.exercises[0].sets[0].reps, 8, "Aufwärm-Wdh unverändert");
  eq(next.exercises[0].sets[1].weight, 20, "gleiches Gewicht");
  eq(next.exercises[0].sets[1].reps, 9, "8 → Ziel 9");
  eq(next.exercises[0].sets[2].reps, 8, "7 → Ziel 8");
  eqs(next.exercises[0].sets[1].completed, false, "vorbefüllte Sätze sind nicht abgehakt");
}
// P3: Wdh-Ziel wird an der Obergrenze gedeckelt
{
  const r = routine("Push", [exercise("Bankdrücken", [setTarget(8, 20), setTarget(8, 20)], 2.5)]);
  const s = freshStore([r]);
  logSession(s, r, 1000, [[12, 20, true], [11, 20, true]]);
  const next = s.makeSession(r);
  eq(next.exercises[0].sets[0].reps, 12, "an der Obergrenze bleibt 12");
  eq(next.exercises[0].sets[1].reps, 12, "11 → 12");
  eq(next.exercises[0].sets[1].weight, 20, "noch nicht alle Sätze oben → Gewicht bleibt");
}
// P4: alle Sätze an der Obergrenze → +1 Schritt, zurück auf Untergrenze
{
  const r = routine("Push", [exercise("Bankdrücken", [setTarget(8, 15, true), setTarget(8, 20), setTarget(8, 20)], 2.5)]);
  const s = freshStore([r]);
  const ses = s.makeSession(r);
  ses.exercises[0].sets = [
    { id: "w", reps: 8, weight: 15, isWarmup: true, completed: false },
    { id: "a", reps: 12, weight: 20, isWarmup: false, completed: true },
    { id: "b", reps: 13, weight: 20, isWarmup: false, completed: true },
  ];
  s.saveSession(ses);
  const p = s.plan(ex0(s));
  eqs(p.kind, "up", "Plan: Gewicht hoch");
  eq(p.to, 22.5, "genau ein Schritt");
  const next = s.makeSession(r);
  eq(next.exercises[0].sets[0].weight, 15, "Aufwärmsatz bleibt");
  eq(next.exercises[0].sets[1].weight, 22.5, "Arbeitssatz +2,5 kg");
  eq(next.exercises[0].sets[2].reps, 8, "Wdh zurück auf Untergrenze");
}
// P5: Obergrenze, aber Satz nicht abgehakt bzw. zu wenige Sätze → keine Erhöhung
{
  const r = routine("Push", [exercise("Bankdrücken", [setTarget(8, 20), setTarget(8, 20)], 2.5)]);
  const s = freshStore([r]);
  logSession(s, r, 1000, [[12, 20, true], [12, 20, false]]);
  eqs(s.plan(ex0(s)).kind, "reps", "nicht abgehakt → keine Erhöhung");
  logSession(s, r, 2000, [[12, 20, true]]);
  eq(s.makeSession(r).exercises[0].sets.length, 2, "fehlender Satz ergänzt");
  eqs(s.plan(ex0(s)).kind, "reps", "nur 1 von 2 Sätzen → keine Erhöhung");
}
// P6: zweimal in Folge unter der Untergrenze → einen Schritt zurück (einmal nicht)
{
  const r = routine("Push", [exercise("Bankdrücken", [setTarget(8, 30), setTarget(8, 30)], 2.5)]);
  const s = freshStore([r]);
  logSession(s, r, 1000, [[6, 30, true], [5, 30, true]]);
  eqs(s.plan(ex0(s)).kind, "reps", "ein schlechter Tag ändert nichts");
  logSession(s, r, 2000, [[7, 30, true], [6, 30, true]]);
  const p = s.plan(ex0(s));
  eqs(p.kind, "down", "zweimal zu schwer → runter");
  eq(p.to, 27.5, "einen Schritt");
  const next = s.makeSession(r);
  eq(next.exercises[0].sets[0].weight, 27.5, "vorbefüllt mit 27,5 kg");
  eq(next.exercises[0].sets[0].reps, 8, "Wdh auf Untergrenze");
}
// P7: Körpergewicht → immer +1 Wdh, nie Gewicht
{
  const r = routine("Zuhause", [exercise("Liegestütze", [setTarget(25, 0)], 0)]);
  const s = freshStore([r]);
  logSession(s, r, 1000, [[30, 0, true]]);
  const next = s.makeSession(r);
  eq(next.exercises[0].sets[0].weight, 0, "Körpergewicht bleibt 0");
  eq(next.exercises[0].sets[0].reps, 31, "+1 Wdh, ohne Obergrenze");
}

// ---------- Statuslogik ----------
// 5: noData
{
  const r = routine("Push", [exercise("Bankdrücken", [setTarget(8, 20)], 2.5)]);
  const s = freshStore([r]);
  eqs(s.progressionStatus(ex0(s)).kind, "noData", "noData ohne Verlauf");
}
// 6: progressing
{
  const r = routine("Push", [exercise("Bankdrücken", [setTarget(5, 100)], 2.5)]);
  const s = freshStore([r]);
  logSession(s, r, 1000, [[5, 100, true]]);
  logSession(s, r, 2000, [[5, 105, true]]);
  const st = s.progressionStatus(ex0(s));
  eqs(st.kind, "progressing", "progressing bei steigendem e1RM");
}
// 7: maintaining
{
  const r = routine("Push", [exercise("Bankdrücken", [setTarget(5, 100)], 2.5)]);
  const s = freshStore([r]);
  logSession(s, r, 1000, [[5, 100, true]]);
  logSession(s, r, 2000, [[5, 100, true]]);
  eqs(s.progressionStatus(ex0(s)).kind, "maintaining", "maintaining bei gleichem e1RM");
}
// 8: stalled
{
  const r = routine("Push", [exercise("Bankdrücken", [setTarget(5, 100)], 2.5)]);
  const s = freshStore([r]);
  logSession(s, r, 1000, [[5, 100, true]]);
  logSession(s, r, 2000, [[5, 95, true]]);
  logSession(s, r, 3000, [[5, 95, true]]);
  logSession(s, r, 4000, [[5, 95, true]]);
  const st = s.progressionStatus(ex0(s));
  eqs(st.kind, "stalled", "stalled nach 3 Einheiten ohne Bestwert");
  eq(st.sessions, 3, "stalled zählt 3 Einheiten");
}
// 9: deloadSuggested
{
  const r = routine("Push", [exercise("Bankdrücken", [setTarget(5, 100)], 2.5)]);
  const s = freshStore([r]);
  logSession(s, r, 1000, [[5, 100, true]]);
  for (let i = 1; i <= 5; i++) logSession(s, r, 1000 + i * 1000, [[5, 95, true]]);
  const st = s.progressionStatus(ex0(s));
  eqs(st.kind, "deloadSuggested", "deloadSuggested nach 5 Einheiten");
  eq(st.sessions, 5, "deload zählt 5 Einheiten");
}
// 10: readyToIncrease = alle Sätze an der Obergrenze
{
  const r = routine("Push", [exercise("Bankdrücken", [setTarget(8, 20)], 2.5)]);
  const s = freshStore([r]);
  logSession(s, r, 1000, [[12, 20, true]]);
  const st = s.progressionStatus(ex0(s));
  eqs(st.kind, "readyToIncrease", "readyToIncrease an der Obergrenze");
  eq(st.suggested, 22.5, "nächstes Mal 22,5 kg");
}
// 10b: tooHeavy
{
  const r = routine("Push", [exercise("Bankdrücken", [setTarget(8, 30)], 2.5)]);
  const s = freshStore([r]);
  logSession(s, r, 1000, [[5, 30, true]]);
  logSession(s, r, 2000, [[6, 30, true]]);
  eqs(s.progressionStatus(ex0(s)).kind, "tooHeavy", "zweimal unter der Spanne → zu schwer");
}
// 11: Körpergewicht → kein readyToIncrease (increment 0)
{
  const r = routine("Zuhause", [exercise("Liegestütze", [setTarget(25, 0)], 0)]);
  const s = freshStore([r]);
  logSession(s, r, 1000, [[25, 0, true]]);
  logSession(s, r, 2000, [[25, 0, true]]);
  eqs(s.progressionStatus(ex0(s)).kind, "maintaining", "Körpergewicht: kein Gewichtsvorschlag");
}

// 11b: Live-Status – die laufende Einheit zählt als neueste mit
{
  const r = routine("Push", [exercise("Bankdrücken", [setTarget(5, 100)], 2.5)]);
  const s = freshStore([r]);
  logSession(s, r, 1000, [[5, 100, true]]);
  logSession(s, r, 2000, [[5, 95, true]]);
  logSession(s, r, 3000, [[5, 95, true]]);
  logSession(s, r, 4000, [[5, 95, true]]);
  eqs(s.progressionStatus(ex0(s)).kind, "stalled", "gespeichert: stagniert");
  const live = s.makeSession(r);
  live.date = new Date(5000_000).toISOString();
  live.exercises[0].sets = [{ id: "x", reps: 5, weight: 95, isWarmup: false, completed: false }];
  eqs(s.progressionStatus(ex0(s), live).kind, "stalled", "live gleiches Gewicht → weiter stagniert");
  live.exercises[0].sets[0].weight = 102.5;
  const st = s.progressionStatus(ex0(s), live);
  eqs(st.kind, "progressing", "live mehr Gewicht → Fortschritt statt stagniert");
  eq(st.delta, epley1RM(102.5, 5) - epley1RM(95, 5), "Delta gegenüber letzter Einheit");
  eqs(s.progressionStatus(ex0(s)).kind, "stalled", "ohne Live-Einheit unverändert");
  const cmp = s.progressComparison(ex0(s).id, live);
  eq(cmp.last.top, 102.5, "Warum-Vergleich nutzt die Live-Einheit");
  // Bereits gespeicherte Einheit erneut bearbeitet → ersetzt, nicht doppelt gezählt.
  const saved = s.sessions[0];
  const edit = JSON.parse(JSON.stringify(saved));
  edit.exercises[0].sets[0].weight = 102.5;
  eqs(s.progressionStatus(ex0(s), edit).kind, "progressing", "Live-Fassung ersetzt die gespeicherte");
}

// 11c: Übungsklassen
{
  eqs(liftClass("Kniebeugen"), "lower", "Kniebeugen = Unterkörper");
  eqs(liftClass("Beinstrecker"), "small", "Beinstrecker = Isolation (vor Unterkörper geprüft)");
  eqs(liftClass("Bankdrücken"), "upper", "Standard = Oberkörper-Grundübung");
}

// ---------- Verlauf ----------
// 12
{
  const r = routine("Push", [exercise("Bankdrücken", [setTarget(8, 20)], 2.5)]);
  const s = freshStore([r]);
  const exId = ex0(s).id;
  const older = s.makeSession(r); older.date = new Date(1000_000).toISOString();
  const newer = s.makeSession(r); newer.date = new Date(2000_000).toISOString();
  s.saveSession(newer); s.saveSession(older);
  const h = s.history(exId);
  eq(h.length, 2, "Verlauf zählt beide");
  eq(new Date(h[0].date).getTime(), 1000_000, "ältester zuerst");
  eq(new Date(s.lastSession(exId).date).getTime(), 2000_000, "lastSession = neuster");
}

// ---------- Abgeleitete Werte ----------
{
  const logged = { sets: [
    { reps: 8, weight: 20, isWarmup: false, completed: true },
    { reps: 10, weight: 5, isWarmup: true, completed: true },
  ]};
  eq(exerciseVolume(logged), 160, "Volumen nur Arbeitssätze");
  eq(exerciseTopWeight(logged), 20, "Top-Gewicht nur Arbeitssätze");
}

// 1RM-Schätzung (Epley) + Fortschrittssignal
{
  eq(epley1RM(100, 1), 100, "1RM bei 1 Wdh = Gewicht");
  eq(epley1RM(20, 8), 20 * (1 + 8 / 30), "Epley-Formel");
  eq(epley1RM(0, 25), 0, "Körpergewicht → kein 1RM");
  const logged = { sets: [
    { reps: 8, weight: 20, isWarmup: false, completed: true },
    { reps: 5, weight: 25, isWarmup: false, completed: true },
    { reps: 12, weight: 40, isWarmup: true, completed: true },
  ]};
  eq(best1RM(logged), 25 * (1 + 5 / 30), "best1RM ignoriert Aufwärmsätze");
  eq(progressSignal({ sets: [{ reps: 5, weight: 100, isWarmup: false }] }),
     100 * (1 + 5 / 30), "progressSignal = e1RM");
  eq(progressSignal({ sets: [{ reps: 12, weight: 0, isWarmup: false }] }),
     12, "progressSignal Körpergewicht = Wdh");
}

// Bester Arbeitssatz + „Warum?“-Vergleich (Datenbasis der Status-Pille)
{
  const logged = { sets: [
    { reps: 12, weight: 40, isWarmup: true, completed: true },
    { reps: 8, weight: 20, isWarmup: false, completed: true },
    { reps: 5, weight: 25, isWarmup: false, completed: true },
  ]};
  eq(bestWorkingSet(logged).weight, 25, "bestWorkingSet: höchstes e1RM, Aufwärmen ignoriert");
  eq(bestWorkingSet({ sets: [
    { reps: 10, weight: 0, isWarmup: false }, { reps: 14, weight: 0, isWarmup: false },
  ] }).reps, 14, "bestWorkingSet Körpergewicht: meiste Wdh");
  eqs(bestWorkingSet({ sets: [] }), null, "bestWorkingSet ohne Sätze → null");
}
{
  const r = routine("Push", [exercise("Bankdrücken", [setTarget(8, 20)], 2.5)]);
  const s = freshStore([r]);
  eqs(s.progressComparison(ex0(s).id), null, "progressComparison braucht 2 Einheiten (0 vorhanden)");
  logSession(s, r, 1000, [[8, 80, true]]);
  eqs(s.progressComparison(ex0(s).id), null, "progressComparison braucht 2 Einheiten (1 vorhanden)");
  logSession(s, r, 2000, [[8, 80, true], [9, 82.5, true]]);
  const cmp = s.progressComparison(ex0(s).id);
  eq(cmp.prev.top, 80, "Vergleich: Top-Gewicht der vorletzten Einheit");
  eq(cmp.last.top, 82.5, "Vergleich: Top-Gewicht der letzten Einheit");
  eq(cmp.last.best.reps, 9, "Vergleich: bester Satz der letzten Einheit (höchstes e1RM)");
  eq(cmp.last.sets, 2, "Vergleich: Arbeitssätze gezählt");
  eq(cmp.last.reps, 17, "Vergleich: Wiederholungen summiert");
  eq(cmp.last.volume, 8 * 80 + 9 * 82.5, "Vergleich: Volumen der letzten Einheit");
  eq(cmp.last.signal - cmp.prev.signal, epley1RM(82.5, 9) - epley1RM(80, 8),
     "Vergleich: Signal-Delta = e1RM-Delta des besten Satzes");
}

// Aufwärmsätze (Rampe zum Arbeitsgewicht)
{
  eq(roundToStep(34, 2.5), 35, "roundToStep rundet auf 2,5er-Schritt");
  eq(roundToStep(25.5, 2.5), 25, "roundToStep rundet ab");
  eqs(roundToStep(17, 0), 17, "roundToStep step 0 → unverändert");

  eq(topWorkingWeight([
    { weight: 15, isWarmup: true }, { weight: 42.5, isWarmup: false }, { weight: 40, isWarmup: false },
  ]), 42.5, "topWorkingWeight ignoriert Aufwärmsätze, nimmt Maximum");

  const w = warmupTargets(42.5);
  eq(w.length, 3, "Standard-Rampe hat 3 Aufwärmsätze");
  eqs(w.every((t) => t.isWarmup), true, "alle erzeugten Sätze sind Aufwärmsätze");
  eq(w[0].weight, roundToStep(42.5 * 0.4), "Satz 1 = 40 % gerundet");
  eq(w[1].weight, roundToStep(42.5 * 0.6), "Satz 2 = 60 % gerundet");
  eq(w[2].weight, roundToStep(42.5 * 0.8), "Satz 3 = 80 % gerundet");
  eqs(w[0].reps >= w[1].reps && w[1].reps >= w[2].reps, true, "Wiederholungen steigen ab");
  eq(warmupTargets(0).length, 0, "Körpergewicht (0 kg) → keine Aufwärmsätze");
  eq(warmupTargets(100, { scheme: [0.5], reps: [6] })[0].weight, 50, "eigenes Schema wird genutzt");

  // Spätere Übung derselben Einheit: nur 1 Einpendel-Satz (60 %).
  const late = warmupTargets(42.5, { later: true });
  eq(late.length, 1, "spätere Übung: nur 1 Aufwärmsatz");
  eq(late[0].weight, roundToStep(42.5 * 0.6), "Einpendel-Satz = 60 % gerundet");
  eqs(late[0].isWarmup, true, "Einpendel-Satz ist Aufwärmsatz");
  eq(warmupTargets(0, { later: true }).length, 0, "Körpergewicht auch später → keine Sätze");
}

// Entwurf speichern/laden/löschen
{
  const r = routine("Push", [exercise("Bankdrücken", [setTarget(8, 20)], 2.5)]);
  const s = freshStore([r]);
  const ses = s.makeSession(r);
  s.saveDraft(ses);
  eq(s.loadDraft().id === ses.id ? 1 : 0, 1, "Draft-Roundtrip behält ID");
  s.clearDraft();
  eq(s.loadDraft() === null ? 1 : 0, 1, "clearDraft entfernt Entwurf");
}

// Backup Export/Import
{
  const r = routine("Mein Spezial-Plan", [exercise("Kniebeuge", [setTarget(5, 60)], 2.5)]);
  const a = freshStore([r]);
  const ses = a.makeSession(r); completeAllWorking(ses); a.saveSession(ses);
  const json = a.exportData();
  const b = new Store(memStorage());
  eq(b.importData(json) ? 1 : 0, 1, "Import eines gültigen Backups");
  eq(b.routines[0].name === "Mein Spezial-Plan" ? 1 : 0, 1, "Routinen importiert");
  eq(b.sessions.length, 1, "Sessions importiert");
  eq(b.importData("kein json {") ? 0 : 1, 1, "Import lehnt Müll ab");
  eq(b.importData('{"routines":42}') ? 0 : 1, 1, "Import lehnt falsche Struktur ab");
}

// Trend (lineare Regression)
{
  const pts = [0, 1, 2, 3, 4].map((t) => ({ t, y: 2 * t + 1 }));
  const reg = linearTrend(pts);
  eq(reg.slope, 2, "Trend-Steigung exakt");
  eq(reg.intercept, 1, "Trend-Achsenabschnitt exakt");
  eq(linearTrend([{ t: 0, y: 1 }]) === null ? 1 : 0, 1, "Trend braucht ≥2 Punkte");
  eq(linearTrend([{ t: 5, y: 1 }, { t: 5, y: 9 }]) === null ? 1 : 0, 1, "Degenerierte X-Werte → null");
}

// Wochenvolumen-Buckets
{
  const r = routine("Push", [exercise("Bank", [setTarget(10, 10)], 2.5)]);
  const s = freshStore([r]);
  const now = new Date("2026-06-10T12:00:00"); // Mittwoch
  const mk = (daysAgo) => {
    const ses = s.makeSession(r);
    ses.date = new Date(now.getTime() - daysAgo * 86400000).toISOString();
    return ses;
  };
  s.sessions = [mk(0), mk(1), mk(8)]; // 2× diese Woche, 1× Vorwoche
  const buckets = weeklyVolumes(s.sessions, 8, now);
  eq(buckets.length, 8, "8 Wochen-Buckets");
  eq(buckets.at(-1).sessions, 2, "aktuelle Woche: 2 Einheiten");
  eq(buckets.at(-2).sessions, 1, "Vorwoche: 1 Einheit");
  eq(buckets.at(-1).volume, 200, "Volumen der Woche summiert (2×100)");
  eq(buckets[0].sessions, 0, "alte Wochen leer");
}

// Zeitraum-Start (Dashboard-Filter)
{
  const now = new Date("2026-06-10T12:00:00");
  eqs(rangeStart(0, now), null, "rangeStart(0) = null (alle)");
  const s28 = rangeStart(28, now);
  eq(s28.getHours(), 0, "rangeStart auf Mitternacht normalisiert");
  eq(Math.round((new Date("2026-06-10T00:00:00") - s28) / 86400000), 27, "28-Tage-Fenster inkl. heute");
}

// Trainings-Heatmap
{
  const r = routine("Push", [exercise("Bank", [setTarget(10, 10)], 2.5)]);
  const s = freshStore([r]);
  const now = new Date("2026-06-10T12:00:00"); // Mittwoch
  const mk = (daysAgo) => {
    const ses = s.makeSession(r);
    ses.date = new Date(now.getTime() - daysAgo * 86400000).toISOString();
    completeAllWorking(ses);
    return ses;
  };
  s.sessions = [mk(0), mk(2), mk(100)]; // heute, vorgestern, weit außerhalb
  const hm = trainingHeatmap(s.sessions, 12, now);
  eq(hm.grid.length, 12, "12 Wochen");
  eq(hm.grid[0].length, 7, "7 Wochentage");
  eq(hm.days, 2, "zwei Trainingstage im Fenster (100 Tage draußen)");
  eq(hm.grid.at(-1)[2], 100, "heute (Mi) in der aktuellen Woche, Volumen 100");
  eq(hm.grid.at(-1)[0], 100, "vorgestern (Mo) in der aktuellen Woche");
  eq(hm.maxVol, 100, "Maximalvolumen je Tag");
}

// Persönliche Bestwerte
{
  const r = routine("Push", [
    exercise("Bank", [setTarget(8, 20)], 2.5),
    exercise("Liegestütze", [setTarget(25, 0)], 0),
  ]);
  const s = freshStore([r]);
  const bankId = s.routines[0].exercises[0].id;
  const logBank = (secs, reps, weight) => {
    const ses = s.makeSession(r);
    ses.date = new Date(secs).toISOString();
    ses.exercises[0].sets = [{ id: "x", reps, weight, isWarmup: false, completed: true }];
    s.saveSession(ses);
  };
  logBank(1000, 5, 100);          // e1RM = 116,67
  logBank(2000, 5, 110);          // e1RM = 128,33  ← Bestwert, jüngste Einheit
  const recs = personalRecords(s);
  eq(recs.length, 1, "nur Übungen mit kg-Bestwert (Liegestütze 0 → keiner)");
  eqs(recs[0].exerciseId, bankId, "Bank-Rekord erfasst");
  eq(recs[0].top, 110, "Top-Gewicht des Bestwerts");
  eqs(recs[0].fresh ? 1 : 0, 1, "fresh = Bestwert in jüngster Einheit");
  // Bestwert liegt zurück → nicht mehr fresh
  logBank(3000, 5, 90);
  eqs(personalRecords(s)[0].fresh ? 1 : 0, 0, "nicht fresh, wenn Bestwert älter ist");
}

// Statistik je Workout-Art
{
  const push = routine("Push", [exercise("Bank", [setTarget(10, 50)], 2.5)]);
  const pull = routine("Pull", [exercise("Rudern", [setTarget(10, 40)], 2.5)]);
  const s = freshStore([push, pull]);
  const day = (n) => new Date(2026, 5, n, 12).toISOString();
  const log = (rt, dateIso, reps, weight) => {
    const ses = s.makeSession(rt);
    ses.date = dateIso;
    ses.exercises[0].sets = [{ id: uid(), reps, weight, isWarmup: false, completed: true }];
    s.saveSession(ses);
  };
  // Push: 3 Einheiten über 3 Wochen mit steigendem Volumen; Pull: 1 Einheit.
  log(push, day(1), 10, 50);   // Volumen 500
  log(push, day(8), 10, 60);   // 600
  log(push, day(15), 10, 70);  // 700
  log(pull, day(2), 10, 40);   // 400

  const stats = workoutStats(s.sessions);
  eq(stats.length, 2, "eine Zeile je Workout-Art");
  eqs(stats[0].name, "Push", "meist-trainiertes Workout zuerst");
  eq(stats[0].count, 3, "Push hat 3 Einheiten");
  eq(stats[0].avg, 600, "Ø Volumen Push");
  eq(stats[0].last, 700, "letztes Volumen Push");
  eq(stats[0].best, 700, "bestes Volumen Push");
  eqs(stats[0].perWeek > 99 && stats[0].perWeek < 101, true, "Trend ≈ +100 kg Volumen/Woche");
  eq(stats[1].count, 1, "Pull hat 1 Einheit");
  eqs(stats[1].perWeek, null, "kein Trend bei einer einzelnen Einheit");

  // Kraft-Index: Summe der besten e1RM je Übung (hier eine Übung).
  const st = workoutStats(s.sessions, { metric: "strength" });
  const pushSt = st.find((w) => w.name === "Push");
  eq(pushSt.last, epley1RM(70, 10), "Kraft-Index = e1RM des besten Satzes");

  // Zeitraum-Filter schneidet ältere Einheiten ab.
  const only15 = workoutStats(s.sessions, { start: new Date(2026, 5, 10) });
  eq(only15.length, 1, "nur Push liegt im Zeitraum ab 10.6.");
  eq(only15[0].count, 1, "eine Push-Einheit im Zeitraum");

  // Gruppierung bleibt stabil, wenn eine Routine umbenannt/gelöscht wird:
  // der Name der jüngsten Einheit gewinnt, der Verlauf bleibt zusammen.
  s.sessions.find((x) => x.date === day(15)).routineName = "Push A";
  const renamed = workoutStats(s.sessions);
  eq(renamed.find((w) => w.name === "Push A").count, 3, "umbenanntes Workout behält seinen Verlauf");

  eqs(fmtVolume(12500), "12,5 t", "großes Volumen kompakt in Tonnen");
  eqs(fmtVolume(700), "700 kg", "kleines Volumen in kg");
  eqs(fmtMetric(3, WORKOUT_METRICS.sets), "3", "Sätze ohne Einheit");
}

// ---------- Quality-of-Life ----------
// Pausenzeit nach Übungsart
{
  eq(restSeconds("Kniebeuge"), 180, "Unterkörper-Grundübung: 3 min Pause");
  eq(restSeconds("Brustpresse"), 150, "Oberkörper-Grundübung: 2:30 Pause");
  eq(restSeconds("Seitheben"), 90, "Isolationsübung: 90 s Pause");
}
// Rotation: nächstes Workout
{
  const a = routine("Push", [exercise("A", [setTarget(8, 10)])]);
  const b = routine("Rücken", [exercise("B", [setTarget(8, 10)])]);
  const leer = routine("Leer", []);
  const s = freshStore([a, b, leer]);
  eqs(nextRoutine(s.routines, s.sessions).name, "Push", "ohne Verlauf: erstes Workout");
  logSession(s, a, 1000, [[8, 10, true]]);
  eqs(nextRoutine(s.routines, s.sessions).name, "Rücken", "nach Push folgt Rücken");
  const ses = s.makeSession(b); ses.date = new Date(2000).toISOString(); s.saveSession(ses);
  eqs(nextRoutine(s.routines, s.sessions).name, "Push", "Rotation zyklisch, leere Workouts übersprungen");
}
// Wochenziel & Serie
{
  const now = new Date(2026, 9, 14, 12); // Mi
  const at = (y, m, d) => ({ id: uid(), date: new Date(y, m, d, 10).toISOString(), exercises: [] });
  const sessions = [
    at(2026, 9, 12), at(2026, 9, 13),                     // diese Woche: 2
    at(2026, 9, 5), at(2026, 9, 7), at(2026, 9, 9),      // letzte Woche: 3
    at(2026, 8, 29), at(2026, 8, 30), at(2026, 9, 2),    // vorletzte: 3
    at(2026, 8, 22),                                     // davor: 1 → Serie endet
  ];
  const g = weekGoalStatus(sessions, 3, now);
  eq(g.thisWeek, 2, "2 Einheiten diese Woche");
  eq(g.streak, 2, "offene Woche bricht die Serie nicht: 2 Wochen");
  sessions.push(at(2026, 9, 14));
  eq(weekGoalStatus(sessions, 3, now).streak, 3, "Ziel diese Woche erreicht → zählt mit");
}
// Übersprungene Übung zählt nicht in den Verlauf
{
  const r = routine("Push", [exercise("Bankdrücken", [setTarget(8, 20)], 2.5)]);
  const s = freshStore([r]);
  logSession(s, r, 1000, [[8, 20, true]]);
  const ses = s.makeSession(r); ses.date = new Date(2000).toISOString();
  ses.exercises[0].sets = []; ses.exercises[0].skipped = true;
  s.saveSession(ses);
  eq(s.history(ex0(s).id).length, 1, "übersprungene Übung erzeugt keinen Verlaufseintrag");
}
// Ausgelassene Sätze: Vorbefüllung fällt nicht unter die Vorgabe
{
  const r = routine("Push", [exercise("Bankdrücken", [setTarget(8, 20), setTarget(8, 20), setTarget(6, 20)], 2.5)]);
  const s = freshStore([r]);
  logSession(s, r, 1000, [[8, 25, true]]);   // nur 1 von 3 Sätzen gemacht
  const next = s.makeSession(r);
  eq(next.exercises[0].sets.length, 3, "fehlende Sätze aus der Vorgabe ergänzt");
  eq(next.exercises[0].sets[2].weight, 25, "mit dem letzten Arbeitsgewicht");
  eq(next.exercises[0].sets[2].reps, 9, "ergänzter Satz: Untergrenze (8) +1");
}
// ---------- Echte Daten statt alter Vorgaben ----------
const DAY = 86400000;
// Spanne aus dem Verlauf festschreiben (Vorgabe 15 Wdh, gemacht 8–10)
{
  const r = routine("Pull", [exercise("Facepulls", [setTarget(15, 15), setTarget(15, 15), setTarget(15, 15)], 2.5)]);
  const s = freshStore([r]);
  logSession(s, r, 1 * DAY, [[8, 15, true], [8, 15, true], [10, 15, true]]);
  logSession(s, r, 3 * DAY, [[7, 15, true], [8, 15, true]]);
  eqs(JSON.stringify(repRangeFromHistory(s.history(ex0(s).id))), '{"min":8,"max":12}', "Median der echten Wdh → 8–12");
  eqs(s.plan(ex0(s)).kind, "down", "mit alter Spanne 15–19: fälschlich ‚runter‘");
  eqs(s.backfillRepRanges(), true, "Spanne wird festgeschrieben");
  eqs(s.plan(ex0(s)).kind, "reps", "mit echter Spanne: Gewicht halten, Wdh steigern");
  eqs(s.backfillRepRanges(), false, "einmalig – danach wandert die Spanne nicht mit");
  // Echte Wdh innerhalb der Vorgaben-Spanne → Vorgaben-Spanne bleibt (Erhöhung fällig)
  const r2 = routine("Push", [exercise("Brustpresse", [setTarget(8, 25), setTarget(8, 25)], 2.5)]);
  const s2 = freshStore([r2]);
  logSession(s2, r2, 1 * DAY, [[12, 25, true], [12, 25, true]]);
  s2.backfillRepRanges();
  eqs(JSON.stringify(ex0(s2).repRange), '{"min":8,"max":12}', "12 Wdh passen in 8–12 → Spanne bleibt");
  eqs(s2.plan(ex0(s2)).kind, "up", "fällige Erhöhung geht nicht verloren");
  const imp = new Store(memStorage());
  imp.importData(JSON.stringify({ routines: s.routines.map((x) => ({ ...x, exercises: x.exercises.map((e) => ({ ...e, repRange: undefined })) })), sessions: s.sessions }));
  eq(imp.routines[0].exercises[0].repRange.min, 8, "Import schreibt Spannen ebenfalls fest");
}
// Satzzahl nach eigener Praxis, nicht nach Vorgabe
{
  const r = routine("Push", [exercise("Bankdrücken", [setTarget(8, 15), setTarget(8, 15), setTarget(8, 15), setTarget(8, 15)], 2.5)]);
  const s = freshStore([r]);
  logSession(s, r, 1 * DAY, [[8, 15, true], [8, 15, true], [6, 15, true]]);
  logSession(s, r, 3 * DAY, [[8, 15, true], [8, 15, true], [7, 15, true]]);
  eq(s.makeSession(r).exercises[0].sets.length, 3, "immer 3 gemacht → 3 vorbefüllt (Vorgabe 4)");
  logSession(s, r, 5 * DAY, [[8, 15, true]]);
  eq(s.makeSession(r).exercises[0].sets.length, 3, "einmal nur 1 Satz → trotzdem wieder 3");
}
// Pause > 3 Wochen: kein Stagniert/Deload, frischer Vergleich
{
  const r = routine("Push", [exercise("Bankdrücken", [setTarget(8, 15)], 2.5)]);
  const s = freshStore([r]);
  logSession(s, r, 1 * DAY, [[8, 17.5, true]]);
  for (let i = 1; i <= 5; i++) logSession(s, r, (1 + 3 * i) * DAY, [[8, 15, true]]);
  eqs(s.progressionStatus(ex0(s)).kind, "deloadSuggested", "ohne Pause: Deload sinnvoll");
  logSession(s, r, 60 * DAY, [[8, 12.5, true]]);
  eqs(JSON.stringify(freshStart(s.history(ex0(s).id))), '{"index":6,"reason":"gap"}', "Pause erkannt");
  const st = s.progressionStatus(ex0(s));
  eqs(st.kind, "fresh", "nach Pause: Wiedereinstieg statt Deload");
  eqs(st.reason, "gap", "Grund: Pause");
  logSession(s, r, 63 * DAY, [[9, 12.5, true]]);
  eqs(s.progressionStatus(ex0(s)).kind, "progressing", "danach normal bewertet – nur der neue Abschnitt zählt");
}
// Zweimal zu schwer zählt nicht über eine Pause hinweg
{
  const r = routine("Push", [exercise("Schulterpresse", [setTarget(8, 15)], 2.5)]);
  const s = freshStore([r]);
  logSession(s, r, 1 * DAY, [[6, 15, true], [6, 15, true]]);
  logSession(s, r, 40 * DAY, [[6, 15, true], [5, 15, true]]);
  eqs(s.plan(ex0(s)).kind, "reps", "ein schwacher Tag nach Pause → noch kein Rückschritt");
  logSession(s, r, 43 * DAY, [[6, 15, true], [6, 15, true]]);
  eqs(s.plan(ex0(s)).kind, "down", "zweimal im neuen Abschnitt → runter");
}
// Gerätewechsel (32 kg → 5 kg): neuer Ausgangswert statt Stagniert
{
  const r = routine("Push", [exercise("Fly", [setTarget(8, 25)], 2.5)]);
  const s = freshStore([r]);
  logSession(s, r, 1 * DAY, [[8, 30, true]]);
  logSession(s, r, 3 * DAY, [[8, 32, true]]);
  logSession(s, r, 5 * DAY, [[8, 5, true]]);
  const st = s.progressionStatus(ex0(s));
  eqs(st.kind, "fresh", "Gewicht mehr als halbiert → neuer Abschnitt");
  eqs(st.reason, "equipment", "Grund: Gerätewechsel");
  logSession(s, r, 7 * DAY, [[8, 7.5, true]]);
  eqs(s.progressionStatus(ex0(s)).kind, "progressing", "Vergleich nur noch mit dem neuen Gerät");
  eqs(freshStart([{ date: 0, logged: { sets: [{ reps: 8, weight: 5, isWarmup: false }] } },
    { date: DAY, logged: { sets: [{ reps: 8, weight: 10, isWarmup: false }] } }]).reason, null, "genau verdoppelt (5 → 10 kg) gilt noch als Steigerung");
}

// Deload per Tipp
{
  const r = routine("Push", [exercise("Bankdrücken", [setTarget(5, 100)], 2.5)]);
  const s = freshStore([r]);
  logSession(s, r, 1000, [[5, 100, true]]);
  for (let i = 1; i <= 5; i++) logSession(s, r, 1000 + i * 1000, [[5, 95, true]]);
  eqs(s.progressionStatus(ex0(s)).kind, "deloadSuggested", "Ausgangslage: Deload sinnvoll");
  s.scheduleDeload(ex0(s).id);
  eqs(s.progressionStatus(ex0(s)).kind, "deloadPlanned", "Deload vorgemerkt");
  const dl = s.makeSession(r);
  eq(dl.exercises[0].sets[0].weight, 85, "Deload: 95 kg × 0,9 = 85,5 → auf 2,5 gerundet 85");
  eqs(dl.exercises[0].deload, true, "geloggte Übung als Deload markiert");
  dl.date = new Date(9000).toISOString(); completeAllWorking(dl); s.saveSession(dl);
  eqs(ex0(s).deloadNext, undefined, "Vormerkung nach dem Speichern erledigt");
  eqs(s.progressionStatus(ex0(s)).kind, "deloaded", "nach dem Deload: frischer Start");
  const after = s.makeSession(r);
  eq(after.exercises[0].sets[0].weight, 95, "danach geht es mit dem Gewicht von vor dem Deload weiter");
  eqs(s.plan(ex0(s)).kind, "reps", "nach dem Deload: normal weiter mit Wdh-Steigerung");
  s.scheduleDeload(ex0(s).id); s.scheduleDeload(ex0(s).id, false);
  eqs(ex0(s).deloadNext, undefined, "Deload-Vormerkung zurücknehmbar");
}
// Zusammenfassung + offene Sätze
{
  const r = routine("Push", [exercise("Bankdrücken", [setTarget(8, 20), setTarget(8, 20)], 2.5)]);
  const s = freshStore([r]);
  logSession(s, r, 1000, [[8, 20, true], [8, 20, true]]);
  const ses = s.makeSession(r);
  ses.date = new Date(100000).toISOString();
  ses.endDate = new Date(100000 + 45 * 60000).toISOString();
  ses.exercises[0].sets = [
    { id: "a", reps: 8, weight: 25, isWarmup: false, completed: true },
    { id: "b", reps: 8, weight: 25, isWarmup: false, completed: false },
  ];
  const sum = sessionSummary(s, ses);
  eq(sum.duration, 45 * 60, "Dauer aus Start/Ende");
  eq(sum.volume, 200, "Volumen zählt nur abgehakte Sätze");
  eq(sum.setsOpen, 1, "ein offener Satz");
  eq(sum.prs.length, 1, "neuer Bestwert erkannt");
  eq(sum.prev.volume, 320, "Vergleich zur letzten Einheit desselben Workouts");
  const copy = structuredClone(ses);
  resolveOpenSets(copy, "drop");
  eq(copy.exercises[0].sets.length, 1, "offene Sätze verwerfen");
  resolveOpenSets(ses, "complete");
  eqs(ses.exercises[0].sets[1].completed, true, "offene Sätze abhaken");
}

// Varianten + automatischer Wechsel
{
  const r = routine("Push", [exercise("Brustpresse", [setTarget(8, 20, true), setTarget(8, 40), setTarget(8, 40)], 2.5)]);
  const s = freshStore([r]);
  const a = ex0(s), b = makeVariant(a, "Schrägbankdrücken");
  addVariant(a, b);
  eq(a.rotateEvery, 4, "Grundübung wechselt mit der ersten Variante automatisch");
  eq(b.targets.length, 2, "Variante übernimmt Arbeitssätze ohne Aufwärmsatz");
  eq(b.targets[0].weight, 0, "fremdes Gewicht wird nicht übernommen");
  const iso = exercise("Seitheben", [setTarget(10, 10)]);
  addVariant(iso, makeVariant(iso, "Seitheben am Kabel"));
  eq(iso.rotateEvery, 0, "Isolationsübung wechselt nicht von selbst");

  a.rotateEvery = 2;
  const DAY = 86400e3;
  const seq = [];
  for (let i = 1; i <= 5; i++) {
    seq.push(s.makeSession(s.routines[0]).exercises[0].name);
    logSession(s, s.routines[0], i * DAY, [[8, 40, true], [8, 40, true]]);
  }
  eqs(seq.join(), "Brustpresse,Brustpresse,Schrägbankdrücken,Schrägbankdrücken,Brustpresse", "Wechsel alle 2 Einheiten");
  eq(s.history(a.id).length, 3, "eigener Verlauf je Variante");
  eq(s.history(b.id).length, 2, "Variante per ID auffindbar, eigener Verlauf");
  eq(rotationState(a, s.sessions).position, 2, "zweite Einheit der laufenden Runde");
  s.deleteSession(s.sessions[0].id);
  eq(rotationState(a, s.sessions).position, 1, "gelöschte Einheit zählt nicht mehr mit");
  // Übersprungen zählt nicht, von Hand getauscht startet eine neue Runde.
  const skip = s.makeSession(s.routines[0]);
  skip.date = new Date(6 * DAY).toISOString(); skip.exercises[0].sets = []; s.saveSession(skip);
  eqs(s.active(a).name, "Brustpresse", "Überspringen wechselt nicht");
  logSession(s, s.routines[0], 6.5 * DAY, [[8, 40, true], [8, 40, true]]);
  const man = s.makeSession(s.routines[0]);
  man.date = new Date(7 * DAY).toISOString(); man.exercises[0] = s.makeLoggedExercise(b); s.saveSession(man);
  eqs(s.active(a).name, "Schrägbankdrücken", "Handtausch zählt für den Wechsel");
  a.rotateEvery = 0;
  eqs(s.active(a).name, "Brustpresse", "Wechsel aus → Hauptübung");

  // Dauerhaft tauschen, Backup, Entfernen
  promoteVariant(s.routines[0], 0, b.id);
  eqs(ex0(s).name, "Schrägbankdrücken", "Variante ist jetzt Hauptübung");
  eqs(ex0(s).alts.map((x) => x.name).join(), "Brustpresse", "alte Hauptübung bleibt als Variante");
  const s2 = freshStore([]);
  eqs(s2.importData(s.exportData()), true, "Backup mit Varianten importierbar");
  eqs(s2.exercise(a.id)?.name, "Brustpresse", "Varianten überstehen das Backup");
  removeVariant(s.routines[0], 0, b.id);
  eqs(ex0(s).name, "Brustpresse", "nach Entfernen der Hauptübung rückt die Variante nach");
  eqs(ex0(s).alts, undefined, "keine Varianten mehr übrig");
  removeVariant(s.routines[0], 0, a.id);
  eq(s.routines[0].exercises.length, 0, "letzte Variante entfernt die ganze Übung");
  eqs(variantSuggestions(a).includes("Brustpresse"), false, "Vorschläge ohne die Übung selbst");
  eq(variantSuggestions(iso).length, 0, "keine Vorschläge für Isolationsübungen");
}

// ---------- Seilzug: 1 oder 2 Rollen ----------
{
  const DAY = 86400000;
  const r = routine("Push", [exercise("Trizeps", [setTarget(8, 10), setTarget(8, 10)], 2.5)]);
  const s = freshStore([r]);
  logSession(s, r, 1 * DAY, [[8, 10, true], [8, 10, true]]);
  const l0 = s.makeSession(r).exercises[0];
  eqs(l0.pulleys, undefined, "ohne Angabe keine Rollenzahl");

  // Erste Angabe beschriftet nur
  const undoFirst = s.setPulleys(l0, 1);
  eq(l0.sets[0].weight, 10, "erste Angabe ändert keine Gewichte");
  eq(s.sessions[0].exercises[0].pulleys, 1, "bisheriger Verlauf bekommt die Angabe");
  undoFirst();
  eqs(ex0(s).pulleys, undefined, "rückgängig: Übung ohne Angabe");
  eqs(s.sessions[0].exercises[0].pulleys, undefined, "rückgängig: Verlauf ohne Angabe");
  s.setPulleys(l0, 1);

  // Wechsel auf 2 Rollen: gleiche echte Last = doppeltes Gewicht am Gerät
  const ses = s.makeSession(r), l = ses.exercises[0];
  ses.date = new Date(2 * DAY).toISOString();
  l.sets[0].completed = true;
  const undo = s.setPulleys(l, 2);
  eq(l.sets[0].weight, 10, "abgehakter Satz bleibt wie eingetragen");
  eq(l.sets[1].weight, 20, "offener Satz verdoppelt");
  eq(ex0(s).targets[0].weight, 20, "Vorgabe umgerechnet");
  undo();
  eq(l.sets[1].weight, 10, "Wechsel rückgängig");
  eq(ex0(s).pulleys, 1, "Rollenzahl rückgängig");
  eq(ex0(s).targets[0].weight, 10, "Vorgabe rückgängig");
  s.setPulleys(l, 2);
  l.sets = [[9, 20], [9, 20]].map(([reps, weight]) => ({ id: "x", reps, weight, isWarmup: false, completed: true }));
  eq(sessionSummary(s, ses).volume, 180, "Zusammenfassung zählt die halbe Last");
  eq(sessionSummary(s, ses).prs[0].prev, 20 * (1 + 8 / 30), "Bestwert-Vergleich in gleicher Einheit");
  s.saveSession(ses);
  eq(sessionVolume(ses), 180, "Volumen zählt bei 2 Rollen die Hälfte");
  eq(sessionStrengthIndex(ses), 13, "Kraft-Index rechnet mit der echten Last");
  eq(s.history(ex0(s).id)[0].logged.sets[0].weight, 20, "alter Verlauf umgerechnet");
  eq(s.history(ex0(s).id)[0].raw.sets[0].weight, 10, "Original bleibt erhalten");
  eqs(s.progressionStatus(ex0(s)).kind, "progressing", "Rollenwechsel ist kein Gerätewechsel, +1 Wdh zählt");

  // Zurück auf 1 Rolle: krumme Werte auf den Gewichtsschritt runden
  logSession(s, r, 3 * DAY, [[9, 17.5, true], [9, 17.5, true]]);
  s.setPulleys(s.makeSession(r).exercises[0], 1);
  const next = s.makeSession(r).exercises[0];
  eq(next.pulleys, 1, "Rollenzahl wird gemerkt");
  eq(next.sets[0].weight % 2.5, 0, "Vorbefüllung auf einstellbares Gewicht gerundet");
  const s2 = freshStore([]);
  s2.importData(s.exportData());
  eq(s2.sessions.find((x) => x.id === ses.id).exercises[0].pulleys, 2, "Rollenzahl übersteht das Backup");
}

// ---------- Dropsätze ----------
{
  const DAY = 86400000;
  const r = routine("Push", [exercise("Trizeps", [setTarget(8, 20), setTarget(8, 20)], 2.5)]);
  const s = freshStore([r]);
  const log = (day, sets) => {
    const ses = s.makeSession(r);
    ses.date = new Date(day * DAY).toISOString();
    ses.exercises[0].sets = sets.map(([reps, weight, isDrop]) => ({ id: "x", reps, weight, isWarmup: false, completed: true, ...(isDrop && { isDrop }) }));
    s.saveSession(ses);
    return ses;
  };
  const a = log(1, [[12, 20], [12, 20], [5, 10, true]]);
  eq(sessionVolume(a), 530, "Dropsatz zählt zum Volumen");
  eq(sessionSummary(s, a).setsDone, 3, "Dropsatz zählt als gemachter Satz");
  eqs(s.plan(ex0(s)).kind, "up", "wenige Wdh im Dropsatz blockieren die Steigerung nicht");
  const next = s.makeSession(r).exercises[0].sets;
  eq(next.length, 3, "Dropsatz wird vorbefüllt, kein Extrasatz");
  eq(next[0].weight, 22.5, "Arbeitssatz steigt");
  eqs(next[2].isDrop, true, "Kennzeichnung bleibt");
  eq(next[2].weight, 12.5, "Dropsatz zieht im Verhältnis mit");
  eq(next[2].reps, 5, "Wdh des Dropsatzes bleiben");
  log(2, [[9, 20], [9, 20], [30, 15, true]]);
  eq(best1RM(s.history(ex0(s).id)[1].logged), 26, "Dropsatz setzt keinen Bestwert");

  // Offene Sätze verwerfen: Dropsatz ohne Arbeitssatz davor wird normal
  const ses = s.makeSession(r);
  ses.exercises[0].sets.forEach((x) => { x.completed = !!x.isDrop; });
  resolveOpenSets(ses, "drop");
  eq(ses.exercises[0].sets.length, 1, "nur der gemachte Satz bleibt");
  eqs(ses.exercises[0].sets[0].isDrop, undefined, "verwaister Dropsatz wird Arbeitssatz");
}

// ---------- Tagesform bestimmt die Vorgaben ----------
{
  const DAY = 86400000;
  eq(lightWeight(10, 2.5), 7.5, "10 kg → 7,5 kg");
  eq(lightWeight(45, 2.5), 40, "schwere Übung rund 10 % leichter");
  eq(lightWeight(15, 1.25), 13.75, "kleiner Schritt");
  eq(lightWeight(5, 2.5), 5, "Halbierung vermeiden: Gewicht bleibt");
  const mk = () => {
    const r = routine("Push", [exercise("Schulterpresse", [setTarget(6, 10), setTarget(6, 10)], 2.5)]);
    r.exercises[0].repRange = { min: 6, max: 10 };
    const s = freshStore([r]);
    logSession(s, r, 1 * DAY, [[8, 10, true], [7, 10, true]]);
    return s;
  };
  let s = mk(), r = s.routines[0];
  const at = (form) => s.makeSession(r, form).exercises[0];
  eq(at("top").sets[0].reps, 9, "top: +1 Wdh");
  eq(at("ok").sets[0].reps, 8, "ok: wie letztes Mal");
  eq(at("ok").sets[0].weight, 10, "ok: gleiches Gewicht");
  eq(at("low").sets[0].weight, 7.5, "low: einen Schritt leichter");
  eq(at("low").sets[0].reps, 8, "low: Wdh wie letztes Mal");
  eqs(at("low").light, true, "low: als leicht gekennzeichnet");

  const run = (day, form, sets) => {
    const ses = s.makeSession(r, form);
    ses.date = new Date(day * DAY).toISOString();
    ses.exercises[0].sets = sets.map(([reps, weight]) => ({ id: "x", reps, weight, isWarmup: false, completed: true }));
    s.saveSession(ses);
    return ses.exercises[0];
  };
  eqs(run(2, "low", [[8, 7.5], [8, 7.5]]).light, true, "leichter Tag bleibt leicht");
  eq(at("top").sets[0].weight, 10, "danach wieder volles Gewicht");
  eqs(s.progressionStatus(ex0(s)).kind, "progressing", "leichter Tag ist kein Rückschritt");
  eqs(run(3, "low", [[15, 7.5], [15, 7.5]]).light, true, "viele Wdh mit weniger Gewicht setzen das Gewicht nicht zurück");
  eqs(run(4, "low", [[10, 10], [10, 10]]).light, undefined, "volle Leistung trotz schlechter Form zählt");
  eqs(s.plan(ex0(s)).kind, "up", "und löst die Steigerung aus");

  // Vorgemerkte Gewichte gehen vor
  s = mk(); r = s.routines[0];
  s.setTargetWeight(12.5, r.id, ex0(s).id);
  eq(at("low").sets[0].weight, 12.5, "von Hand festgelegtes Gewicht bleibt");

  // Mitten im Training ändern
  s = mk(); r = s.routines[0];
  const ses = s.makeSession(r, "top");
  const undo = s.applyForm(ses, "low");
  eq(ses.exercises[0].sets[0].weight, 7.5, "offene Übung angepasst");
  undo();
  eq(ses.exercises[0].sets[0].weight, 10, "rückgängig");
  eqs(ses.exercises[0].light, undefined, "Kennzeichnung rückgängig");
  ses.exercises[0].sets[0].completed = true;
  s.applyForm(ses, "low");
  eq(ses.exercises[0].sets[1].weight, 10, "angefangene Übung bleibt");

  // Körpergewicht: weniger Wdh
  const b = routine("Pull", [exercise("Klimmzüge", [setTarget(6, 0)], 2.5)]);
  s = freshStore([b]);
  logSession(s, b, 1 * DAY, [[6, 0, true]]);
  eq(s.makeSession(b, "low").exercises[0].sets[0].reps, 4, "Körpergewicht: 2 Wdh weniger");
}

// ---------- Urteil: gut / mittel / schlecht ----------
{
  eqs(setMark({ reps: 9, weight: 25 }, { reps: 9, weight: 25 }), "met", "Plan geschafft");
  eqs(setMark({ reps: 9, weight: 25 }, { reps: 8, weight: 25 }), "near", "1 Wdh zu wenig = knapp");
  eqs(setMark({ reps: 9, weight: 25 }, { reps: 9, weight: 22.5 }), "miss", "weniger Gewicht zählt nicht");
  eqs(setMark({ reps: 9, weight: 25 }, { reps: 7, weight: 27.5 }), "met", "mehr Gewicht gleicht weniger Wdh aus");
  eqs(setMark({ reps: 8, weight: null }, { reps: 8, weight: 12 }), "met", "erstes Mal: nur Wdh zählen");

  const r = routine("Push", [exercise("Fly", Array.from({ length: 4 }, () => setTarget(8, 20)), 2.5)]);
  r.exercises[0].repRange = { min: 8, max: 12 };
  const s = freshStore([r]);
  logSession(s, r, 1 * DAY, [[8, 20, true], [8, 20, true], [8, 20, true], [8, 20, true]]);
  const run = (reps, form = "top") => {
    const ses = s.makeSession(r, form);
    ses.date = new Date(2 * DAY).toISOString();
    ses.exercises[0].sets.forEach((x, i) => { x.completed = reps[i] > 0; x.reps = reps[i]; });
    resolveOpenSets(ses, "drop");
    return ses;
  };
  const rate = (...a) => s.rateSession(run(...a));
  eq(rate([9, 9, 9, 9]).score, 100, "alles geschafft");
  eqs(rate([9, 9, 9, 8]).level, "good", "ein Satz knapp = gut");
  eqs(rate([8, 8, 8, 8]).level, "ok", "letzte Leistung gehalten = mittel");
  eqs(rate([9, 6, 5, 0]).level, "bad", "ein von vier Sätzen = schlecht");
  eq(rate([9, 9, 9, 0]).score, 75, "verworfener Satz zählt als nicht geschafft");
  eq(rate([8, 8, 8, 8], "ok").score, 100, "„Geht so“: Plan ist die letzte Leistung");
  const skip = run([9, 9, 9, 9]); skip.exercises[0].skipped = true; skip.exercises[0].sets = [];
  eq(s.rateSession(skip).score, 0, "übersprungen zählt als nicht geschafft");

  // Alte Einheiten ohne gespeicherten Plan: aus dem Verlauf davor nachgerechnet
  const old = run([9, 9, 8, 6]); const want = s.rateSession(old).score;
  delete old.exercises[0].planned; s.saveSession(old);
  eq(s.rateSessions().get(old.id).score, want, "nachgerechnet wie gespeichert");
  const first = structuredClone(s.sessions.at(-1)); delete first.exercises[0].planned;
  eqs(s.rateSession(first), null, "erste Einheit ohne gespeicherten Plan: kein Urteil");

  // Tagesform und Rollenwechsel ziehen den Plan mit, Rückgängig auch
  const live = s.makeSession(r, "top"), w0 = live.exercises[0].planned[0].weight;
  const undoForm = s.applyForm(live, "low");
  eq(live.exercises[0].planned[0].weight, 17.5, "leichter Tag: leichterer Plan");
  undoForm(); eq(live.exercises[0].planned[0].weight, w0, "Plan zurück");
  s.setPulleys(live.exercises[0], 1);
  const undoP = s.setPulleys(live.exercises[0], 2);
  eq(live.exercises[0].planned[0].weight, 2 * w0, "2 Rollen: Plan umgerechnet");
  undoP(); eq(live.exercises[0].planned[0].weight, w0, "Rollen zurück");
}

// ---- Supersets ----
{
  const mk = (n, sets = 2) => exercise(n, Array.from({ length: sets }, () => setTarget(8, 10)));
  const r = routine("Rücken", [mk("Facepulls", 3), mk("Rudern"), mk("Bizeps")]);
  const s = freshStore([r]);
  linkSuperset(r.exercises, r.exercises[2], r.exercises[0]);
  eqs(r.exercises.map((e) => e.name).join(), "Facepulls,Bizeps,Rudern", "Partner rückt direkt dahinter");

  const ses = s.makeSession(r), [f, b, row] = ses.exercises;
  f.sets.unshift({ id: "w", reps: 8, weight: 5, isWarmup: true, completed: false });
  f.sets.splice(2, 0, { id: "d", reps: 8, weight: 5, isDrop: true, completed: false });
  const order = () => sessionBlocks(ses.exercises).map((x) => x.rows.map((q) => q.ex.name[0] + q.round).join(" ")).join(" | ");
  eqs(order(), "F0 F1 F1 B1 F2 B2 F3 | R1 R2", "Aufwärmen, dann Runden im Wechsel samt Dropsatz");

  const done = (x) => { x.completed = true; return supersetRoundOpen(ses.exercises, x); };
  eqs(done(f.sets[0]), false, "nach dem Aufwärmsatz normale Pause");
  f.sets[2].completed = true;
  eqs(done(f.sets[1]), true, "Partner noch offen: keine Pause");
  eqs(done(b.sets[0]), false, "Runde fertig: Pause");
  eqs(done(row.sets[0]), false, "ohne Superset immer Pause");
  f.sets[3].completed = true; b.sets[1].completed = true;
  eqs(done(f.sets[4]), false, "überzählige Runde allein: Pause");

  b.skipped = true;
  eq(supersetOf(ses.exercises, f).length, 1, "Partner übersprungen: läuft allein weiter");

  // Der Superset hängt am Platz im Workout, nicht an der Variante
  const v = makeVariant(r.exercises[1], "Hammercurls");
  addVariant(r.exercises[1], v);
  promoteVariant(r, 1, v.id);
  eq(supersetOf(r.exercises, r.exercises[0]).length, 2, "Superset übersteht neue Hauptübung");
  removeVariant(r, 1, v.id);
  eq(supersetOf(r.exercises, r.exercises[0]).length, 2, "Superset übersteht Entfernen der Hauptübung");
  removeVariant(r, 1, r.exercises[1].id);
  eq(supersetOf(r.exercises, r.exercises[0]).length, 1, "Partner gelöscht: kein Superset mehr");
}

// ---- Rollen: falscher Bestwert bei Wechsel auf 2 Rollen ----
{
  const setup = () => {
    const r = routine("R", [exercise("Facepulls", [setTarget(10, 20)], 2.5)]);
    const s = freshStore([r]);
    logSession(s, r, 1 * DAY, [[10, 20, true]]);
    logSession(s, r, 2 * DAY, [[10, 20, true]]);
    return { s, ses: s.makeSession(r) };
  };
  const prs = (s, ses, w) => {
    Object.assign(ses.exercises[0].sets[0], { weight: w, reps: 10, completed: true });
    return sessionSummary(s, ses).prs.length;
  };
  const a = setup();
  const undo = a.s.setPulleys(a.ses.exercises[0], 2, 1);
  eq(a.ses.exercises[0].sets[0].weight, 40, "bisher 1 Rolle: Vorgabe auf 2 Rollen umgerechnet");
  eq(prs(a.s, a.ses, 30), 0, "30 kg an 2 Rollen schlagen 20 kg an 1 Rolle nicht");
  eq(prs(a.s, a.ses, 45), 1, "45 kg an 2 Rollen sind ein echter Bestwert");
  undo();
  eqs(a.s.sessions[0].exercises[0].pulleys, undefined, "Rückgängig entfernt die Angabe im Verlauf");

  const b = setup();
  b.s.setPulleys(b.ses.exercises[0], 2);
  eq(prs(b.s, b.ses, 30), 1, "Verlauf fälschlich mit 2 Rollen markiert");
  const undoFix = b.s.correctPulleysBefore(b.ses.exercises[0].exerciseId, b.ses.date, 1);
  eq(prs(b.s, b.ses, 30), 0, "nach dem Berichtigen kein falscher Bestwert");
  undoFix();
  eq(prs(b.s, b.ses, 30), 1, "Berichtigung rückgängig");
}

console.log(`\n${pass} Tests bestanden, ${fail} fehlgeschlagen`);
process.exit(fail ? 1 : 0);
