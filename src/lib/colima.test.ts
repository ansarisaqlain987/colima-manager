import { describe, expect, expectTypeOf, it } from 'vitest';
import statusFixture from '../fixtures/colima-status.json';
import {
  EMPTY_START_OPTIONS,
  PROFILE_PRESETS,
  cancellationWarning,
  formatDiagnostics,
  formatStartCommandPreview,
  isColimaMissingError,
  operationPhase,
  parseGibLabel,
  parseStartArgs,
  sanitizeDiagnosticText,
  startOptionsFromProfile,
  validateProfileName,
  type ColimaDeleteArgs,
  type ColimaDiagnostics,
  type ColimaLifecycleArgs,
  type ColimaProfile,
  type ColimaStatus,
  type ColimaStopArgs,
  type StartOptions,
} from './colima';

function startOptions(overrides: Partial<StartOptions>): StartOptions {
  return { ...EMPTY_START_OPTIONS, ...overrides };
}

describe('shared status contract', () => {
  it('keeps ColimaStatus keys aligned with the shared fixture', () => {
    expectTypeOf<keyof ColimaStatus>().toEqualTypeOf<keyof typeof statusFixture>();

    const status: ColimaStatus = statusFixture;
    expect(Object.keys(status).sort()).toEqual(['active', 'container_runtime', 'cpu', 'disk', 'kubernetes', 'memory']);
    expect(status.kubernetes).toBe(false);
  });
});

describe('lifecycle argument contract', () => {
  it('supports stop force, lifecycle profile, and delete confirmation args', () => {
    const stop: ColimaStopArgs = { profile: 'dev', force: true };
    const lifecycle: ColimaLifecycleArgs = { profile: 'dev' };
    const deletion: ColimaDeleteArgs = { profile: 'dev', confirm_name: 'dev' };

    expect(stop.force).toBe(true);
    expect(lifecycle.profile).toBe('dev');
    expect(deletion.confirm_name).toBe('dev');
  });
});

describe('parseStartArgs', () => {
  it('returns null when every option is blank', () => {
    expect(parseStartArgs(EMPTY_START_OPTIONS)).toBeNull();
  });

  it('maps form values to backend argument names', () => {
    expect(
      parseStartArgs(
        startOptions({
          profile: ' dev ',
          cpu: '4',
          memory: '8',
          disk: '100',
          arch: 'aarch64',
          containerRuntime: 'docker',
          mountType: 'virtiofs',
        }),
      ),
    ).toEqual({
      profile: 'dev',
      cpu: 4,
      memory: 8,
      disk: 100,
      arch: 'aarch64',
      container_runtime: 'docker',
      mount_type: 'virtiofs',
    });
  });

  it('rejects invalid numeric values', () => {
    expect(() => parseStartArgs(startOptions({ cpu: '0' }))).toThrow('CPU');
    expect(() => parseStartArgs(startOptions({ memory: 'not-a-number' }))).toThrow('Memory');
    expect(() => parseStartArgs(startOptions({ disk: '1.5' }))).toThrow('Disk');
  });
});

describe('profile helpers', () => {
  const profile: ColimaProfile = {
    name: 'default',
    status: 'Stopped',
    active: false,
    arch: 'aarch64',
    cpu: 2,
    memory: '2 GB',
    disk: '100 GB',
    container_runtime: 'docker',
    kubernetes: null,
  };

  it('validates profile names consistently with the backend', () => {
    expect(validateProfileName('  dev  ')).toBeNull();
    expect(validateProfileName('   ')).toBe('Profile name is required.');
    expect(validateProfileName('-dev')).toContain("cannot start with '-'");
    expect(validateProfileName('a'.repeat(65))).toContain('at most 64');
    expect(validateProfileName('bad\u0007name')).toContain('control characters');
  });

  it('turns the profile list values into start-form defaults', () => {
    expect(startOptionsFromProfile(profile)).toEqual({
      ...EMPTY_START_OPTIONS,
      cpu: '2',
      memory: '2',
      disk: '100',
      arch: 'aarch64',
      containerRuntime: 'docker',
    });
    expect(parseGibLabel('512 MB')).toBeCloseTo(0.5);
    expect(parseGibLabel(null)).toBeNull();
  });

  it('offers the three agreed presets', () => {
    expect(PROFILE_PRESETS.map(({ name, cpu, memory }) => [name, cpu, memory])).toEqual([
      ['Lean', '2', '2'],
      ['Balanced', '4', '8'],
      ['Heavy', '6', '16'],
    ]);
  });

  it('formats an inspectable start command preview', () => {
    expect(
      formatStartCommandPreview({
        profile: 'dev',
        cpu: 4,
        memory: 8,
        disk: 100,
        arch: 'aarch64',
        container_runtime: 'docker',
        mount_type: 'virtiofs',
      }),
    ).toBe(
      'colima start --profile dev --cpus 4 --memory 8 --disk 100 --arch aarch64 --runtime docker --mount-type virtiofs',
    );
  });

  it('recognises missing CLI and bad COLIMA_PATH errors', () => {
    expect(isColimaMissingError('Colima executable not found in PATH.')).toBe(true);
    expect(isColimaMissingError('COLIMA_PATH is set but does not point to a valid executable')).toBe(true);
    expect(isColimaMissingError('permission denied')).toBe(false);
  });
});

