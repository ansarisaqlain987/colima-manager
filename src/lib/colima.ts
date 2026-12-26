export interface ColimaStatus {
  active: boolean;
  container_runtime: string | null;
  cpu: number | null;
  memory: string | null;
  disk: string | null;
  kubernetes: boolean | null;
}

export interface Preferences {
  launch_at_login: boolean;
  open_window_at_launch: boolean;
  auto_refresh: boolean;
  refresh_interval_seconds: number;
  notifications_enabled: boolean;
  confirm_before_stop: boolean;
  settings_path: string;
}

/**
 * Snapshot returned by `reset_preferences`. The persisted reset has succeeded;
 * `warning` reports a launch-at-login cleanup/readback problem afterwards.
 */
export interface ResetPreferencesResult {
  preferences: Preferences;
  warning: string | null;
}

export type PreferencesPatch = Partial<
  Pick<
    Preferences,
    | 'open_window_at_launch'
    | 'auto_refresh'
    | 'refresh_interval_seconds'
    | 'notifications_enabled'
    | 'confirm_before_stop'
  >
>;

export const DEFAULT_REFRESH_INTERVAL_SECONDS = 10;
export const MIN_REFRESH_INTERVAL_SECONDS = 5;
export const MAX_REFRESH_INTERVAL_SECONDS = 300;
export const REFRESH_INTERVAL_OPTIONS = [5, 10, 30, 60] as const;

export const DEFAULT_PREFERENCES: Preferences = {
  launch_at_login: false,
  open_window_at_launch: false,
  auto_refresh: true,
  refresh_interval_seconds: DEFAULT_REFRESH_INTERVAL_SECONDS,
  notifications_enabled: true,
  confirm_before_stop: true,
  settings_path: '',
};

export interface ColimaProfile {
  name: string;
  status: string;
  active: boolean;
  arch: string | null;
  cpu: number | null;
  memory: string | null;
  disk: string | null;
  container_runtime: string | null;
  kubernetes: boolean | null;
}

export interface ColimaProfileList {
  profiles: ColimaProfile[];
  selected_profile: string;
}

export type ColimaPathSource = 'colima_path' | 'path' | 'invalid_colima_path' | 'path_unavailable' | 'not_found';

export interface ColimaExecutableInfo {
  path: string | null;
  source: ColimaPathSource;
  colima_path_value: string | null;
  error: string | null;
}

export interface ColimaDiagnostics {
  app_version: string;
  platform: string;
  executable: ColimaExecutableInfo;
  version: string | null;
  version_error: string | null;
  default_profile: ColimaProfile | null;
  profiles_error: string | null;
  selected_profile: string;
}

export interface ColimaStartArgs {
  profile?: string;
  cpu?: number;
  memory?: number;
  disk?: number;
  arch?: string;
  container_runtime?: string;
  mount_type?: string;
  kubernetes?: boolean;
}

export interface ColimaStopArgs {
  profile?: string;
  force?: boolean;
}

export interface ColimaLifecycleArgs {
  profile?: string;
}

export interface ColimaDeleteArgs {
  profile?: string;
  confirm_name?: string;
}

export type StatusState =
  | { kind: 'loading' }
  | { kind: 'ready'; status: ColimaStatus; stale: boolean; error: string | null }
  | { kind: 'unavailable'; message: string };

export type Operation = 'start' | 'stop' | 'restart' | 'update' | 'prune' | 'delete';

export interface OperationArgsMap {
  start: ColimaStartArgs;
  stop: ColimaStopArgs;
  restart: ColimaLifecycleArgs;
  update: ColimaLifecycleArgs;
  prune: ColimaLifecycleArgs;
  delete: ColimaDeleteArgs;
}

export type ColimaActionArgs = OperationArgsMap[Operation];

export interface OperationOutputEvent {
  action: Operation;
  stream: 'stdout' | 'stderr';
  line: string;
}

export interface OperationStartedEvent {
  action: Operation;
  profile: string;
}

export interface OperationFinishedEvent {
  action: Operation;
  profile: string;
  success: boolean;
}

export interface KubernetesInfo {
  profile: string;
  /** Saved next-start `kubernetes.enabled`; null when missing, unreadable, or malformed. */
  enabled: boolean | null;
  version: string | null;
  /** Null means the port is automatic/absent. */
  port: number | null;
  context_name: string;
  kubeconfig_path: string;
  kubeconfig_exists: boolean;
  kubectl_available: boolean;
  config_path: string;
  config_error: string | null;
}

export type KubernetesPreference = 'inherit' | 'enable' | 'disable';

