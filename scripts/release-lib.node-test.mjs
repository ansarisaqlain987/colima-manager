import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  REQUIRED_RELEASE_RULE_TYPES,
  REPOSITORY,
  buildLatestJson,
  compareSemver,
  evaluatePromotionGate,
  evaluateReleaseSource,
  evaluateUpdaterSigningPreflight,
  evaluateVersionOrder,
  extractChangelogNotes,
  extractPackageVersion,
  extractTauriVersion,
  flattenSlurpedPages,
  formatReleasePlan,
  highestPublishedVersion,
  inspectReleaseConflicts,
  isFullCommitSha,
  nodeArchToTauriArch,
  parseCargoPackageVersion,
  parseSemver,
  redactSecrets,
  releaseAssetNames,
  releaseAssetUrl,
  releaseTagForVersion,
  resolveAppVersion,
  resolveReleaseTarget,
  serializeLatestJson,
  updaterSigningKeySetting,
  withoutAppleSigningEnvironment,
} from './release-lib.mjs';

const HEAD = '0123456789abcdef0123456789abcdef01234567';
const OTHER = 'fedcba9876543210fedcba9876543210fedcba98';
const TREE = '1111111111111111111111111111111111111111';
const OTHER_TREE = '2222222222222222222222222222222222222222';
const CHECK_NAME = 'release-promotion-source';
const ACTIONS_APP_ID = 15368;
const RULESET_ID = 42;

const CHECK_RULE = {
  type: 'required_status_checks',
  parameters: {
    required_status_checks: [{ context: CHECK_NAME, integration_id: ACTIONS_APP_ID }],
  },
};

const PULL_REQUEST_RULE = {
  type: 'pull_request',
  parameters: {
    allowed_merge_methods: ['merge'],
    dismiss_stale_reviews_on_push: false,
    require_code_owner_review: false,
    require_extra_approval_for_unattributed_changes: true,
    require_last_push_approval: false,
    required_approving_review_count: 0,
    required_review_thread_resolution: false,
    required_reviewers: [],
  },
};

const RULE_BY_TYPE = {
  required_status_checks: CHECK_RULE,
  pull_request: PULL_REQUEST_RULE,
};

const validRules = REQUIRED_RELEASE_RULE_TYPES.map((type) => ({
  ...(RULE_BY_TYPE[type] ?? { type }),
  ruleset_id: RULESET_ID,
}));

const validRuleset = {
  id: RULESET_ID,
  name: 'Release branch protection',
  target: 'branch',
  enforcement: 'active',
  bypass_actors: [],
  rules: REQUIRED_RELEASE_RULE_TYPES.map((type) => RULE_BY_TYPE[type] ?? { type }),
};

const baseSource = {
  ciSet: false,
  branch: 'release',
  worktreeStatus: '',
  repository: REPOSITORY,
  headSha: HEAD,
  mainSha: HEAD,
  releaseSha: HEAD,
  headTreeSha: TREE,
  mainTreeSha: TREE,
  releaseTreeSha: TREE,
};

test('parseSemver accepts SemVer and rejects malformed versions', () => {
  assert.deepEqual(parseSemver('1.2.3-alpha.1+build.5'), {
    raw: '1.2.3-alpha.1+build.5',
    major: 1,
    minor: 2,
    patch: 3,
    prerelease: ['alpha', '1'],
    build: ['build', '5'],
  });
  assert.equal(parseSemver('0.2.0').prerelease.length, 0);
  assert.equal(parseSemver('1.2'), null);
  assert.equal(parseSemver('v1.2.3'), null);
  assert.equal(parseSemver('01.2.3'), null);
  assert.equal(parseSemver(null), null);
});

test('compareSemver follows SemVer precedence and ignores build metadata', () => {
  assert.equal(compareSemver('0.1.0', '0.2.0'), -1);
  assert.equal(compareSemver('0.10.0', '0.9.0'), 1);
  assert.equal(compareSemver('1.2.3', '1.2.3'), 0);
  assert.equal(compareSemver('1.0.0-alpha', '1.0.0'), -1);
  assert.equal(compareSemver('1.0.0-alpha.1', '1.0.0-alpha.beta'), -1);
  assert.equal(compareSemver('1.0.0-beta.2', '1.0.0-beta.11'), -1);
  assert.equal(compareSemver('1.0.0+build.1', '1.0.0+build.2'), 0);
  assert.throws(() => compareSemver('1.2', '1.2.3'), /invalid SemVer/i);
});

test('resolveAppVersion requires valid, identical versions in all three sources', () => {
  assert.equal(resolveAppVersion({ packageVersion: '0.2.0', tauriVersion: '0.2.0', cargoVersion: '0.2.0' }), '0.2.0');
  assert.throws(
    () => resolveAppVersion({ packageVersion: '0.2.0', tauriVersion: '0.3.0', cargoVersion: '0.2.0' }),
    /App version mismatch: .*tauri\.conf\.json=0\.3\.0/,
  );
  assert.throws(
    () => resolveAppVersion({ packageVersion: '0.2', tauriVersion: '0.2', cargoVersion: '0.2' }),
    /not valid SemVer/,
  );
});

test('version readers select app versions only', () => {
  assert.equal(extractPackageVersion('{"name":"colima-manager","version":"0.2.0"}'), '0.2.0');
  assert.equal(extractTauriVersion('{"productName":"Colima Manager","version":"0.2.0"}'), '0.2.0');
  assert.throws(() => extractPackageVersion('{"name":"missing-version"}'), /non-empty string "version"/);

  const cargo = [
    '[package]',
    'name = "colima-manager"',
    'version = "0.2.0" # app version',
    '',
    '[dependencies]',
    'tauri = { version = "2" }',
    'other = { version = "9.9.9" }',
    '',
    '[package.metadata.example]',
    'version = "7.7.7"',
  ].join('\n');
  assert.equal(parseCargoPackageVersion(cargo), '0.2.0');
  assert.throws(
    () => parseCargoPackageVersion('[dependencies]\nversion = "9.9.9"\n'),
    /Could not find \[package\]\.version/,
  );
});