describe('operation and diagnostics helpers', () => {
  it('derives a phase from operation output', () => {
    expect(operationPhase('start', [])).toBe('Starting VM');
    expect(operationPhase('start', ['Provisioning runtime'])).toBe('Provisioning runtime');
    expect(operationPhase('start', ['Downloading image'])).toBe('Preparing VM image');
    expect(operationPhase('stop', ['Stopping VM'])).toBe('Stopping VM');
    expect(operationPhase('restart', [])).toBe('Restarting VM');
    expect(operationPhase('update', [])).toBe('Updating runtime');
    expect(operationPhase('prune', [])).toBe('Pruning caches');
    expect(operationPhase('delete', [])).toBe('Deleting profile');
  });

  it('warns about cancellation for every operation', () => {
    expect(cancellationWarning('start')).toContain('incomplete VM');
    expect(cancellationWarning('stop')).toContain('uncertain state');
    expect(cancellationWarning('restart')).toContain('restart');
    expect(cancellationWarning('update')).toContain('partially updated');
    expect(cancellationWarning('prune')).toContain('shared Colima cache');
    expect(cancellationWarning('delete')).toContain('partially deleted');
  });

  it('redacts obvious secrets from copied diagnostics', () => {
    const sanitized = sanitizeDiagnosticText(
      [
        'Authorization: Bearer abc.def-ghi',
        'api_key=super-secret',
        'https://user:password@example.com/path',
        'source has ghp_123456789012345678901234567890123456',
      ].join('\n'),
    );

    expect(sanitized).not.toContain('abc.def-ghi');
    expect(sanitized).not.toContain('super-secret');
    expect(sanitized).not.toContain('user:password');
    expect(sanitized).not.toContain('ghp_1234567890');
    expect(sanitized).toContain('[redacted]');
  });

  it('builds a readable diagnostics report', () => {
    const diagnostics: ColimaDiagnostics = {
      app_version: '0.1.0',
      platform: 'macos (aarch64)',
      executable: {
        path: '/opt/homebrew/bin/colima',
        source: 'path',
        colima_path_value: 'token=path-secret',
        error: 'api_key=path-error-secret',
      },
      version: 'colima version 0.10.3',
      version_error: 'Authorization: Bearer version-secret',
      default_profile: {
        name: 'default',
        status: 'Stopped',
        active: false,
        arch: 'aarch64',
        cpu: 2,
        memory: '2 GB',
        disk: '100 GB',
        container_runtime: null,
        kubernetes: null,
      },
      profiles_error: 'secret=profile-secret',
      selected_profile: 'default',
    };

    const report = formatDiagnostics(diagnostics, ['token=secret-value']);
    expect(report).toContain('Colima executable: /opt/homebrew/bin/colima');
    expect(report).toContain('Executable source: PATH lookup');
    expect(report).toContain('Default profile: default — Stopped');
    expect(report).not.toContain('secret-value');
    expect(report).not.toContain('path-secret');
    expect(report).not.toContain('path-error-secret');
    expect(report).not.toContain('version-secret');
    expect(report).not.toContain('profile-secret');
    expect(report).toContain('[redacted]');
  });
});
