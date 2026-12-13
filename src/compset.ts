// Staff working set: the subject property and the comps picked for it. Held in sessionStorage so a
// reload keeps the work; never sent to the server. Panning, zooming, filters and the panel do not
// change it: only explicit Select / Remove / Clear actions do.
export interface Subject {
  query: string; label: string; lon: number; lat: number; zip: string | null; zoneZip: string | null; zoneName: string | null;
  provider: 'record' | 'census' | 'photon' | 'saved'; precision: string; recordId?: string | null; recordLabel?: string | null; confirmedAt: string;
  city?: string | null;
  /** Subject facts shown before comp selection; detailSource says where each value came from. */
  details?: Record<string, string | number | null>; detailSource?: Record<string, string>;
  /** Rehab tier for the subject (drives the offer band). */
  tier?: 'light' | 'medium' | 'heavy';
  /** Saved property id, once staff explicitly save the subject. */
  propertyId?: string | null;
  /** Disagreements between source records for this address (shown as Review needed). */
  conflicts?: string[];
}
export interface Pick { id: string; note: string; addedAt: number }

type Listener = () => void;

export function createCompSet(scope: string) {
  const KEY = `rgmaps.workset.${scope}`;
  let picks: Pick[] = [];
  let subject: Subject | null = null;
  /** Saved report this working set was started from ("Use as starting point"). */
  let parentReportId: string | null = null;
  const listeners = new Set<Listener>();
  try {
    const raw = sessionStorage.getItem(KEY);
    if (raw) { const j = JSON.parse(raw); picks = Array.isArray(j.picks) ? j.picks : []; subject = j.subject ?? null; parentReportId = j.parentReportId ?? null; }
  } catch { /* storage unavailable: start empty */ }
  const save = () => { try { sessionStorage.setItem(KEY, JSON.stringify({ picks, subject, parentReportId })); } catch { /* ignore */ } };
  const emit = () => { save(); for (const l of listeners) l(); };
  return {
    get picks() { return picks as readonly Pick[]; },
    get subject() { return subject; },
    get parentReportId() { return parentReportId; },
    setParentReport(id: string | null) { parentReportId = id; save(); },
    /** Update subject facts without notifying listeners (typing in the form must not re-render it). */
    patchSubject(p: Partial<Subject>, notify = false) { if (!subject) return; subject = { ...subject, ...p }; if (notify) emit(); else save(); },
    /** Replace the whole working set (used by "Use as starting point"). */
    load(s: Subject | null, list: { id: string; note: string }[], parent: string | null) { subject = s; picks = list.map((x) => ({ id: x.id, note: x.note ?? '', addedAt: Date.now() })); parentReportId = parent; emit(); },
    has: (id: string) => picks.some((p) => p.id === id),
    /** 1-based position used for numbered pins and report rows. */
    number: (id: string) => picks.findIndex((p) => p.id === id) + 1,
    toggle(id: string) { if (picks.some((p) => p.id === id)) picks = picks.filter((p) => p.id !== id); else picks = [...picks, { id, note: '', addedAt: Date.now() }]; emit(); },
    add(id: string) { if (!picks.some((p) => p.id === id)) { picks = [...picks, { id, note: '', addedAt: Date.now() }]; emit(); } },
    remove(id: string) { picks = picks.filter((p) => p.id !== id); emit(); },
    clear() { picks = []; emit(); },
    setNote(id: string, note: string) { const p = picks.find((x) => x.id === id); if (p) { p.note = note.slice(0, 2000); save(); } },
    setSubject(s: Subject | null) { subject = s; emit(); },
    /** Drop picks whose records no longer exist (e.g. after a data rebuild). */
    prune(valid: Set<string>) { const n = picks.length; picks = picks.filter((p) => valid.has(p.id)); if (picks.length !== n) emit(); },
    onChange(fn: Listener) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}
export type CompSet = ReturnType<typeof createCompSet>;