test('extractChangelogNotes returns the matching section without its heading', () => {
  const changelog = [
    '# Changelog',
    '',
    '## [Unreleased]',
    '',
    '### Added',
    '- New work.',
    '',
    '## [0.2.0] - 2026-12-26',
    '',
    '### Added',
    '- Signed updates.',
    '',
    '### Fixed',
    '- A bug.',
    '',
    '## [0.1.0] - 2026-07-10',
    '',
    'Initial release.',
  ].join('\n');

  assert.equal(extractChangelogNotes(changelog, '0.2.0'), '### Added\n- Signed updates.\n\n### Fixed\n- A bug.');
  assert.equal(extractChangelogNotes(changelog, '0.1.0'), 'Initial release.');
  assert.equal(extractChangelogNotes(changelog, 'Unreleased'), '### Added\n- New work.');
  assert.throws(() => extractChangelogNotes(changelog, '0.3.0'), /no "## \[0\.3\.0\]" section/);
  assert.throws(
    () => extractChangelogNotes('## [0.2.0]\n\n## [0.1.0]\nInitial release.', '0.2.0'),
    /section "## \[0\.2\.0\]" is empty/,
  );
  assert.throws(
    () => extractChangelogNotes('## [0.2.0]\nOne\n## [0.2.0]\nTwo', '0.2.0'),
    /multiple "## \[0\.2\.0\]" sections/,
  );
});

test('architecture and asset naming helpers map Node names to Tauri names', () => {
  assert.equal(nodeArchToTauriArch('arm64'), 'aarch64');
  assert.equal(nodeArchToTauriArch('x64'), 'x86_64');
  assert.throws(() => nodeArchToTauriArch('ia32'), /Unsupported Node architecture/);
  assert.equal(releaseTagForVersion('0.2.0'), '0.2.0');
  assert.throws(() => releaseTagForVersion('v0.2.0'), /not a valid SemVer/);
  assert.deepEqual(releaseAssetNames('0.2.0', 'aarch64'), {
    dmg: 'Colima.Manager_0.2.0_aarch64.dmg',
    updater: 'Colima.Manager_0.2.0_aarch64.app.tar.gz',
    updaterSignature: 'Colima.Manager_0.2.0_aarch64.app.tar.gz.sig',
    manifest: 'latest.json',
  });
  const names = releaseAssetNames('0.2.0', 'x86_64');
  assert.ok(Object.values(names).every((name) => !name.includes(' ')));
  assert.equal(
    releaseAssetUrl({ tag: '0.2.0', asset: names.updater }),
    'https://github.com/ansarisaqlain987/colima-manager/releases/download/0.2.0/Colima.Manager_0.2.0_x86_64.app.tar.gz',
  );
  assert.equal(isFullCommitSha(HEAD), true);
  assert.equal(isFullCommitSha('abc123'), false);
});

test('buildLatestJson emits both macOS platform keys with the same signature and archive URL', () => {
  const manifest = buildLatestJson({
    version: '0.2.0',
    notes: '  ### Added\n\n- Signed updates.  ',
    pubDate: '2026-12-26T12:34:56.000Z',
    arch: 'aarch64',
    signature: '  c2lnbmF0dXJlCg==\n',
    tag: '0.2.0',
  });

  assert.deepEqual(Object.keys(manifest), ['version', 'notes', 'pub_date', 'platforms']);
  assert.deepEqual(Object.keys(manifest.platforms), ['darwin-aarch64', 'darwin-aarch64-app']);
  assert.equal(manifest.version, '0.2.0');
  assert.equal(manifest.notes, '### Added\n\n- Signed updates.');
  assert.equal(manifest.pub_date, '2026-12-26T12:34:56.000Z');

  const expectedUrl =
    'https://github.com/ansarisaqlain987/colima-manager/releases/download/0.2.0/Colima.Manager_0.2.0_aarch64.app.tar.gz';
  for (const key of ['darwin-aarch64', 'darwin-aarch64-app']) {
    assert.deepEqual(manifest.platforms[key], { signature: 'c2lnbmF0dXJlCg==', url: expectedUrl });
  }
  assert.equal(manifest.platforms['darwin-aarch64'].signature, manifest.platforms['darwin-aarch64-app'].signature);

  const serialized = serializeLatestJson(manifest);
  assert.ok(serialized.endsWith('\n'));
  assert.deepEqual(JSON.parse(serialized), manifest);
  assert.ok(serialized.includes('"pub_date": "2026-12-26T12:34:56.000Z"'));
});

test('buildLatestJson supports x86_64 and rejects incomplete release data', () => {
  const manifest = buildLatestJson({
    version: '0.2.0',
    notes: 'Notes',
    pubDate: '2026-12-26T12:34:56Z',
    arch: 'x86_64',
    signature: 'sig',
  });
  assert.deepEqual(Object.keys(manifest.platforms), ['darwin-x86_64', 'darwin-x86_64-app']);
  assert.ok(
    manifest.platforms['darwin-x86_64'].url.endsWith('/releases/download/0.2.0/Colima.Manager_0.2.0_x86_64.app.tar.gz'),
  );

  assert.throws(
    () =>
      buildLatestJson({
        version: '0.2.0',
        notes: '  ',
        pubDate: '2026-12-26T12:34:56Z',
        arch: 'aarch64',
        signature: 'sig',
      }),
    /Release notes are empty/,
  );
  assert.throws(
    () =>
      buildLatestJson({
        version: '0.2.0',
        notes: 'Notes',
        pubDate: '2026-12-26T12:34:56Z',
        arch: 'aarch64',
        signature: ' ',
      }),
    /signature \(\.sig\) is empty/,
  );
  assert.throws(
    () =>
      buildLatestJson({ version: '0.2.0', notes: 'Notes', pubDate: '2026-12-26', arch: 'aarch64', signature: 'sig' }),
    /RFC 3339/,
  );
  assert.throws(
    () =>
      buildLatestJson({
        version: '0.2.0',
        notes: 'Notes',
        pubDate: '2026-12-26T12:34:56Z',
        arch: 'arm64',
        signature: 'sig',
      }),
    /Unsupported Tauri architecture/,
  );
});

