// Admin-only Google Sheets backup panel: connection, last successful sync, pending/failed writes, Retry and Backup Now.
// RG Maps stays the source of truth; the sheet is a read-only copy for staff (server/backup.mjs).
import { esc } from './data';
import { apiGet, apiPost } from './api';

interface BackupStatus {
  configured: boolean; provider?: 'google' | 'outbox' | null; fixture?: boolean; finance?: boolean; needs?: string[]; durable: boolean;
  pending: number; failed: number; synced: number; lastSuccessAt: string | null; lastAttemptAt?: string | null; lastError: string | null;
  lastSnapshot?: { at: string; by: string; status: 'ok' | 'failed'; error?: string; counts?: Record<string, number> } | null;
  tabs?: string[]; covers?: string[]; notCovered?: string[]; auth?: string; keyless?: boolean;
  exports?: ExportStatus; attention?: { level: 'critical' | 'warning' | 'info'; text: string }[];
}
interface ExportStatus {
  configured: boolean; kind: 'drive' | 'dir' | null; auth?: string | null; needs?: string[] | null; intervalHours: number; keep: number; lastSuccessAt: string | null; lastError: string | null; lastErrorAt?: string | null; failures: number;
  last: { name: string; at: string; bytes: number; records: number; files: number; missingFiles: number } | null; versions: number; nextDueAt: string | null; running: boolean; inventory?: Record<string, string>; notInExport?: string[];
}
const AUTH: Record<string, string> = { 'workload-identity': 'keyless workload identity', oauth: 'RG account (OAuth offline access)', 'service-account-key': 'service-account key (legacy)' };
const kb = (n: number) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const when = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString() : 'Never');

