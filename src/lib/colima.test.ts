import { describe, expect, expectTypeOf, it } from 'vitest';
import statusFixture from '../fixtures/colima-status.json';
import { EMPTY_START_OPTIONS, parseStartArgs, type ColimaStatus, type StartOptions } from './colima';

function startOptions(overrides: Partial<StartOptions>): StartOptions {
  return { ...EMPTY_START_OPTIONS, ...overrides };
}

describe('shared status contract', () => {
  it('keeps ColimaStatus keys aligned with the shared fixture', () => {
    expectTypeOf<keyof ColimaStatus>().toEqualTypeOf<keyof typeof statusFixture>();

    const status: ColimaStatus = statusFixture;
    expect(Object.keys(status).sort()).toEqual(['active', 'container_runtime', 'cpu', 'disk', 'memory']);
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