test('highestPublishedVersion ignores drafts and finds the highest published SemVer', () => {
  const releases = [
    { tag_name: '0.1.0', draft: false },
    { tag_name: '0.2.0', draft: false },
    { tag_name: '0.10.0', draft: true },
    { tag_name: '0.9.0', draft: false },
  ];
  assert.equal(highestPublishedVersion(releases), '0.9.0');
  assert.equal(highestPublishedVersion([{ tag_name: '0.1.0', draft: true }]), null);
  assert.equal(highestPublishedVersion([{ tag_name: 'v0.1.0', draft: false }]), '0.1.0');
  assert.throws(
    () => highestPublishedVersion([{ tag_name: 'nightly', draft: false }]),
    /Published release tag "nightly" is not valid SemVer/,
  );
});

test('evaluateVersionOrder requires a version newer than the highest published release', () => {
  const releases = [
    { tag_name: '0.1.0', draft: false },
    { tag_name: '0.2.0', draft: false },
  ];
  assert.equal(evaluateVersionOrder({ version: '0.3.0', releases }).ok, true);
  assert.equal(evaluateVersionOrder({ version: '0.3.0', releases: [] }).ok, true);
  const same = evaluateVersionOrder({ version: '0.2.0', releases });
  assert.equal(same.ok, false);
  assert.equal(same.latestPublished, '0.2.0');
  assert.match(same.problems.join('\n'), /must be greater than the highest published release \(0\.2\.0\)/);
  assert.equal(evaluateVersionOrder({ version: '0.1.0', releases }).ok, false);
  assert.equal(evaluateVersionOrder({ version: '0.2', releases }).ok, false);
});

test('evaluateReleaseSource accepts a clean release checkout whose tree matches origin/main', () => {
  assert.deepEqual(evaluateReleaseSource(baseSource), { ok: true, problems: [] });

  const ci = evaluateReleaseSource({ ...baseSource, ciSet: true });
  assert.equal(ci.ok, false);
  assert.match(ci.problems.join('\n'), /CI is set/);

  const branch = evaluateReleaseSource({ ...baseSource, branch: 'main' });
  assert.equal(branch.ok, false);
  assert.match(branch.problems.join('\n'), /may only run from "release"/);

  const dirty = evaluateReleaseSource({ ...baseSource, worktreeStatus: ' M package.json\n' });
  assert.equal(dirty.ok, false);
  assert.match(dirty.problems.join('\n'), /worktree is dirty/);

  const repo = evaluateReleaseSource({ ...baseSource, repository: 'someone/else' });
  assert.equal(repo.ok, false);
  assert.match(repo.problems.join('\n'), /pinned to ansarisaqlain987\/colima-manager/);
});

test('evaluateReleaseSource allows merge-commit SHAs to differ when release and main trees match', () => {
  const diverged = evaluateReleaseSource({
    ...baseSource,
    mainSha: HEAD,
    headSha: OTHER,
    releaseSha: OTHER,
  });
  assert.deepEqual(diverged, { ok: true, problems: [] });
});

test('evaluateReleaseSource rejects release content drift from main with promotion guidance', () => {
  for (const override of [{ mainTreeSha: OTHER_TREE }, { headTreeSha: OTHER_TREE }, { releaseTreeSha: OTHER_TREE }]) {
    const result = evaluateReleaseSource({ ...baseSource, ...override });
    assert.equal(result.ok, false);
    const text = result.problems.join('\n');
    assert.match(text, /release content differs from main/);
    assert.match(text, /Promote via a main→release PR merged with a merge commit/);
  }
});

test('evaluateReleaseSource rejects local HEAD drift and missing commit or tree SHAs', () => {
  const staleHead = evaluateReleaseSource({ ...baseSource, headSha: OTHER });
  assert.equal(staleHead.ok, false);
  assert.match(staleHead.problems.join('\n'), /Local HEAD .* is not origin\/release/);
  assert.match(staleHead.problems.join('\n'), /main→release PR merged with a merge commit/);

  const staleRelease = evaluateReleaseSource({ ...baseSource, releaseSha: OTHER });
  assert.equal(staleRelease.ok, false);
  assert.match(staleRelease.problems.join('\n'), /Local HEAD .* is not origin\/release/);

  const missingSha = evaluateReleaseSource({ ...baseSource, headSha: 'not-a-sha' });
  assert.equal(missingSha.ok, false);
  assert.match(missingSha.problems.join('\n'), /Could not determine the full local HEAD commit SHA/);

  const missingTree = evaluateReleaseSource({ ...baseSource, mainTreeSha: undefined });
  assert.equal(missingTree.ok, false);
  assert.match(missingTree.problems.join('\n'), /Could not determine the full origin\/main tree SHA/);
});

test('evaluatePromotionGate accepts a complete PR-gated ruleset', () => {
  const result = evaluatePromotionGate({ rules: validRules, rulesets: [validRuleset] });
  assert.equal(result.ok, true);
  assert.deepEqual(result.problems, []);
});

