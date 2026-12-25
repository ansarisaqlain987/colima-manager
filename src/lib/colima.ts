export interface ColimaStatus {
  active: boolean;
  container_runtime: string | null;
  cpu: number | null;
  memory: string | null;
  disk: string | null;
}

export interface ColimaStartArgs {
  profile?: string;
  cpu?: number;
  memory?: number;
  disk?: number;
  arch?: string;
  container_runtime?: string;
  mount_type?: string;
}

export type StatusState =
  { kind: 'loading' } | { kind: 'ready'; status: ColimaStatus } | { kind: 'unavailable'; message: string };

export type Operation = 'start' | 'stop';

export interface OperationOutputEvent {
  action: Operation;
  stream: 'stdout' | 'stderr';
  line: string;
}

export const ONBOARDING_STORAGE_KEY = 'colima-manager:welcome-dismissed';

export interface StartOptions {
  profile: string;
  cpu: string;
  memory: string;
  disk: string;
  arch: string;
  containerRuntime: string;
  mountType: string;
}

export const EMPTY_START_OPTIONS: StartOptions = {
  profile: '',
  cpu: '',
  memory: '',
  disk: '',
  arch: '',
  containerRuntime: '',
  mountType: '',
};

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function parseStartArgs(options: StartOptions): ColimaStartArgs | null {
  const args: ColimaStartArgs = {};

  const profile = options.profile.trim();
  if (profile) args.profile = profile;

  if (options.cpu.trim()) {
    const cpu = Number(options.cpu);
    if (!Number.isInteger(cpu) || cpu < 1) {
      throw new Error('CPU must be a whole number of at least 1.');
    }
    args.cpu = cpu;
  }

  if (options.memory.trim()) {
    const memory = Number(options.memory);
    if (!Number.isFinite(memory) || memory <= 0) {
      throw new Error('Memory must be a number greater than 0.');
    }
    args.memory = memory;
  }

  if (options.disk.trim()) {
    const disk = Number(options.disk);
    if (!Number.isInteger(disk) || disk < 1) {
      throw new Error('Disk must be a whole number of at least 1 GB.');
    }
    args.disk = disk;
  }

  if (options.arch) args.arch = options.arch;
  if (options.containerRuntime) args.container_runtime = options.containerRuntime;
  if (options.mountType) args.mount_type = options.mountType;

  return Object.keys(args).length > 0 ? args : null;
}