export type KubernetesFailureKind = 'port' | 'memory' | 'missing_kubectl' | 'generic';

export const ONBOARDING_STORAGE_KEY = 'colima-manager:welcome-dismissed';

export interface StartOptions {
  profile: string;
  cpu: string;
  memory: string;
  disk: string;
  arch: string;
  containerRuntime: string;
  mountType: string;
  kubernetes: KubernetesPreference;
}

export type StartOptionField = Exclude<keyof StartOptions, 'kubernetes'>;

export const EMPTY_START_OPTIONS: StartOptions = {
  profile: '',
  cpu: '',
  memory: '',
  disk: '',
  arch: '',
  containerRuntime: '',
  mountType: '',
  kubernetes: 'inherit',
};

export const PROFILE_PRESETS = [
  { name: 'Lean', cpu: '2', memory: '2' },
  { name: 'Balanced', cpu: '4', memory: '8' },
  { name: 'Heavy', cpu: '6', memory: '16' },
] as const;

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function isRefreshIntervalSeconds(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= MIN_REFRESH_INTERVAL_SECONDS &&
    value <= MAX_REFRESH_INTERVAL_SECONDS
  );
}

/**
 * Fills in safe defaults for a partial/malformed preferences payload. The
 * backend always returns the full object, but an older backend or a failed
 * load must never leave the UI with missing or invalid preferences.
 */
export function preferencesWithDefaults(value: unknown): Preferences {
  if (typeof value !== 'object' || value === null) return { ...DEFAULT_PREFERENCES };

  const source = value as Record<string, unknown>;
  const boolean = (key: keyof Preferences, fallback: boolean): boolean =>
    typeof source[key] === 'boolean' ? (source[key] as boolean) : fallback;

  return {
    launch_at_login: boolean('launch_at_login', DEFAULT_PREFERENCES.launch_at_login),
    open_window_at_launch: boolean('open_window_at_launch', DEFAULT_PREFERENCES.open_window_at_launch),
    auto_refresh: boolean('auto_refresh', DEFAULT_PREFERENCES.auto_refresh),
    refresh_interval_seconds: isRefreshIntervalSeconds(source.refresh_interval_seconds)
      ? source.refresh_interval_seconds
      : DEFAULT_PREFERENCES.refresh_interval_seconds,
    notifications_enabled: boolean('notifications_enabled', DEFAULT_PREFERENCES.notifications_enabled),
    confirm_before_stop: boolean('confirm_before_stop', DEFAULT_PREFERENCES.confirm_before_stop),
    settings_path: typeof source.settings_path === 'string' ? source.settings_path : DEFAULT_PREFERENCES.settings_path,
  };
}

export function refreshIntervalMilliseconds(seconds: unknown): number {
  return isRefreshIntervalSeconds(seconds) ? seconds * 1000 : DEFAULT_REFRESH_INTERVAL_SECONDS * 1000;
}

export function isKubernetesPreference(value: unknown): value is KubernetesPreference {
  return value === 'inherit' || value === 'enable' || value === 'disable';
}

export function normalizeContainerRuntime(runtime: string | null | undefined): string | null {
  if (!runtime) return null;
  const normalized = runtime.trim().replace(/\+k3s$/i, '');
  return normalized.length > 0 ? normalized : null;
}

export function runtimeSupportsKubernetes(runtime: string | null | undefined): boolean | null {
  const normalized = normalizeContainerRuntime(runtime);
  if (normalized === null) return null;
  return normalized.toLowerCase() === 'docker' || normalized.toLowerCase() === 'containerd';
}

export function parseStartArgs(options: StartOptions): ColimaStartArgs | null {
  const args: ColimaStartArgs = {};

  const profile = options.profile.trim();
  if (profile) args.profile = profile;

  if (options.cpu.trim()) {
    const cpu = Number(options.cpu);
    if (!Number.isInteger(cpu) || cpu < 1 || cpu > 64) {
      throw new Error('CPU must be a whole number between 1 and 64.');
    }
    args.cpu = cpu;
  }

  if (options.memory.trim()) {
    const memory = Number(options.memory);
    if (!Number.isFinite(memory) || memory <= 0 || memory > 512) {
      throw new Error('Memory must be greater than 0 and at most 512 GiB.');
    }
    args.memory = memory;
  }

  if (options.disk.trim()) {
    const disk = Number(options.disk);
    if (!Number.isInteger(disk) || disk < 1 || disk > 8192) {
      throw new Error('Disk must be a whole number between 1 and 8192 GiB.');
    }
    args.disk = disk;
  }

  if (options.arch) args.arch = options.arch;
  if (options.containerRuntime) args.container_runtime = options.containerRuntime;
  if (options.mountType) args.mount_type = options.mountType;
  if (options.kubernetes === 'enable') args.kubernetes = true;
  if (options.kubernetes === 'disable') args.kubernetes = false;

  return Object.keys(args).length > 0 ? args : null;
}