test('evaluatePromotionGate fails clearly when the ruleset is missing or misconfigured', () => {
  const noRuleset = evaluatePromotionGate({ rules: [] });
  assert.equal(noRuleset.ok, false);
  assert.match(noRuleset.problems.join('\n'), /not protected by a ruleset that requires/);
  assert.match(noRuleset.problems.join('\n'), /Apply the PR-gated content-mirror ruleset template/);
  assert.match(noRuleset.problems.join('\n'), /integration_id 15368/);

  const wrongIntegration = evaluatePromotionGate({
    rules: validRules.map((rule) =>
      rule.type === 'required_status_checks'
        ? {
            ...rule,
            parameters: { required_status_checks: [{ context: CHECK_NAME, integration_id: 999 }] },
          }
        : rule,
    ),
    rulesets: [validRuleset],
  });
  assert.equal(wrongIntegration.ok, false);
  assert.match(wrongIntegration.problems.join('\n'), /integration_id 999; expected 15368/);
});

test('evaluatePromotionGate requires every template rule type and reports missing protections', () => {
  for (const type of REQUIRED_RELEASE_RULE_TYPES) {
    const result = evaluatePromotionGate({
      rules: validRules.filter((rule) => rule.type !== type),
      rulesets: [{ ...validRuleset, rules: validRuleset.rules.filter((rule) => rule.type !== type) }],
    });
    assert.equal(result.ok, false, `missing ${type} must fail`);
    const text = result.problems.join('\n');
    if (type === 'required_status_checks') {
      assert.match(text, /not protected by a ruleset that requires/);
    } else {
      assert.match(text, new RegExp(`missing the "${type}" protection`));
    }
  }

  const onlyCheckRule = evaluatePromotionGate({
    rules: [validRules.find((rule) => rule.type === 'required_status_checks')],
    rulesets: [validRuleset],
  });
  assert.equal(onlyCheckRule.ok, false);
  const text = onlyCheckRule.problems.join('\n');
  for (const type of ['deletion', 'non_fast_forward', 'required_signatures', 'pull_request']) {
    assert.match(text, new RegExp(`missing the "${type}" protection`));
  }
});

test('evaluatePromotionGate rejects remaining required_linear_history protection', () => {
  const result = evaluatePromotionGate({
    rules: [...validRules, { type: 'required_linear_history', ruleset_id: RULESET_ID }],
    rulesets: [{ ...validRuleset, rules: [...validRuleset.rules, { type: 'required_linear_history' }] }],
  });
  assert.equal(result.ok, false);
  assert.match(result.problems.join('\n'), /still require linear history/);
  assert.match(result.problems.join('\n'), /remove required_linear_history/);
});

test('evaluatePromotionGate requires active enforcement and no bypass actors from the rulesets API', () => {
  const evaluate = (ruleset) =>
    evaluatePromotionGate({
      rules: validRules,
      rulesets: [ruleset],
    });

  const evaluateMode = evaluate({ ...validRuleset, enforcement: 'evaluate' });
  assert.equal(evaluateMode.ok, false);
  assert.match(evaluateMode.problems.join('\n'), /enforcement "evaluate"; the template requires enforcement "active"/);

  const disabled = evaluate({ ...validRuleset, enforcement: 'disabled' });
  assert.equal(disabled.ok, false);
  assert.match(disabled.problems.join('\n'), /enforcement "disabled"/);

  const bypass = evaluate({
    ...validRuleset,
    bypass_actors: [{ actor_id: 1, actor_type: 'RepositoryRole', bypass_mode: 'always' }],
  });
  assert.equal(bypass.ok, false);
  assert.match(bypass.problems.join('\n'), /1 bypass actor\(s\)/);
  assert.match(bypass.problems.join('\n'), /bypass_actors to be empty/);

  const malformedBypass = evaluate({ ...validRuleset, bypass_actors: null });
  assert.equal(malformedBypass.ok, false);
  assert.match(malformedBypass.problems.join('\n'), /does not report bypass_actors as an array/);
});

test('evaluatePromotionGate fails closed when effective rules lack verifiable ruleset metadata', () => {
  const missingRuleset = evaluatePromotionGate({
    rules: validRules,
    rulesets: [],
  });
  assert.equal(missingRuleset.ok, false);
  assert.match(missingRuleset.problems.join('\n'), /Could not load ruleset id 42/);

  const missingId = evaluatePromotionGate({
    rules: validRules.map(({ ruleset_id: _rulesetId, ...rule }) => rule),
    rulesets: [validRuleset],
  });
  assert.equal(missingId.ok, false);
  assert.match(missingId.problems.join('\n'), /does not report its source ruleset_id/);

  const inconsistent = evaluatePromotionGate({
    rules: validRules,
    rulesets: [{ ...validRuleset, rules: validRuleset.rules.filter((rule) => rule.type !== 'deletion') }],
  });
  assert.equal(inconsistent.ok, false);
  assert.match(inconsistent.problems.join('\n'), /do not contain the "deletion" rule/);
});

test('evaluatePromotionGate rejects missing or non-merge-only pull_request protection', () => {
  const missingRule = evaluatePromotionGate({
    rules: validRules.filter((rule) => rule.type !== 'pull_request'),
    rulesets: [{ ...validRuleset, rules: validRuleset.rules.filter((rule) => rule.type !== 'pull_request') }],
  });
  assert.equal(missingRule.ok, false);
  assert.match(missingRule.problems.join('\n'), /missing the "pull_request" protection/);

  const evaluateWithMethods = (methods) => {
    const parameters = { ...PULL_REQUEST_RULE.parameters };
    if (methods === undefined) delete parameters.allowed_merge_methods;
    else parameters.allowed_merge_methods = methods;
    return evaluatePromotionGate({
      rules: validRules.map((rule) => (rule.type === 'pull_request' ? { ...rule, parameters } : rule)),
      rulesets: [validRuleset],
    });
  };

  for (const methods of [undefined, null, 'merge', [], ['squash'], ['merge', 'squash'], ['merge', 'merge']]) {
    const result = evaluateWithMethods(methods);
    assert.equal(result.ok, false, `allowed_merge_methods ${JSON.stringify(methods)} must fail`);
    const text = result.problems.join('\n');
    assert.match(text, /allowed_merge_methods/);
    assert.match(text, /merge commits only/);
  }
});