export async function openBackup() {
  const host = document.getElementById('dialog-host')!;
  host.innerHTML = '<div class="modal" role="dialog" aria-modal="true" aria-label="Backup and recovery"><div class="modal-card wide backup-card"><h2>Backup and recovery</h2><p>Loading…</p></div></div>';
  const el = host.querySelector('.modal') as HTMLElement; const card = el.querySelector('.modal-card') as HTMLElement;
  const close = () => { host.innerHTML = ''; };
  el.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Escape') { e.stopPropagation(); close(); } });
  el.addEventListener('click', (e) => { if (e.target === el) close(); });
  let busy = ''; let note = '';
  const render = (s: BackupStatus) => {
    const waiting = s.pending + s.failed;
    const x = s.exports; const att = s.attention ?? [];
    card.innerHTML = `<h2>Backup and recovery</h2>
      ${att.length ? `<ul class="backup-attention" data-backup-attention>${att.map((a) => `<li class="${a.level}"><strong>${a.level === 'critical' ? 'Needs attention' : a.level === 'warning' ? 'Check' : 'Note'}:</strong> ${esc(a.text)}</li>`).join('')}</ul>` : '<p class="backup-state ok" data-backup-attention>Nothing needs attention.</p>'}
      <h3 class="backup-h">Recovery exports</h3>
      ${!x?.configured ? `<p class="backup-state off" data-export-state><strong>Not configured.</strong> Needs ${esc((x?.needs ?? []).join('; '))}.</p>`
        : `<dl class="backup-facts" data-export-state>
             <dt>Last successful export</dt><dd data-export-last>${esc(when(x.lastSuccessAt))}${x.last ? ` · ${x.last.records} records, ${x.last.files} files, ${kb(x.last.bytes)}` : ''}</dd>
             <dt>Next scheduled</dt><dd>${x.running ? 'Running now' : esc(when(x.nextDueAt))} · every ${x.intervalHours} h</dd>
             <dt>Versions kept</dt><dd>${x.versions} of up to ${x.keep} · ${x.kind === 'drive' ? 'private Google Drive folder' : 'separate directory'}${x.auth ? ` · ${esc(AUTH[x.auth] ?? x.auth)}` : ''}</dd>
             <dt>Could be lost</dt><dd>Work saved after the last export (up to ${x.intervalHours} h) if the app disk is lost</dd>
           </dl>${x.lastError && (!x.lastSuccessAt || (x.lastErrorAt ?? '') > x.lastSuccessAt) ? `<p class="backup-error">Last export error: ${esc(x.lastError)}</p>` : ''}`}
      ${x?.inventory ? `<details class="backup-covers"><summary>What a restore brings back</summary><ul>${Object.values(x.inventory).map((t) => `<li>${esc(t)}</li>`).join('')}<li>Photo files stored by the app</li></ul><p><strong>Not in the export:</strong></p><ul>${(x.notInExport ?? []).map((t) => `<li>${esc(t)}</li>`).join('')}</ul></details>` : ''}
      <h3 class="backup-h">Google Sheets activity log</h3>
      ${!s.configured
        ? `<p class="backup-state off" data-backup-state><strong>Backup not connected.</strong> RG Maps keeps working and saving normally; nothing is copied to a sheet.</p>
           <p>To connect, a server administrator sets ${(s.needs ?? []).map((n) => `<code>${esc(n)}</code>`).join(' and ')} on the server.</p>`
        : `<p class="backup-state ${s.failed ? 'bad' : waiting ? 'wait' : 'ok'}" data-backup-state><strong>${s.failed ? 'Some writes failed: they will be retried' : waiting ? 'Writing to the sheet…' : 'Up to date'}</strong>${s.fixture ? ' · local test outbox, not Google' : s.auth ? ` · ${esc(AUTH[s.auth] ?? s.auth)}` : ''}</p>
           <dl class="backup-facts">
             <dt>Last successful sync</dt><dd data-backup-last>${esc(when(s.lastSuccessAt))}</dd>
             <dt>Waiting to write</dt><dd data-backup-pending>${s.pending} pending · ${s.failed} failed</dd>
             <dt>Rows written</dt><dd>${s.synced}</dd>
             <dt>Last Backup Now</dt><dd>${s.lastSnapshot ? `${esc(when(s.lastSnapshot.at))} by ${esc(s.lastSnapshot.by)}${s.lastSnapshot.status === 'failed' ? ' · failed' : ''}` : 'Never'}</dd>
             <dt>Financial amounts</dt><dd>${s.finance ? 'In the separate restricted workbook' : 'Not backed up (no restricted workbook set)'}</dd>
           </dl>
           ${s.lastError ? `<p class="backup-error">Last error: ${esc(s.lastError)}</p>` : ''}
           ${s.durable ? '' : '<p class="backup-error">This server’s storage is temporary: writes still waiting are lost if it restarts or redeploys.</p>'}`}
      ${s.covers?.length ? `<details class="backup-covers"><summary>What the activity log covers</summary><ul>${s.covers.map((c) => `<li>${esc(c)}</li>`).join('')}</ul><p>Not backed up: ${esc((s.notCovered ?? []).join(', '))}.</p></details>` : ''}
      ${note ? `<p class="backup-note" role="status">${esc(note)}</p>` : ''}
      <div class="modal-actions">
        ${s.configured ? `<button type="button" class="btn ghost" data-backup-retry ${busy || !waiting ? 'disabled' : ''}>${busy === 'retry' ? 'Retrying…' : 'Retry now'}</button>
        <button type="button" class="btn" data-backup-now ${busy ? 'disabled' : ''} title="Replaces only the Snapshot tabs with the current records; activity tabs keep their history">${busy === 'now' ? 'Backing up…' : 'Backup Now'}</button>` : ''}
        ${x?.configured ? `<button type="button" class="btn ghost" data-export-now ${busy || x.running ? 'disabled' : ''} title="Writes a new recovery export now; earlier versions are kept">${busy === 'export' ? 'Exporting…' : 'Export now'}</button>` : ''}
        <button type="button" class="btn ghost" data-backup-close>Close</button>
      </div>`;
    card.querySelector('[data-backup-close]')?.addEventListener('click', close);
    card.querySelector('[data-backup-retry]')?.addEventListener('click', () => void run('retry', () => apiPost<BackupStatus>('/api/backup/retry', {}), (r) => {
      note = r.pending + r.failed ? `${r.pending + r.failed} still waiting: ${r.lastError ?? 'will retry'}` : 'All waiting writes are in the sheet.'; return r;
    }));
    card.querySelector('[data-backup-now]')?.addEventListener('click', () => void run('now', () => apiPost<{ counts: Record<string, number>; status: BackupStatus }>('/api/backup/snapshot', {}), (r) => {
      note = `Snapshot saved: ${Object.entries(r.counts).map(([t, n]) => `${t} (${n})`).join(', ')}. Activity history was kept.`; return r.status;
    }));
    card.querySelector('[data-export-now]')?.addEventListener('click', () => void run('export', () => apiPost<{ last: { name: string; records: number; files: number }; status: BackupStatus }>('/api/backup/export', {}), (r) => {
      note = `Recovery export saved: ${r.last.name} (${r.last.records} records, ${r.last.files} files).`; return r.status;
    }));
    (card.querySelector('[data-backup-now], [data-backup-close]') as HTMLElement | null)?.focus();
  };
  let last: BackupStatus | null = null;
  async function run<T>(kind: string, call: () => Promise<T>, done: (r: T) => BackupStatus) {
    busy = kind; note = ''; if (last) render(last);
    try { last = done(await call()); } catch (e) { note = (e as Error).message; last = await apiGet<BackupStatus>('/api/backup').catch(() => last); }
    busy = ''; if (last) render(last);
  }
  try { last = await apiGet<BackupStatus>('/api/backup'); render(last); }
  catch (e) { card.innerHTML = `<h2>Backup and recovery</h2><p>${esc((e as Error).message)}</p><div class="modal-actions"><button type="button" class="btn ghost" data-backup-close>Close</button></div>`; card.querySelector('[data-backup-close]')?.addEventListener('click', close); }
}
