import { colimaPathSourceLabel, type ColimaDiagnostics } from '../lib/colima';

interface HealthPanelProps {
  diagnostics: ColimaDiagnostics | null;
  error: string | null;
  loading: boolean;
  onRecheck: () => void;
  onCopy: () => void;
  onInstall: () => void;
  onUpdate: () => void;
}

export function HealthPanel({ diagnostics, error, loading, onRecheck, onCopy, onInstall, onUpdate }: HealthPanelProps) {
  return (
    <details className="health-panel">
      <summary>Health and diagnostics</summary>

      <div className="health-body" aria-busy={loading}>
        {loading && <p className="health-loading">Checking Colima health...</p>}
        {error && (
          <p className="health-error" role="alert">
            {error}
          </p>
        )}

        {diagnostics && (
          <>
            <dl className="health-grid">
              <div>
                <dt>Colima executable</dt>
                <dd>{diagnostics.executable.path ?? 'Not found'}</dd>
              </div>
              <div>
                <dt>Discovery</dt>
                <dd>{colimaPathSourceLabel(diagnostics.executable.source)}</dd>
              </div>
              <div>
                <dt>COLIMA_PATH</dt>
                <dd>{diagnostics.executable.colima_path_value ?? 'Not set'}</dd>
              </div>
              <div>
                <dt>Colima version</dt>
                <dd>{diagnostics.version ?? 'Unavailable'}</dd>
              </div>
              <div>
                <dt>Default profile</dt>
                <dd>
                  {diagnostics.default_profile
                    ? `${diagnostics.default_profile.name} — ${diagnostics.default_profile.status}`
                    : 'Unavailable'}
                </dd>
              </div>
              <div>
                <dt>Platform</dt>
                <dd>{diagnostics.platform}</dd>
              </div>
              <div>
                <dt>App version</dt>
                <dd>{diagnostics.app_version}</dd>
              </div>
            </dl>

            {diagnostics.executable.error && <p className="health-detail">{diagnostics.executable.error}</p>}
            {diagnostics.version_error && <p className="health-detail">{diagnostics.version_error}</p>}
            {diagnostics.profiles_error && <p className="health-detail">{diagnostics.profiles_error}</p>}
          </>
        )}

        <div className="health-actions">
          <button className="btn btn-outline" type="button" onClick={onRecheck} disabled={loading}>
            {loading ? 'Re-checking...' : 'Re-check'}
          </button>
          <button className="btn btn-outline" type="button" onClick={onCopy} disabled={diagnostics === null}>
            Copy diagnostics
          </button>
          <button className="btn-link install-link" type="button" onClick={onInstall}>
            Installation guide
          </button>
          <button className="btn-link install-link" type="button" onClick={onUpdate}>
            Update guide
          </button>
        </div>
      </div>
    </details>
  );
}