test('evaluatePromotionGate validates merge-only pull_request details from the rulesets API', () => {
  const result = evaluatePromotionGate({
    rules: validRules,
    rulesets: [
      {
        ...validRuleset,
        rules: validRuleset.rules.map((rule) =>
          rule.type === 'pull_request'
            ? {
                ...rule,
                parameters: { ...PULL_REQUEST_RULE.parameters, allowed_merge_methods: ['squash'] },
              }
            : rule,
        ),
      },
    ],
  });
  assert.equal(result.ok, false);
  assert.match(result.problems.join('\n'), /ruleset "Release branch protection" \(id 42\)/);
  assert.match(result.problems.join('\n'), /allowed_merge_methods/);
});

test('evaluateUpdaterSigningPreflight needs only the updater key, never Apple credentials', () => {
  const ok = evaluateUpdaterSigningPreflight({
    env: {},
    homeDir: '/Users/example',
    inspectDefaultKey: () => ({ isFile: true, size: 348, readError: null }),
  });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.problems, []);
  assert.deepEqual(ok.updaterKey, {
    key: '/Users/example/.tauri/colima-manager.key',
    source: 'default',
  });

  const envKey = evaluateUpdaterSigningPreflight({
    env: { TAURI_SIGNING_PRIVATE_KEY: 'key-material' },
    homeDir: '/Users/example',
    inspectDefaultKey: () => {
      throw new Error('the default key must not be inspected when the environment supplies the key');
    },
  });
  assert.equal(envKey.ok, true);
  assert.equal(envKey.updaterKey.source, 'environment');

  const missing = evaluateUpdaterSigningPreflight({
    env: {},
    homeDir: '/Users/example',
    inspectDefaultKey: () => ({ isFile: false }),
  });
  assert.equal(missing.ok, false);
  assert.match(missing.problems.join('\n'), /default updater signing key was not found/);

  const empty = evaluateUpdaterSigningPreflight({
    env: {},
    homeDir: '/Users/example',
    inspectDefaultKey: () => ({ isFile: true, size: 0 }),
  });
  assert.equal(empty.ok, false);
  assert.match(empty.problems.join('\n'), /is empty/);

  const unreadable = evaluateUpdaterSigningPreflight({
    env: {},
    homeDir: '/Users/example',
    inspectDefaultKey: () => ({ isFile: true, size: 10, readError: 'EACCES' }),
  });
  assert.equal(unreadable.ok, false);
  assert.match(unreadable.problems.join('\n'), /not readable: EACCES/);
});

test('withoutAppleSigningEnvironment strips inherited Apple signing variables', () => {
  const env = {
    PATH: '/usr/bin',
    APPLE_SIGNING_IDENTITY: 'Developer ID Application: Example',
    APPLE_CERTIFICATE: 'certificate-data',
    APPLE_CERTIFICATE_PASSWORD: 'password',
    APPLE_ID: 'person@example.com',
    APPLE_PASSWORD: 'app-specific-password',
    APPLE_TEAM_ID: 'TEAMID',
    APPLE_API_KEY: 'KEYID12345',
    APPLE_API_ISSUER: 'issuer-uuid',
    APPLE_API_KEY_PATH: '/tmp/AuthKey.p8',
    TAURI_SIGNING_PRIVATE_KEY: 'updater-key',
  };

  assert.deepEqual(withoutAppleSigningEnvironment(env), {
    PATH: '/usr/bin',
    TAURI_SIGNING_PRIVATE_KEY: 'updater-key',
  });
  assert.deepEqual(withoutAppleSigningEnvironment({}), {});
});

test('formatReleasePlan describes an unsigned GitHub Release and warns about Gatekeeper', () => {
  const lines = formatReleasePlan({
    repository: REPOSITORY,
    headSha: HEAD,
    version: '0.2.0',
    latestPublished: '0.1.0',
    nodeArch: 'arm64',
    arch: 'aarch64',
    notes: 'Notes',
    updaterKey: { key: '/Users/example/.tauri/colima-manager.key', source: 'default' },
    names: releaseAssetNames('0.2.0', 'aarch64'),
  });
  const text = lines.join('\n');

  assert.match(text, /Colima Manager release preflight/);
  assert.match(text, /source:       release at 0123456789abcdef/);
  assert.match(text, /clean; equals origin\/release; content\/tree matches origin\/main; SHAs may differ/);
  assert.ok(!text.includes('equals origin/main'));
  assert.ok(!text.includes('exact fast-forward mirror'));
  assert.ok(!text.includes('succeeded on HEAD'));
  assert.match(
    text,
    /promotion:    active release ruleset requires a main→release PR and the release-promotion-source check; merge commits only/,
  );
  assert.match(
    text,
    /ruleset:      active release-branch protections verified \(merge-only pull_request, required check from GitHub Actions\); no bypass actors/,
  );
  assert.match(text, /distribution: GitHub Releases only; no App Store, TestFlight/);
  assert.match(text, /app signing:  unsigned or Tauri default ad-hoc/);
  assert.match(text, /Gatekeeper may warn or block/);
  assert.match(text, /TAURI_SIGNING_PRIVATE_KEY|default passwordless key/);
  assert.ok(text.includes('Colima.Manager_0.2.0_aarch64.dmg'));
  assert.ok(!text.includes('notarized'));
  assert.ok(!text.includes('Developer ID Application'));
});

test('redactSecrets replaces supplied values in failure text', () => {
  assert.equal(redactSecrets('token=abc123 path=/tmp/abc123', ['abc123']), 'token=[REDACTED] path=/tmp/[REDACTED]');
  assert.equal(redactSecrets('value=abc123', ['abc123', 'abc']), 'value=[REDACTED]');
});

