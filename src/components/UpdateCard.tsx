import { SettingsSection } from './SettingsSections';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { FileCheck2, RefreshCw, ShieldCheck } from 'lucide-react';
import { dbService } from '../storage/db';
import type { useAppUpdate } from '../lib/appUpdate';
import type { SyncStatus } from './TogetherTab';
import {
  checkBackup, checkOffline, installedBuild, lastVerifiedBackup, recordVerification, storageUsage,
  type BackupCheck, type OfflineState,
} from '../lib/systemStatus';

const OFFLINE: Record<OfflineState, string> = {
  checking: 'Checking…',
  ready: 'All app files cached',
  incomplete: 'Missing cached files',
  different: 'Another build cached',
  unavailable: 'No active offline copy',
  unknown: 'Could not verify',
};

const dateTime = (at: number) => new Date(at).toLocaleString(undefined, {
  month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
});

interface StatusProps {
  update: ReturnType<typeof useAppUpdate>;
  activeWorkout: boolean;
  persisted: boolean | null;
  backupAt: number | null;
  syncStatus: SyncStatus;
  paired: boolean;
  configured: boolean;
  saving: boolean;
  failed: boolean;
  pending: boolean;
}

function StatusRow({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-center gap-3 py-2.5 text-xs">
      <dt className="text-muted">{label}</dt>
      <dd className={`break-words text-right font-semibold ${warn ? 'text-warn' : 'text-ink'}`}>{value}</dd>
    </div>
  );
}

function syncLabel({ paired, configured, syncStatus }: StatusProps) {
  if (!configured) return 'Not configured';
  if (!paired) return 'Not paired';
  if (syncStatus.state === 'syncing') return 'Syncing…';
  const last = syncStatus.lastPullAt ? dateTime(syncStatus.lastPullAt) : null;
  if (syncStatus.state === 'error') return last ? 'Failed · Last sync ' + last : 'Sync failed';
  return last ? 'Synced · ' + last : 'Awaiting sync';
}

