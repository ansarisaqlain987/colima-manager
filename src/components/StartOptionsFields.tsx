import {
  PROFILE_PRESETS,
  parseGibLabel,
  type ColimaProfile,
  type StartOptionField,
  type StartOptions,
} from '../lib/colima';

const ARCH_OPTIONS = [
  { value: '', label: 'Colima default' },
  { value: 'aarch64', label: 'aarch64' },
  { value: 'x86_64', label: 'x86_64' },
];

const RUNTIME_OPTIONS = [
  { value: '', label: 'Colima default' },
  { value: 'docker', label: 'docker' },
  { value: 'containerd', label: 'containerd' },
  { value: 'incus', label: 'incus' },
];

const MOUNT_OPTIONS = [
  { value: '', label: 'Colima default' },
  { value: 'sshfs', label: 'sshfs' },
  { value: '9p', label: '9p' },
  { value: 'virtiofs', label: 'virtiofs' },
];

interface StartOptionsFieldsProps {
  idPrefix: string;
  options: StartOptions;
  onChange: (_field: StartOptionField, _value: string) => void;
  onPreset: (_cpu: string, _memory: string) => void;
  disabled: boolean;
  showProfileName: boolean;
  currentProfile: ColimaProfile | null;
  commandPreview: string;
}

export function StartOptionsFields({
  idPrefix,
  options,
  onChange,
  onPreset,
  disabled,
  showProfileName,
  currentProfile,
  commandPreview,
}: StartOptionsFieldsProps) {
  const fixedSettingsDisabled = disabled || currentProfile !== null;
  const currentDisk = parseGibLabel(currentProfile?.disk ?? null);

  return (
    <div className="start-options-fields">
      {showProfileName && (
        <label className="option-field option-field-wide" htmlFor={`${idPrefix}-profile-name`}>
          <span>Profile name</span>
          <input
            id={`${idPrefix}-profile-name`}
            type="text"
            value={options.profile}
            onChange={(event) => onChange('profile', event.target.value)}
            placeholder="e.g. dev"
            maxLength={64}
            disabled={disabled}
            autoComplete="off"
          />
        </label>
      )}

      {currentProfile && (
        <p className="start-current">
          Current: {currentProfile.cpu ?? '—'} CPUs · {currentProfile.memory ?? '—'} memory ·{' '}
          {currentProfile.disk ?? '—'} disk · {currentProfile.arch ?? '—'} ·{' '}
          {currentProfile.container_runtime ?? 'runtime not reported'}
        </p>
      )}

      <div className="preset-group" role="group" aria-label="Start presets">
        <span className="preset-label">Presets</span>
        <div className="preset-buttons">
          {PROFILE_PRESETS.map((preset) => (
            <button
              key={preset.name}
              type="button"
              className="btn preset-button"
              onClick={() => onPreset(preset.cpu, preset.memory)}
              disabled={disabled}
            >
              <strong>{preset.name}</strong>
              <span>
                {preset.cpu} CPU · {preset.memory} GiB
              </span>
            </button>
          ))}
        </div>
      </div>

      <div className="options-group">
        <h3 className="options-group-title">Resources</h3>
        <div className="options-grid">
          <label className="option-field" htmlFor={`${idPrefix}-cpu`}>
            <span>CPUs</span>
            <input
              id={`${idPrefix}-cpu`}
              type="number"
              min={1}
              max={64}
              step={1}
              value={options.cpu}
              onChange={(event) => onChange('cpu', event.target.value)}
              placeholder="Colima default"
              disabled={disabled}
            />
          </label>
          <label className="option-field" htmlFor={`${idPrefix}-memory`}>
            <span>Memory (GiB)</span>
            <input
              id={`${idPrefix}-memory`}
              type="number"
              min={0}
              max={512}
              step={0.5}
              value={options.memory}
              onChange={(event) => onChange('memory', event.target.value)}
              placeholder="Colima default"
              disabled={disabled}
            />
          </label>
          <label className="option-field" htmlFor={`${idPrefix}-disk`}>
            <span>Disk (GiB)</span>
            <input
              id={`${idPrefix}-disk`}
              type="number"
              min={currentDisk ?? 1}
              max={8192}
              step={1}
              value={options.disk}
              onChange={(event) => onChange('disk', event.target.value)}
              placeholder="Colima default"
              disabled={disabled}
            />
          </label>
        </div>
      </div>

      <div className="options-group">
        <h3 className="options-group-title">Advanced</h3>
        <div className="options-grid">
          <label className="option-field" htmlFor={`${idPrefix}-arch`}>
            <span>Architecture</span>
            <select
              id={`${idPrefix}-arch`}
              value={options.arch}
              onChange={(event) => onChange('arch', event.target.value)}
              disabled={fixedSettingsDisabled}
            >
              {ARCH_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="option-field" htmlFor={`${idPrefix}-runtime`}>
            <span>Runtime</span>
            <select
              id={`${idPrefix}-runtime`}
              value={options.containerRuntime}
              onChange={(event) => onChange('containerRuntime', event.target.value)}
              disabled={fixedSettingsDisabled}
            >
              {RUNTIME_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="option-field" htmlFor={`${idPrefix}-mount`}>
            <span>Mount type</span>
            <select
              id={`${idPrefix}-mount`}
              value={options.mountType}
              onChange={(event) => onChange('mountType', event.target.value)}
              disabled={disabled}
            >
              {MOUNT_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <p className="options-warning">
          Architecture and runtime cannot be changed after a profile is created. Disk can only grow.
        </p>
      </div>

      <div className="start-preview">
        <span className="start-preview-label">Command preview</span>
        <code>{commandPreview}</code>
      </div>
    </div>
  );
}