test('release tooling has no Apple signing or notarization requirements', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const sources = ['./release-macos.mjs', './release-lib.mjs'].map((name) =>
    fs.readFileSync(new URL(name, import.meta.url), 'utf8'),
  );
  for (const source of sources) {
    for (const token of [
      'APPLE_SIGNING_IDENTITY',
      'APPLE_ID',
      'APPLE_PASSWORD',
      'APPLE_TEAM_ID',
      'APPLE_API_KEY',
      'APPLE_API_ISSUER',
      'APPLE_API_KEY_PATH',
      'notarytool',
      'stapler',
      'spctl',
      'Developer ID Application',
    ]) {
      assert.ok(!source.includes(token), `release tooling must not reference ${token}`);
    }
  }

  const env = { ...process.env };
  for (const name of Object.keys(env)) {
    if (name.startsWith('APPLE_')) delete env[name];
  }
  const result = spawnSync(process.execPath, ['scripts/release-macos.mjs', '--help'], {
    cwd: root,
    env,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /unsigned/i);
  assert.match(result.stdout, /Gatekeeper may warn or block/);
  assert.match(result.stdout, /TAURI_SIGNING_PRIVATE_KEY/);
  assert.ok(!/notarytool|stapler|spctl|APPLE_SIGNING_IDENTITY/.test(result.stdout));
});

test('updaterSigningKeySetting defaults to the passwordless local key path', () => {
  assert.deepEqual(updaterSigningKeySetting({}, '/Users/example'), {
    key: '/Users/example/.tauri/colima-manager.key',
    source: 'default',
  });
  assert.deepEqual(updaterSigningKeySetting({ TAURI_SIGNING_PRIVATE_KEY: 'key-material' }, '/Users/example'), {
    key: 'key-material',
    source: 'environment',
  });
  assert.deepEqual(updaterSigningKeySetting({ TAURI_SIGNING_PRIVATE_KEY: '  ' }, '/Users/example'), {
    key: '/Users/example/.tauri/colima-manager.key',
    source: 'default',
  });
});

const tagOnly = (tags) => async (tag) => (Object.hasOwn(tags, tag) ? tags[tag] : null);
const commitishOnly = (commitishes) => async (ref) => {
  if (!Object.hasOwn(commitishes, ref)) throw new Error(`unknown ref ${ref}`);
  return commitishes[ref];
};

test('inspectReleaseConflicts resolves published releases by tag, not target_commitish text', async () => {
  const result = await inspectReleaseConflicts({
    headSha: HEAD,
    intendedTag: '0.2.0',
    releases: [
      {
        id: 1,
        tag_name: '0.1.0',
        draft: false,
        target_commitish: 'main',
        html_url: 'https://github.com/ansarisaqlain987/colima-manager/releases/tag/0.1.0',
      },
    ],
    resolveTagCommit: tagOnly({ '0.1.0': HEAD }),
    resolveCommitish: commitishOnly({}),
  });
  assert.equal(result.ok, false);
  assert.match(result.problems.join('\n'), /Published release "0\.1\.0" already targets HEAD/);
  assert.equal(result.resolved[0].source, 'tag 0.1.0');
  assert.equal(result.resolved[0].sha, HEAD);
});

test('inspectReleaseConflicts refuses a draft targeting HEAD without there being a tag yet', async () => {
  const releases = [
    {
      id: 2,
      tag_name: '0.2.0',
      draft: true,
      target_commitish: HEAD,
      html_url: 'https://github.com/ansarisaqlain987/colima-manager/releases/edit/untagged-2',
    },
  ];
  const result = await inspectReleaseConflicts({
    headSha: HEAD,
    intendedTag: '0.3.0',
    releases,
    resolveTagCommit: tagOnly({}),
    resolveCommitish: commitishOnly({ [HEAD]: HEAD }),
  });
  assert.equal(result.ok, false);
  const text = result.problems.join('\n');
  assert.match(text, /A draft release "0\.2\.0" already targets HEAD/);
  assert.match(text, /will not delete, overwrite, or publish it/);
  assert.match(text, /inspect or update that draft manually/i);
});

test('inspectReleaseConflicts resolves a draft that only has a moving ref', async () => {
  const result = await inspectReleaseConflicts({
    headSha: HEAD,
    intendedTag: '0.3.0',
    releases: [{ id: 3, tag_name: '0.2.0', draft: true, target_commitish: 'main' }],
    resolveTagCommit: tagOnly({}),
    resolveCommitish: commitishOnly({ main: HEAD }),
  });
  assert.equal(result.ok, false);
  assert.match(result.problems.join('\n'), /A draft release "0\.2\.0" already targets HEAD/);
});

