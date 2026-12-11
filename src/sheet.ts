// Mobile bottom drawer: peek / half / full with drag-to-snap. On desktop the panel is a side column.
type SheetState = 'peek' | 'half' | 'full';
const mq = window.matchMedia('(max-width: 760px)');

export function createSheet(panel: HTMLElement, onChange: () => void) {
  const handle = panel.querySelector<HTMLButtonElement>('.sheet-handle')!;
  const heights = (): Record<SheetState, number> => ({ peek: 132, half: Math.round(window.innerHeight * 0.5), full: Math.round(window.innerHeight * 0.86) });
  let current: SheetState = 'peek';

  const apply = (s: SheetState) => {
    current = s; panel.dataset.sheet = s;
    panel.style.setProperty('--sheet-visible', `${heights()[s]}px`);
    document.documentElement.style.setProperty('--sheet-visible-global', `${heights()[s]}px`);
    panel.style.removeProperty('--sheet-drag');
    handle.setAttribute('aria-label', s === 'full' ? 'Collapse panel' : 'Expand panel');
    onChange();
  };
  apply('peek');

  const cycle = () => apply(current === 'peek' ? 'half' : current === 'half' ? 'full' : 'peek');
  // Pointer taps are handled in onUp (pointer capture retargets their click to the panel);
  // this listener only covers keyboard activation (Enter / Space → click with detail 0).
  handle.addEventListener('click', (e) => { if (mq.matches && e.detail === 0) cycle(); });

  let startY = 0, startH = 0, dragging = false, moved = false, onHandle = false;
  const onDown = (e: PointerEvent) => {
    if (!mq.matches) return;
    const t = e.target as HTMLElement;
    if (!t.closest('.sheet-handle, .panel-head') || t.closest('button:not(.sheet-handle)')) return;
    dragging = true; moved = false; onHandle = !!t.closest('.sheet-handle'); startY = e.clientY; startH = heights()[current];
    panel.setPointerCapture(e.pointerId); panel.classList.add('dragging');
  };
  const onMove = (e: PointerEvent) => {
    if (!dragging) return;
    const dy = startY - e.clientY; if (Math.abs(dy) > 4) moved = true;
    const h = Math.max(96, Math.min(heights().full, startH + dy));
    panel.style.setProperty('--sheet-visible', `${h}px`);
  };
  const onUp = (e: PointerEvent) => {
    if (!dragging) return; dragging = false; panel.classList.remove('dragging');
    if (!moved) { if (onHandle) cycle(); else apply(current); return; }
    const h = startH + (startY - e.clientY); const hs = heights();
    const snap = (Object.keys(hs) as SheetState[]).reduce((a, b) => (Math.abs(hs[b] - h) < Math.abs(hs[a] - h) ? b : a));
    apply(snap);
    e.preventDefault();
  };
  panel.addEventListener('pointerdown', onDown);
  panel.addEventListener('pointermove', onMove);
  panel.addEventListener('pointerup', onUp);
  panel.addEventListener('pointercancel', onUp);
  window.addEventListener('resize', () => apply(current));

  return {
    set: (s: SheetState) => { if (mq.matches) apply(s); },
    visibleHeight: () => (mq.matches ? heights()[current] : 0),
    setPeekLabel: (t: string) => panel.setAttribute('aria-label', t || 'Results and details'),
  };
}
