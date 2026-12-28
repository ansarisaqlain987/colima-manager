import { useId } from 'react';
import { useAppUpdater } from '../hooks/useAppUpdater';
import type { ColimaDiagnostics } from '../lib/colima';

interface AboutUpdatesProps {
  diagnostics: ColimaDiagnostics | null;
  diagnosticsLoading: boolean;
  busy: boolean;
  onOpenRepository: () => void;
}

function versionLabel(value: string | null | undefined, loading: boolean): string {
  const trimmed = value?.trim();
  if (trimmed) return trimmed;
  return loading ? 'Checking…' : 'Unavailable';
}

function colimaVersionLabel(value: string | null | undefined, loading: boolean): string {
  // Diagnostics returns the full `colima version X.Y.Z` line. The label next
  // to it already says "Colima version", so avoid repeating the prefix.
  return versionLabel(value, loading).replace(/^colima\s+version\s+/i, '');
}

function formatByteCount(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';

  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }

  const rounded = unit === 0 || value >= 10 ? Math.round(value) : Number(value.toFixed(1));
  return `${rounded} ${units[unit]}`;
}

function formatReleaseDate(value: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return new Intl.DateTimeFormat(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(parsed);
}

export function AboutUpdates({ diagnostics, diagnosticsLoading, busy, onOpenRepository }: AboutUpdatesProps) {
  const updater = useAppUpdater();
  const { phase, update, progress, checkError, installError, restartError, restarting } = updater;
  const baseId = useId();
  const headingId = `${baseId}-heading`;
  const waitId = `${baseId}-wait`;

  const checking = phase === 'checking';
  const installing = phase === 'installing';
  const installed = phase === 'installed';
  const showingUpdate = phase === 'available' || installing;
  const appVersion = versionLabel(diagnostics?.app_version, diagnosticsLoading);
  const colimaVersion = colimaVersionLabel(diagnostics?.version, diagnosticsLoading);
  const checkDisabled = checking || installing || installed || restarting;

  const downloadPercent =
    progress?.stage === 'downloading' && progress.contentLength !== null && progress.contentLength > 0
      ? Math.min(100, Math.round((progress.downloadedBytes / progress.contentLength) * 100))
      : null;

  const waitMessage =
    busy && phase === 'available'
      ? 'Wait for the current Colima operation to finish before installing the update.'
      : busy && installed
        ? 'Wait for the current Colima operation to finish before restarting Colima Manager.'
        : null;

  return (
    <section
      className="about-updates"
      aria-labelledby={headingId}
      aria-busy={checking || installing || restarting || undefined}
    >
      <div className="about-updates-heading">
        <h2 id={headingId}>About &amp; updates</h2>
        <p className="about-updates-version">
          <span className="about-updates-version-label">App version</span>{' '}
          <span className="about-updates-version-value">{appVersion}</span>
        </p>
      </div>

      <dl className="about-updates-grid">
        <div>
          <dt>Colima version</dt>
          <dd>{colimaVersion}</dd>
        </div>
      </dl>

      <p className="about-updates-hint">
        Updates are checked only when you ask. You approve every download and install; nothing happens automatically.
      </p>

      <div className="about-updates-actions">
        <button type="button" className="btn btn-outline" onClick={onOpenRepository}>
          View repository
        </button>
        <button
          type="button"
          className="btn btn-outline"
          onClick={() => void updater.checkForUpdates()}
          disabled={checkDisabled}
          aria-busy={checking || undefined}
        >
          {checking ? 'Checking for updates…' : 'Check for updates'}
        </button>
      </div>

      {checkError && (
        <p className="about-updates-error" role="alert">
          {checkError}
        </p>
      )}

      {waitMessage && (
        <p id={waitId} className="about-updates-wait" aria-live="polite">
          {waitMessage}
        </p>
      )}

      {phase === 'up-to-date' && (
        <div className="about-updates-result">
          <p className="about-updates-success" role="status">
            <span aria-hidden="true">✓</span> You&apos;re up to date. No newer version is available.
          </p>
        </div>
      )}

      {update && showingUpdate && (
        <div className="about-updates-result">
          <h3>Update available: {update.version}</h3>
          {update.date && (
            <p className="about-updates-date">
              Released <time dateTime={update.date}>{formatReleaseDate(update.date)}</time>
            </p>
          )}
          {update.body && (
            <>
              <h4 className="about-updates-notes-heading">Release notes</h4>
              <p className="about-updates-body">{update.body}</p>
            </>
          )}
          {installError && (
            <p className="about-updates-error" role="alert">
              {installError}
            </p>
          )}
          <div className="about-updates-result-actions">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                if (!busy) void updater.installUpdate();
              }}
              disabled={busy || installing}
              aria-busy={installing || undefined}
              aria-describedby={waitMessage ? waitId : undefined}
            >
              {installing ? 'Downloading and installing…' : 'Download and install update'}
            </button>
          </div>
          {installing && progress && (
            <div className="about-updates-progress" aria-live="polite">
              {progress.stage === 'installing' ? (
                <p>Download complete. Installing update…</p>
              ) : (
                <p>
                  {downloadPercent !== null
                    ? `Downloading update… ${downloadPercent}%`
                    : progress.downloadedBytes > 0
                      ? `Downloading update… ${formatByteCount(progress.downloadedBytes)} downloaded`
                      : 'Starting update download…'}
                </p>
              )}
              {progress.stage === 'downloading' && downloadPercent !== null && (
                <progress max={100} value={downloadPercent} aria-label="Update download progress" />
              )}
            </div>
          )}
        </div>
      )}

      {update && installed && (
        <div className="about-updates-result">
          <p className="about-updates-success" role="status">
            <span aria-hidden="true">✓</span> Colima Manager {update.version} is installed. Restart when you&apos;re
            ready.
          </p>
          {restartError && (
            <p className="about-updates-error" role="alert">
              {restartError}
            </p>
          )}
          <div className="about-updates-result-actions">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                if (!busy) void updater.restart();
              }}
              disabled={busy || restarting}
              aria-busy={restarting || undefined}
              aria-describedby={waitMessage ? waitId : undefined}
            >
              {restarting ? 'Restarting…' : 'Restart now'}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