test('inspectReleaseConflicts allows another release and another draft at a different commit', async () => {
  const result = await inspectReleaseConflicts({
    headSha: HEAD,
    intendedTag: '0.3.0',
    releases: [
      { id: 1, tag_name: '0.1.0', draft: false, target_commitish: 'main' },
      { id: 2, tag_name: '0.2.0', draft: true, target_commitish: 'main' },
    ],
    resolveTagCommit: tagOnly({ '0.1.0': OTHER }),
    resolveCommitish: commitishOnly({ main: OTHER }),
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.problems, []);
  assert.equal(result.resolved.length, 2);
});

test('inspectReleaseConflicts refuses any repository tag pointing at HEAD', async () => {
  const result = await inspectReleaseConflicts({
    headSha: HEAD,
    intendedTag: '0.3.0',
    releases: [],
    tags: [
      { name: '0.2.0', sha: HEAD },
      { name: '0.1.0', sha: OTHER },
    ],
    resolveTagCommit: tagOnly({}),
    resolveCommitish: commitishOnly({}),
  });
  assert.equal(result.ok, false);
  const text = result.problems.join('\n');
  assert.match(text, /Git tag "0\.2\.0" already points at HEAD/);
  assert.ok(!text.includes('"0.1.0" already points at HEAD'));
  assert.deepEqual(result.resolvedTags, [
    { name: '0.2.0', sha: HEAD },
    { name: '0.1.0', sha: OTHER },
  ]);
});

test('inspectReleaseConflicts allows tags at other commits and ignores the tag it just created', async () => {
  const tags = [
    { name: '0.1.0', sha: OTHER },
    { name: '0.2.0', sha: HEAD },
  ];
  const otherCommits = await inspectReleaseConflicts({
    headSha: HEAD,
    intendedTag: '0.3.0',
    releases: [],
    tags: [tags[0]],
    resolveTagCommit: tagOnly({}),
    resolveCommitish: commitishOnly({}),
  });
  assert.equal(otherCommits.ok, true);

  const ignoredCreatedTag = await inspectReleaseConflicts({
    headSha: HEAD,
    intendedTag: null,
    releases: [],
    tags,
    ignoreTagNames: ['0.2.0'],
    resolveTagCommit: tagOnly({}),
    resolveCommitish: commitishOnly({}),
  });
  assert.equal(ignoredCreatedTag.ok, true);
  assert.deepEqual(ignoredCreatedTag.problems, []);
});

test('inspectReleaseConflicts fails closed for malformed repository tag entries', async () => {
  const invalidSha = await inspectReleaseConflicts({
    headSha: HEAD,
    intendedTag: null,
    releases: [],
    tags: [{ name: '0.2.0', sha: 'abc123' }],
    resolveTagCommit: tagOnly({}),
    resolveCommitish: commitishOnly({}),
  });
  assert.equal(invalidSha.ok, false);
  assert.match(invalidSha.problems.join('\n'), /Could not resolve repository tag "0\.2\.0"/);

  const unnamed = await inspectReleaseConflicts({
    headSha: HEAD,
    intendedTag: null,
    releases: [],
    tags: [{ name: '  ', sha: HEAD }],
    resolveTagCommit: tagOnly({}),
    resolveCommitish: commitishOnly({}),
  });
  assert.equal(unnamed.ok, false);
  assert.match(unnamed.problems.join('\n'), /without a name/);
});

test('inspectReleaseConflicts refuses the intended tag or release even at another commit', async () => {
  const sameRelease = await inspectReleaseConflicts({
    headSha: HEAD,
    intendedTag: '0.2.0',
    releases: [{ id: 1, tag_name: '0.2.0', draft: false, target_commitish: 'main' }],
    resolveTagCommit: tagOnly({ '0.2.0': OTHER }),
    resolveCommitish: commitishOnly({}),
  });
  assert.equal(sameRelease.ok, false);
  assert.match(sameRelease.problems.join('\n'), /release already uses the intended tag "0\.2\.0"/);
  assert.match(sameRelease.problems.join('\n'), /Git tag "0\.2\.0" already exists/);

  const tagOnlyExists = await inspectReleaseConflicts({
    headSha: HEAD,
    intendedTag: '0.2.0',
    releases: [{ id: 1, tag_name: '0.1.0', draft: false, target_commitish: 'main' }],
    resolveTagCommit: tagOnly({ '0.1.0': OTHER, '0.2.0': OTHER }),
    resolveCommitish: commitishOnly({}),
  });
  assert.equal(tagOnlyExists.ok, false);
  assert.match(tagOnlyExists.problems.join('\n'), /Git tag "0\.2\.0" already exists/);
});

test('inspectReleaseConflicts fails closed when resolution is ambiguous or unavailable', async () => {
  const unresolvableDraft = await inspectReleaseConflicts({
    headSha: HEAD,
    intendedTag: '0.3.0',
    releases: [{ id: 1, tag_name: '0.2.0', draft: true, target_commitish: 'some-ref' }],
    resolveTagCommit: tagOnly({}),
    resolveCommitish: async () => {
      throw new Error('ambiguous short SHA');
    },
  });
  assert.equal(unresolvableDraft.ok, false);
  assert.match(unresolvableDraft.problems.join('\n'), /ambiguous short SHA/);
  assert.match(unresolvableDraft.problems.join('\n'), /fail closed/);

  const publishedWithoutTag = await inspectReleaseConflicts({
    headSha: HEAD,
    intendedTag: '0.3.0',
    releases: [{ id: 1, tag_name: '0.1.0', draft: false, target_commitish: 'main' }],
    resolveTagCommit: tagOnly({}),
    resolveCommitish: commitishOnly({}),
  });
  assert.equal(publishedWithoutTag.ok, false);
  assert.match(publishedWithoutTag.problems.join('\n'), /published release tag "0\.1\.0" could not be resolved/);
  assert.match(publishedWithoutTag.problems.join('\n'), /fail closed/);

  const ambiguousTagCheck = await inspectReleaseConflicts({
    headSha: HEAD,
    intendedTag: '0.3.0',
    releases: [],
    resolveTagCommit: async () => {
      throw new Error('HTTP 502');
    },
    resolveCommitish: commitishOnly({}),
  });
  assert.equal(ambiguousTagCheck.ok, false);
  assert.match(ambiguousTagCheck.problems.join('\n'), /Could not check whether the intended tag/);
});

test('inspectReleaseConflicts can ignore the release just created and verify no other release targets HEAD', async () => {
  const releases = [
    { id: 10, tag_name: '0.2.0', draft: true, target_commitish: HEAD },
    { id: 1, tag_name: '0.1.0', draft: false, target_commitish: 'main' },
  ];
  const ignored = await inspectReleaseConflicts({
    headSha: HEAD,
    intendedTag: null,
    releases,
    ignoreReleaseIds: [10],
    resolveTagCommit: tagOnly({ '0.1.0': OTHER, '0.2.0': null }),
    resolveCommitish: commitishOnly({ [HEAD]: HEAD, main: OTHER }),
  });
  assert.equal(ignored.ok, true);

  const notIgnored = await inspectReleaseConflicts({
    headSha: HEAD,
    intendedTag: null,
    releases,
    resolveTagCommit: tagOnly({ '0.1.0': OTHER }),
    resolveCommitish: commitishOnly({ [HEAD]: HEAD, main: OTHER }),
  });
  assert.equal(notIgnored.ok, false);
  assert.match(notIgnored.problems.join('\n'), /A draft release "0\.2\.0" already targets HEAD/);
});

test('resolveReleaseTarget uses an existing tag before a draft target_commitish', async () => {
  const target = await resolveReleaseTarget({
    release: { tag_name: '0.2.0', draft: true, target_commitish: HEAD },
    resolveTagCommit: tagOnly({ '0.2.0': OTHER }),
    resolveCommitish: commitishOnly({ [HEAD]: HEAD }),
  });
  assert.deepEqual(target, { sha: OTHER, source: 'tag 0.2.0' });
});

test('flattenSlurpedPages flattens paginated release pages and keyed list pages', () => {
  assert.deepEqual(flattenSlurpedPages([[{ id: 1 }], [{ id: 2 }, { id: 3 }]]), [{ id: 1 }, { id: 2 }, { id: 3 }]);
  assert.deepEqual(flattenSlurpedPages([{ items: [{ id: 1 }] }, { items: [{ id: 2 }] }], 'items'), [
    { id: 1 },
    { id: 2 },
  ]);
  assert.deepEqual(flattenSlurpedPages(null), []);
});

test('release-branch ruleset template pins the promotion check and required protections', () => {
  const ruleset = JSON.parse(fs.readFileSync(new URL('./release-branch-ruleset.json', import.meta.url), 'utf8'));
  assert.equal(ruleset.target, 'branch');
  assert.equal(ruleset.enforcement, 'active');
  assert.deepEqual(ruleset.bypass_actors, []);
  assert.deepEqual(ruleset.conditions.ref_name.include, ['refs/heads/release']);

  const ruleTypes = ruleset.rules.map((rule) => rule.type);
  assert.deepEqual([...ruleTypes].sort(), [...REQUIRED_RELEASE_RULE_TYPES].sort());
  assert.ok(!ruleTypes.includes('required_linear_history'));

  const statusRule = ruleset.rules.find((rule) => rule.type === 'required_status_checks');
  assert.deepEqual(statusRule.parameters.required_status_checks, [
    { context: CHECK_NAME, integration_id: ACTIONS_APP_ID },
  ]);

  const pullRequestRule = ruleset.rules.find((rule) => rule.type === 'pull_request');
  assert.deepEqual(pullRequestRule.parameters.allowed_merge_methods, ['merge']);

  const gate = evaluatePromotionGate({
    rules: ruleset.rules.map((rule) => ({ ...rule, ruleset_id: RULESET_ID })),
    rulesets: [{ ...ruleset, id: RULESET_ID }],
  });
  assert.equal(gate.ok, true, gate.problems.join('\n'));
});

test('release-promotion guard runs on pull requests to release and verifies provenance and content', () => {
  const workflow = fs.readFileSync(
    new URL('../.github/workflows/release-promotion-guard.yml', import.meta.url),
    'utf8',
  );
  assert.match(workflow, /^name: Release Promotion Guard$/m);
  assert.match(workflow, /^'on':\s*\n\s+pull_request:\s*\n\s+branches:\s*\n\s+- release$/m);
  assert.match(workflow, /^permissions:\s*\n\s+contents: read$/m);
  assert.match(workflow, /^jobs:\s*\n\s+release-promotion-source:\s*\n\s+name: release-promotion-source$/m);
  assert.match(workflow, /uses: actions\/checkout@v4/);
  assert.match(workflow, /fetch-depth: 0/);
  assert.match(workflow, /EVENT_NAME: \$\{\{ github\.event_name \}\}/);
  assert.match(workflow, /PR_HEAD_REPO: \$\{\{ github\.event\.pull_request\.head\.repo\.full_name \}\}/);
  assert.match(workflow, /PR_HEAD_BRANCH: \$\{\{ github\.event\.pull_request\.head\.ref \}\}/);
  assert.match(workflow, /PR_BASE_BRANCH: \$\{\{ github\.event\.pull_request\.base\.ref \}\}/);
  assert.match(workflow, /PR_HEAD_SHA: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/);
  assert.match(workflow, /\[ "\$EVENT_NAME" = "pull_request" \]/);
  assert.match(workflow, /\[ "\$PR_HEAD_REPO" = "\$REPOSITORY" \]/);
  assert.match(workflow, /\[ "\$PR_HEAD_BRANCH" = "main" \]/);
  assert.match(workflow, /\[ "\$PR_BASE_BRANCH" = "release" \]/);
  assert.match(workflow, /refs\/heads\/main:refs\/remotes\/origin\/main/);
  assert.match(workflow, /refs\/heads\/release:refs\/remotes\/origin\/release/);
  assert.match(workflow, /git merge-base refs\/remotes\/origin\/release refs\/remotes\/origin\/main/);
  assert.match(workflow, /git diff --quiet "\$MERGE_BASE" refs\/remotes\/origin\/release --/);
  assert.match(workflow, /\[ "\$PR_HEAD_SHA" = "\$MAIN_SHA" \]/);
  assert.match(workflow, /origin\/main moved during the check/);
});

test('release-promotion guard has no push trigger, dispatch, or release build/publish logic', () => {
  const workflow = fs.readFileSync(
    new URL('../.github/workflows/release-promotion-guard.yml', import.meta.url),
    'utf8',
  );
  assert.ok(!/^\s{2}push:/m.test(workflow));
  assert.ok(!workflow.includes('workflow_dispatch'));
  assert.ok(!workflow.includes('pull_request_target'));
  assert.ok(!workflow.includes('secrets.'));
  assert.ok(!/\b(preview|build|publish)\b/i.test(workflow));
  assert.ok(!/pnpm|npm|tauri|cargo|upload-artifact|gh release/.test(workflow));
  assert.ok(!/\bwrite\b/i.test(workflow));
});
