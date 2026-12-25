import type { ColimaProfile } from '../lib/colima';

interface ProfileSwitcherProps {
  profiles: ColimaProfile[];
  selectedProfile: string;
  disabled: boolean;
  newProfileOpen: boolean;
  onSelect: (_profile: string) => void;
  onNewProfile: () => void;
}

export function ProfileSwitcher({
  profiles,
  selectedProfile,
  disabled,
  newProfileOpen,
  onSelect,
  onNewProfile,
}: ProfileSwitcherProps) {
  return (
    <section className="profiles-card" aria-labelledby="profiles-heading">
      <div className="profiles-header">
        <h2 id="profiles-heading">Profiles</h2>
        <button
          type="button"
          className="btn btn-outline profile-new-button"
          onClick={onNewProfile}
          disabled={disabled}
          aria-expanded={newProfileOpen}
        >
          {newProfileOpen ? 'Close new profile' : 'New profile'}
        </button>
      </div>

      {profiles.length === 0 ? (
        <p className="profiles-empty">No Colima profiles yet. Create one to get started.</p>
      ) : (
        <div className="profile-list" role="radiogroup" aria-label="Choose a Colima profile">
          {profiles.map((profile) => {
            const selected = profile.name === selectedProfile;
            const kubernetes = profile.kubernetes === null ? 'unknown' : profile.kubernetes ? 'on' : 'off';

            return (
              <label key={profile.name} className={`profile-card ${selected ? 'selected' : ''}`}>
                <input
                  type="radio"
                  name="colima-profile"
                  value={profile.name}
                  checked={selected}
                  disabled={disabled}
                  aria-label={`${profile.name} profile`}
                  onChange={() => onSelect(profile.name)}
                />
                <span className="profile-card-body">
                  <span className="profile-card-top">
                    <strong className="profile-name">{profile.name}</strong>
                    <span className={`profile-state ${profile.active ? 'running' : 'stopped'}`}>{profile.status}</span>
                  </span>
                  <span className="profile-meta">
                    {profile.arch ?? 'arch —'} · {profile.cpu ?? '—'} CPUs · {profile.memory ?? '—'} memory ·{' '}
                    {profile.disk ?? '—'} disk
                  </span>
                  <span className="profile-meta">
                    Runtime: {profile.container_runtime ?? '—'} · Kubernetes: {kubernetes}
                  </span>
                </span>
              </label>
            );
          })}
        </div>
      )}
    </section>
  );
}