export function validateProfileName(value: string): string | null {
  const name = value.trim();
  if (!name) return 'Profile name is required.';
  if ([...name].length > 64) return 'Profile name must be at most 64 characters.';
  if ([...name].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) {
    return 'Profile name cannot contain control characters.';
  }
  if (name.startsWith('-')) return "Profile name cannot start with '-'.";
  return null;
}

export function parseGibLabel(value: string | null): number | null {
  if (!value) return null;
  const match = value.trim().match(/^([\d.]+)\s*(B|KB|MB|GB)$/i);
  if (!match) return null;

  const amount = Number(match[1]);
  if (!Number.isFinite(amount)) return null;

  switch (match[2].toUpperCase()) {
    case 'GB':
      return amount;
    case 'MB':
      return amount / 1024;
    case 'KB':
      return amount / (1024 * 1024);
    case 'B':
      return amount / (1024 * 1024 * 1024);
    default:
      return null;
  }
}

function gibInputValue(value: string | null): string {
  const amount = parseGibLabel(value);
  if (amount === null) return '';
  return String(Number(amount.toFixed(2)));
}

export function startOptionsFromProfile(profile: ColimaProfile): StartOptions {
  return {
    ...EMPTY_START_OPTIONS,
    cpu: profile.cpu === null ? '' : String(profile.cpu),
    memory: gibInputValue(profile.memory),
    disk: gibInputValue(profile.disk),
    arch: profile.arch ?? '',
    containerRuntime: normalizeContainerRuntime(profile.container_runtime) ?? '',
    kubernetes: profile.kubernetes === true ? 'enable' : profile.kubernetes === false ? 'disable' : 'inherit',
  };
}

export function isColimaMissingError(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes('colima executable not found') ||
    lower.includes('colima is not installed') ||
    lower.includes('colima_path') ||
    lower.includes('path environment variable is not set')
  );
}

function quoteForDisplay(value: string): string {
  return /^[A-Za-z0-9_./:@%+=,-]+$/.test(value) ? value : JSON.stringify(value);
}

export function formatStartCommandPreview(args: ColimaStartArgs): string {
  const pieces = ['colima', 'start'];
  const add = (flag: string, value: string | number) => {
    pieces.push(flag, quoteForDisplay(String(value)));
  };

  if (args.profile) add('--profile', args.profile);
  if (args.cpu !== undefined) add('--cpus', args.cpu);
  if (args.memory !== undefined) add('--memory', args.memory);
  if (args.disk !== undefined) add('--disk', args.disk);
  if (args.arch) add('--arch', args.arch);
  if (args.container_runtime) add('--runtime', args.container_runtime);
  if (args.mount_type) add('--mount-type', args.mount_type);
  if (args.kubernetes === true) pieces.push('--kubernetes');
  else if (args.kubernetes === false) pieces.push('--kubernetes=false');

  return pieces.join(' ');
}

const KUBERNETES_FAILURE_CONTEXT = /(kubernetes|k3s|kubectl)/i;

const PORT_FAILURE_PATTERNS = [
  /address already in use/i,
  /listen tcp[^\n]*\bbind\b/i,
  /\bport\b[^\n]*(already in use|in use|already allocated|is allocated)/i,
] as const;

const MEMORY_FAILURE_PATTERNS = [
  /out of memory/i,
  /\boom\b/i,
  /oom[-_ ]?kill/i,
  /killed process/i,
  /memory cgroup/i,
  /cannot allocate memory/i,
  /insufficient memory/i,
] as const;

const MISSING_KUBECTL_PATTERNS = [
  /missing kubectl/i,
  /kubectl[^\n]*(command not found|not found|not installed|not available|no such file)/i,
  /(command not found|not found|not installed|no such file)[^\n]*kubectl/i,
] as const;

const GENERIC_FAILURE_PATTERNS = [
  /error starting kubernetes/i,
  /failed to start (kubernetes|k3s)/i,
  /job for k3s\.service failed/i,
  /k3s\.service[^\n]*failed/i,
  /(kubernetes|k3s|kubectl)[\s\S]*(failed|failure|error|unreachable|unavailable|not running|refused|timed out|timeout)/i,
  /(failed|failure|error|unreachable|unavailable|refused|timed out|timeout)[\s\S]*(kubernetes|k3s|kubectl)/i,
  /cluster[- ]info/i,
] as const;