function BackupVerification({ backupAt, saving }: Pick<StatusProps, 'backupAt' | 'saving'>) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [verifiedAt, setVerifiedAt] = useState(() => lastVerifiedBackup());
  const revision = useSyncExternalStore(dbService.subscribeChanges, dbService.getRevision, dbService.getRevision);
  const [result, setResult] = useState<BackupCheck>();
  const [checkedRevision, setCheckedRevision] = useState('');
  const changed = result?.kind === 'match' && checkedRevision !== revision;

  async function verify(file: File) {
    setBusy(true);
    setResult(undefined);
    const started = dbService.getRevision();
    setCheckedRevision(started);
    try {
      const checked = await checkBackup(await file.text(), () => dbService.exportBackup(false));
      setResult(checked);
      if (started !== dbService.getRevision()) return;
      const verified = recordVerification(checked);
      if (verified) setVerifiedAt(verified);
    } catch {
      setResult({ kind: 'error', message: 'Could not read that file. Try another copy.' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <dl className="divide-y divide-line">
        <StatusRow label="Last export" value={backupAt ? dateTime(backupAt) : 'None recorded'} />
        <StatusRow label="Last verified backup" value={verifiedAt ? dateTime(verifiedAt) : 'None verified'} />
      </dl>
      <p className="text-xs text-muted">An export starts a download or share. Select the saved file to compare it with this device’s committed records. Nothing is imported.</p>
      <button type="button" disabled={busy || saving} onClick={() => fileInput.current?.click()} className="btn-secondary w-full">
        <FileCheck2 size={16} aria-hidden />{busy ? 'Verifying…' : 'Verify backup file'}
      </button>
      <input type="file" hidden ref={fileInput} aria-label="Backup file to verify" onChange={event => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (file && !busy) void verify(file);
      }} />
      {result && <p role="status" className={`rounded-xl bg-sunk p-3 text-xs ${!changed && result.kind === 'match' ? 'text-ok' : 'text-warn'}`}>
        {changed ? 'Changed since verification. Select the file again to compare.' : result.kind === 'error' ? result.message : <>
          <strong className="block">{result.kind === 'match' ? 'Verified against the current records.' : 'Valid file. Its records differ from this device.'}</strong>
          {result.profiles} profiles · {result.workouts} workouts · {result.drafts} drafts · {result.runs} runs
        </>}
      </p>}
    </>
  );
}

/** Checks local reads and the controlling worker without writing any training data. */
export function UpdateCard(props: StatusProps) {
  const { update, activeWorkout, persisted, backupAt, paired, syncStatus, saving, failed, pending } = props;
  const revision = useSyncExternalStore(dbService.subscribeChanges, dbService.getRevision, dbService.getRevision);
  const [validation, setValidation] = useState<{ revision: string; ok?: boolean }>();
  const [offline, setOffline] = useState<OfflineState>('checking');
  const [readable, setReadable] = useState<boolean | null>(null);
  const [usage, setUsage] = useState<number | null>(null);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let live = true;
    setOffline('checking');
    void checkOffline().then(result => { if (live) setOffline(result); });
    // Only count records on mount. Full validation is an explicit action.
    void dbService.hasLocalRecords().then(
      present => { if (live) setReadable(present); },
      () => { if (live) setReadable(false); },
    );
    void (async () => {
      let estimate;
      try { estimate = await navigator.storage?.estimate?.(); } catch { /* optional quota API */ }
      if (live) setUsage(storageUsage(estimate));
    })();
    const retry = () => setRefresh(n => n + 1);
    navigator.serviceWorker?.addEventListener('controllerchange', retry);
    return () => {
      live = false;
      navigator.serviceWorker?.removeEventListener('controllerchange', retry);
    };
  }, [refresh, failed, backupAt]);

  const lastCheck = update.checkedAt ? 'Checked ' + dateTime(update.checkedAt) : 'No successful check';
  const versionStatus = update.result === 'failed' ? 'Check failed. ' + lastCheck
    : update.result === 'unavailable' ? 'Updates unavailable for this build.'
    : update.updateReady ? 'An update is available. ' + lastCheck
    : update.result === 'current' ? 'Up to date · ' + lastCheck : 'Awaiting a version check';
  const usageText = usage == null ? '' : ' · ' + usage + '% used';
  const current = validation?.revision === revision ? validation : undefined;
  const storage = readable === null ? 'Checking…' : !readable || current?.ok === false ? 'Read or validation failed'
    : failed ? 'Save interrupted' : (current?.ok ? 'Validated' : 'Readable') + usageText;
  const checking = !!current && current.ok === undefined;
  const changes = failed ? 'Save interrupted' : saving ? 'Saving…' : pending ? 'Unlogged set input' : 'None';
  return (
    <SettingsSection id="system-status" title="System status" icon={<ShieldCheck size={19} aria-hidden />}>
      <dl className="divide-y divide-line">
        <StatusRow label="Installed build" value={installedBuild} />
        <StatusRow label={update.result === 'failed' && update.latest ? 'Last seen online' : 'Latest available'} value={update.latest ?? 'Unknown'} />
        <StatusRow label="Last successful update" value={update.lastUpdate ? dateTime(update.lastUpdate) : 'No change recorded'} />
      </dl>
      <p className="text-xs text-muted" role="status">{update.checking ? 'Checking for updates…' : versionStatus}</p>
      {update.updateReady ? (
        <button type="button" disabled={activeWorkout} onClick={update.apply} className="btn-primary w-full">
          {activeWorkout ? 'Finish your workout to update' : 'Update now'}
        </button>
      ) : (
        <button type="button" disabled={update.checking} onClick={() => {
          setRefresh(n => n + 1);
          void update.check();
        }} className="btn-secondary w-full">
          <RefreshCw size={16} aria-hidden />{update.checking ? 'Checking…' : 'Check for updates'}
        </button>
      )}
      <dl className="divide-y divide-line">
        <StatusRow label="Local storage" value={storage} warn={failed || readable === false || current?.ok === false || (usage ?? 0) >= 90} />
        <StatusRow label="Storage protection" value={persisted === null ? 'Unknown' : persisted ? 'Persistent' : 'Best effort'} />
        <StatusRow label="Offline readiness" value={OFFLINE[offline]} warn={offline !== 'checking' && offline !== 'ready'} />
        <StatusRow label="Partner sync" value={syncLabel(props)} warn={paired && syncStatus.state === 'error'} />
        <StatusRow label="Pending workout changes" value={changes} warn={failed || pending} />
      </dl>
      {offline !== 'checking' && offline !== 'ready' && (
        <p className="text-xs text-warn">Stay online until the app files are cached. Finish any active workout before reopening or updating.</p>
      )}
      <button type="button" className="btn-secondary w-full" disabled={checking || saving} onClick={async () => {
        setValidation({ revision });
        try {
          await dbService.validateLocal();
          setValidation({ revision, ok: true });
        } catch {
          setValidation({ revision, ok: false });
        }
      }}>{checking ? 'Validating…' : 'Validate local records'}</button>
      <BackupVerification key={backupAt} backupAt={backupAt} saving={saving} />
    </SettingsSection>
  );
}