function matchesAny(patterns: readonly RegExp[], text: string): boolean {
  return patterns.some((pattern) => pattern.test(text));
}

/**
 * Classifies Colima/k3s failure output only when it is about Kubernetes.
 * Unrelated errors return null so the UI does not show Kubernetes guidance.
 */
export function classifyKubernetesFailure(text: string): KubernetesFailureKind | null {
  if (!KUBERNETES_FAILURE_CONTEXT.test(text)) return null;
  if (matchesAny(PORT_FAILURE_PATTERNS, text)) return 'port';
  if (matchesAny(MEMORY_FAILURE_PATTERNS, text)) return 'memory';
  if (matchesAny(MISSING_KUBECTL_PATTERNS, text)) return 'missing_kubectl';
  if (matchesAny(GENERIC_FAILURE_PATTERNS, text)) return 'generic';
  return null;
}

export function operationPhase(action: Operation, log: readonly string[]): string {
  switch (action) {
    case 'stop':
      return 'Stopping VM';
    case 'restart':
      return 'Restarting VM';
    case 'update':
      return 'Updating runtime';
    case 'prune':
      return 'Pruning caches';
    case 'delete':
      return 'Deleting profile';
    case 'start':
      break;
  }

  const text = log.join('\n').toLowerCase();
  if (text.includes('kubernetes')) return 'Configuring Kubernetes';
  if (text.includes('provision')) return 'Provisioning runtime';
  if (text.includes('download') || text.includes('fetch')) return 'Preparing VM image';
  if (text.includes('starting') || text.includes('boot')) return 'Starting VM';
  return 'Starting VM';
}

export function cancellationWarning(action: Operation): string {
  switch (action) {
    case 'start':
      return 'Cancelling a start can leave an incomplete VM. You may need to clean it up with colima delete.';
    case 'stop':
      return 'Cancelling a stop may leave the VM in an uncertain state.';
    case 'restart':
      return 'Cancelling a restart may leave the VM in an uncertain state.';
    case 'update':
      return 'Cancelling an update may leave the runtime partially updated.';
    case 'prune':
      return 'Cancelling a prune may leave the shared Colima cache partially removed.';
    case 'delete':
      return 'Cancelling a delete may leave the profile partially deleted and require manual cleanup.';
  }
}

const PATH_SOURCE_LABELS: Record<ColimaPathSource, string> = {
  colima_path: 'COLIMA_PATH override',
  path: 'PATH lookup',
  invalid_colima_path: 'COLIMA_PATH (invalid)',
  path_unavailable: 'PATH unavailable',
  not_found: 'Not found',
};

export function colimaPathSourceLabel(source: ColimaPathSource): string {
  return PATH_SOURCE_LABELS[source];
}

export function sanitizeDiagnosticText(text: string): string {
  return text
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/((?:api[_-]?key|token|secret|password|passwd)\s*[=:]\s*)\S+/gi, '$1[redacted]')
    .replace(/([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+):([^/\s@]+)@/gi, '$1[redacted]@')
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]+)\b/g, '[redacted]');
}

export function formatDiagnostics(diagnostics: ColimaDiagnostics | null, logLines: readonly string[]): string {
  if (!diagnostics) return 'Colima Manager diagnostics\nDiagnostics are not available.';

  const executable = diagnostics.executable;
  const lines = [
    `Colima Manager ${diagnostics.app_version}`,
    `Platform: ${diagnostics.platform}`,
    `Selected profile: ${diagnostics.selected_profile}`,
    `Colima executable: ${executable.path ?? 'not found'}`,
    `Executable source: ${colimaPathSourceLabel(executable.source)}`,
    `COLIMA_PATH: ${executable.colima_path_value ?? 'not set'}`,
    executable.error ? `Path error: ${executable.error}` : null,
    `Colima version: ${diagnostics.version ?? 'unavailable'}`,
    diagnostics.version_error ? `Version error: ${diagnostics.version_error}` : null,
    `Default profile: ${
      diagnostics.default_profile
        ? `${diagnostics.default_profile.name} — ${diagnostics.default_profile.status}`
        : 'not available'
    }`,
    diagnostics.profiles_error ? `Profile list error: ${diagnostics.profiles_error}` : null,
    '',
    'Recent operation log:',
    logLines.length > 0 ? logLines.join('\n') : '(none)',
  ];

  return sanitizeDiagnosticText(lines.filter((line): line is string => line !== null).join('\n'));
}
