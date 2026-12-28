import path from 'node:path';

export const REPOSITORY = 'ansarisaqlain987/colima-manager';
export const RELEASE_BRANCH = 'release';
export const MAIN_BRANCH = 'main';
export const PROMOTION_CHECK_NAME = 'release-promotion-source';
export const GITHUB_ACTIONS_INTEGRATION_ID = 15368;
export const RELEASE_ASSET_PREFIX = 'Colima.Manager';
export const TAURI_ARCHES = Object.freeze(['aarch64', 'x86_64']);
export const UNSIGNED_RELEASE_WARNING =
  'These are unsigned GitHub Release builds: the app and DMG are unsigned or use ' +
  "Tauri's default ad-hoc signature, with no Apple Developer ID certificate or notarization. " +
  'Gatekeeper may warn or block the first direct launch; users may need to right-click Open, ' +
  'approve the app in System Settings, or clear the quarantine attribute with xattr. ' +
  'This tooling does not automate a Gatekeeper bypass or Apple signing/notarization.';
export const REQUIRED_RELEASE_RULE_TYPES = Object.freeze([
  'deletion',
  'non_fast_forward',
  'required_signatures',
  'required_status_checks',
  'pull_request',
]);

const FULL_COMMIT_SHA = /^[0-9a-f]{40}$/;
const SEMVER_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const RFC3339_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

export function isFullCommitSha(value) {
  return typeof value === 'string' && FULL_COMMIT_SHA.test(value);
}

export function parseSemver(value) {
  if (typeof value !== 'string') return null;
  const match = SEMVER_PATTERN.exec(value.trim());
  if (!match) return null;
  return {
    raw: match[0],
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
    build: match[5] ? match[5].split('.') : [],
  };
}

export function compareSemver(left, right) {
  const a = typeof left === 'string' ? parseSemver(left) : left;
  const b = typeof right === 'string' ? parseSemver(right) : right;
  if (!a || !b)
    throw new TypeError(`Cannot compare invalid SemVer values: ${JSON.stringify(left)}, ${JSON.stringify(right)}`);

  for (const key of ['major', 'minor', 'patch']) {
    if (a[key] !== b[key]) return a[key] < b[key] ? -1 : 1;
  }

  if (a.prerelease.length === 0 || b.prerelease.length === 0) {
    if (a.prerelease.length === b.prerelease.length) return 0;
    return a.prerelease.length === 0 ? 1 : -1;
  }

  const length = Math.max(a.prerelease.length, b.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const leftIdentifier = a.prerelease[index];
    const rightIdentifier = b.prerelease[index];
    if (leftIdentifier === undefined) return -1;
    if (rightIdentifier === undefined) return 1;

    const leftNumeric = /^\d+$/.test(leftIdentifier);
    const rightNumeric = /^\d+$/.test(rightIdentifier);
    if (leftNumeric && rightNumeric) {
      const leftNumber = Number(leftIdentifier);
      const rightNumber = Number(rightIdentifier);
      if (leftNumber !== rightNumber) return leftNumber < rightNumber ? -1 : 1;
    } else if (leftNumeric !== rightNumeric) {
      return leftNumeric ? -1 : 1;
    } else if (leftIdentifier !== rightIdentifier) {
      return leftIdentifier < rightIdentifier ? -1 : 1;
    }
  }

  return 0;
}

export function extractJsonVersion(text, label = 'JSON file') {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`${label} is not valid JSON: ${errorMessage(error)}`);
  }
  if (typeof parsed?.version !== 'string' || parsed.version.trim() === '') {
    throw new Error(`${label} does not contain a non-empty string "version" field.`);
  }
  return parsed.version.trim();
}

export function extractPackageVersion(text) {
  return extractJsonVersion(text, 'package.json');
}

export function extractTauriVersion(text) {
  return extractJsonVersion(text, 'src-tauri/tauri.conf.json');
}

export function parseCargoPackageVersion(text) {
  let section = '';
  let version = null;
  for (const rawLine of String(text).split(/\r?\n/)) {
    const header = /^\s*\[([^\]]+)\]\s*(?:#.*)?$/.exec(rawLine);
    if (header) {
      section = header[1].trim();
      continue;
    }
    if (section !== 'package') continue;
    const match = /^\s*version\s*=\s*"([^"]+)"\s*(?:#.*)?$/.exec(rawLine);
    if (match) {
      if (version !== null) throw new Error('src-tauri/Cargo.toml has multiple [package] version entries.');
      version = match[1].trim();
    }
  }
  if (version === null) throw new Error('Could not find [package].version in src-tauri/Cargo.toml.');
  return version;
}

export function resolveAppVersion({ packageVersion, tauriVersion, cargoVersion }) {
  const entries = [
    ['package.json', packageVersion],
    ['src-tauri/Cargo.toml', cargoVersion],
    ['src-tauri/tauri.conf.json', tauriVersion],
  ].map(([label, value]) => [label, typeof value === 'string' ? value.trim() : value]);

  for (const [label, value] of entries) {
    if (typeof value !== 'string' || !parseSemver(value)) {
      throw new Error(`${label} version ${JSON.stringify(value)} is not valid SemVer.`);
    }
  }

  if (new Set(entries.map(([, value]) => value)).size !== 1) {
    throw new Error(
      `App version mismatch: ${entries.map(([label, value]) => `${label}=${value}`).join(', ')}. ` +
        'Make package.json, src-tauri/Cargo.toml and src-tauri/tauri.conf.json agree before releasing.',
    );
  }

  return entries[0][1];
}

export function extractChangelogNotes(markdown, version) {
  if (typeof version !== 'string' || version.trim() === '')
    throw new Error('A version is required to read CHANGELOG.md.');
  const label = version.trim();
  const lines = String(markdown).split(/\r?\n/);
  const heading = /^##\s+\[([^\]]+)\](?:\s+-\s+.*)?\s*$/;
  const starts = [];

  for (let index = 0; index < lines.length; index += 1) {
    const match = heading.exec(lines[index]);
    if (match && match[1].trim() === label) starts.push(index);
  }

  if (starts.length === 0) {
    throw new Error(
      `CHANGELOG.md has no "## [${label}]" section. Add one (for example "## [${label}] - YYYY-MM-DD") with non-empty release notes.`,
    );
  }
  if (starts.length > 1)
    throw new Error(`CHANGELOG.md has multiple "## [${label}]" sections; make the release section unique.`);

  const start = starts[0];
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^##\s/.test(lines[index])) {
      end = index;
      break;
    }
  }

  const notes = lines
    .slice(start + 1, end)
    .join('\n')
    .trim();
  if (notes === '')
    throw new Error(`CHANGELOG.md section "## [${label}]" is empty; write release notes before releasing.`);
  return notes;
}

export function nodeArchToTauriArch(nodeArch) {
  if (nodeArch === 'arm64') return 'aarch64';
  if (nodeArch === 'x64') return 'x86_64';
  throw new Error(
    `Unsupported Node architecture ${JSON.stringify(nodeArch)} for a macOS release (expected arm64 or x64).`,
  );
}

export function releaseTagForVersion(version) {
  const tag = typeof version === 'string' ? version.trim() : '';
  if (!parseSemver(tag))
    throw new Error(
      `Release tag ${JSON.stringify(version)} is not a valid SemVer string; tags must equal the app version (no "v" prefix).`,
    );
  return tag;
}

export function releaseAssetNames(version, arch) {
  const tag = releaseTagForVersion(version);
  if (!TAURI_ARCHES.includes(arch)) throw new Error(`Unsupported Tauri architecture ${JSON.stringify(arch)}.`);
  const base = `${RELEASE_ASSET_PREFIX}_${tag}_${arch}`;
  return {
    dmg: `${base}.dmg`,
    updater: `${base}.app.tar.gz`,
    updaterSignature: `${base}.app.tar.gz.sig`,
    manifest: 'latest.json',
  };
}

export function releaseAssetUrl({ tag, asset, repository = REPOSITORY }) {
  if (typeof tag !== 'string' || tag === '') throw new Error('A release tag is required to build an asset URL.');
  if (typeof asset !== 'string' || asset === '') throw new Error('An asset name is required to build an asset URL.');
  return `https://github.com/${repository}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(asset)}`;
}

export function buildLatestJson({ version, notes, pubDate, arch, signature, tag = version, repository = REPOSITORY }) {
  const normalizedVersion = releaseTagForVersion(version);
  const normalizedNotes = typeof notes === 'string' ? notes.trim() : '';
  if (normalizedNotes === '') throw new Error('Release notes are empty; refusing to build latest.json.');
  if (!TAURI_ARCHES.includes(arch)) throw new Error(`Unsupported Tauri architecture ${JSON.stringify(arch)}.`);
  if (typeof pubDate !== 'string' || !RFC3339_PATTERN.test(pubDate) || Number.isNaN(Date.parse(pubDate))) {
    throw new Error(`pub_date must be an RFC 3339 timestamp, got ${JSON.stringify(pubDate)}.`);
  }
  const normalizedSignature = typeof signature === 'string' ? signature.trim() : '';
  if (normalizedSignature === '')
    throw new Error('The updater signature (.sig) is empty; refusing to build latest.json.');

  const assets = releaseAssetNames(normalizedVersion, arch);
  const entry = {
    signature: normalizedSignature,
    url: releaseAssetUrl({ tag, asset: assets.updater, repository }),
  };

  return {
    version: normalizedVersion,
    notes: normalizedNotes,
    pub_date: pubDate,
    platforms: {
      [`darwin-${arch}`]: { ...entry },
      [`darwin-${arch}-app`]: { ...entry },
    },
  };
}

export function serializeLatestJson(manifest) {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

export function highestPublishedVersion(releases) {
  let highest = null;
  for (const release of releases ?? []) {
    if (!release || release.draft) continue;
    const tagName = typeof release.tag_name === 'string' ? release.tag_name.trim() : '';
    const candidate = tagName.startsWith('v') ? tagName.slice(1) : tagName;
    if (!parseSemver(candidate)) {
      throw new Error(
        `Published release tag ${JSON.stringify(tagName)} is not valid SemVer; cannot establish the current published version. Refusing to guess.`,
      );
    }
    if (highest === null || compareSemver(candidate, highest) > 0) highest = candidate;
  }
  return highest;
}

export function evaluateVersionOrder({ version, releases }) {
  const problems = [];
  const parsedVersion = parseSemver(version);
  if (!parsedVersion) problems.push(`App version ${JSON.stringify(version)} is not valid SemVer.`);

  let latestPublished = null;
  try {
    latestPublished = highestPublishedVersion(releases);
  } catch (error) {
    problems.push(errorMessage(error));
  }

  if (parsedVersion && latestPublished !== null && compareSemver(version, latestPublished) <= 0) {
    problems.push(
      `App version ${version} must be greater than the highest published release (${latestPublished}). ` +
        'Bump the app version and add matching release notes before releasing.',
    );
  }

  return { ok: problems.length === 0, latestPublished, problems };
}

export function evaluateReleaseSource({
  ciSet,
  branch,
  worktreeStatus,
  repository,
  headSha,
  mainSha,
  releaseSha,
  headTreeSha,
  mainTreeSha,
  releaseTreeSha,
  expectedRepository = REPOSITORY,
  expectedBranch = RELEASE_BRANCH,
}) {
  const problems = [];

  if (ciSet) {
    problems.push(
      'CI is set. Releases are built locally on macOS only; unset CI and run pnpm release:macos from a local terminal.',
    );
  }
  if (branch !== expectedBranch) {
    problems.push(
      `Current branch is ${JSON.stringify(branch ?? '')}; releases may only run from "${expectedBranch}". ` +
        `Switch to the clean ${expectedBranch} branch whose content matches main: promote via a main→release PR ` +
        'merged with a merge commit.',
    );
  }
  if (typeof worktreeStatus !== 'string' || worktreeStatus.trim() !== '') {
    problems.push(
      'The git worktree is dirty. Commit or remove local changes so the release is built from a clean checkout.',
    );
  }
  if (repository !== expectedRepository) {
    problems.push(`Repository is ${JSON.stringify(repository)}; release tooling is pinned to ${expectedRepository}.`);
  }

  if (!isFullCommitSha(headSha)) problems.push('Could not determine the full local HEAD commit SHA.');
  if (!isFullCommitSha(mainSha)) problems.push('Could not determine the origin/main HEAD commit SHA.');
  if (!isFullCommitSha(releaseSha)) problems.push(`Could not determine the origin/${expectedBranch} HEAD commit SHA.`);
  if (!isFullCommitSha(headTreeSha)) problems.push('Could not determine the full local HEAD tree SHA.');
  if (!isFullCommitSha(mainTreeSha)) problems.push('Could not determine the full origin/main tree SHA.');
  if (!isFullCommitSha(releaseTreeSha)) {
    problems.push(`Could not determine the full origin/${expectedBranch} tree SHA.`);
  }

  if ([headSha, releaseSha].every(isFullCommitSha) && headSha !== releaseSha) {
    problems.push(
      `Local HEAD (${headSha}) is not origin/${expectedBranch} (${releaseSha}). ` +
        `Fetch and check out ${expectedBranch} at the exact remote commit; if main has new content, promote it via a ` +
        'main→release PR merged with a merge commit first.',
    );
  }

  if ([headTreeSha, mainTreeSha, releaseTreeSha].every(isFullCommitSha)) {
    if (headTreeSha !== mainTreeSha || releaseTreeSha !== mainTreeSha) {
      problems.push(
        `${expectedBranch} content differs from main: origin/${expectedBranch} tree ${releaseTreeSha}, local HEAD ` +
          `tree ${headTreeSha}, origin/main tree ${mainTreeSha}. Promote via a main→release PR merged with a merge ` +
          `commit, then check out the promoted ${expectedBranch} branch.`,
      );
    }
  }

  return { ok: problems.length === 0, problems };
}

function validateMergeOnlyPullRequestRule(rule, source, problems) {
  const methods = rule?.parameters?.allowed_merge_methods;
  const mergeOnly = Array.isArray(methods) && methods.length === 1 && methods[0] === 'merge';
  if (mergeOnly) return;

  problems.push(
    `The ${source} "pull_request" rule on ${RELEASE_BRANCH} must set allowed_merge_methods to exactly ` +
      `["merge"] (merge commits only); got ` +
      `${methods === undefined ? 'no allowed_merge_methods value' : JSON.stringify(methods)}. ` +
      `Remove squash and rebase from scripts/release-branch-ruleset.json and apply the updated template to ` +
      `${RELEASE_BRANCH}.`,
  );
}

export function evaluatePromotionGate({ rules = [], rulesets = [] } = {}) {
  const problems = [];
  const effectiveRules = (Array.isArray(rules) ? rules : []).filter((rule) => rule && typeof rule === 'object');
  const rulesetDetails = (Array.isArray(rulesets) ? rulesets : []).filter(
    (ruleset) => ruleset && typeof ruleset === 'object',
  );
  const ruleTypes = new Set(effectiveRules.map((rule) => rule.type));

  for (const type of REQUIRED_RELEASE_RULE_TYPES) {
    if (ruleTypes.has(type)) continue;
    if (type === 'required_status_checks') continue;
    problems.push(
      `The ${RELEASE_BRANCH} branch rules are missing the "${type}" protection required by ` +
        'scripts/release-branch-ruleset.json. Apply the complete PR-gated content-mirror ruleset template ' +
        '(main→release pull requests, merge-only, no required linear history) instead of a partial one.',
    );
  }

  if (ruleTypes.has('required_linear_history')) {
    problems.push(
      `The ${RELEASE_BRANCH} branch rules still require linear history. PR-gated content-mirror promotion ` +
        'requires main→release pull requests to be merged with merge commits; remove required_linear_history from ' +
        'scripts/release-branch-ruleset.json and apply the updated template.',
    );
  }

  for (const rule of effectiveRules) {
    if (rule.type === 'pull_request') validateMergeOnlyPullRequestRule(rule, 'effective', problems);
  }

  const requiredEntries = [];
  for (const rule of effectiveRules) {
    if (rule.type !== 'required_status_checks') continue;
    const entries = rule.parameters?.required_status_checks;
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (entry?.context === PROMOTION_CHECK_NAME) requiredEntries.push(entry);
    }
  }

  if (!ruleTypes.has('required_status_checks') || requiredEntries.length === 0) {
    problems.push(
      `The ${RELEASE_BRANCH} branch is not protected by a ruleset that requires the ` +
        `"${PROMOTION_CHECK_NAME}" check from GitHub Actions (integration_id ${GITHUB_ACTIONS_INTEGRATION_ID}). ` +
        `Apply the PR-gated content-mirror ruleset template (scripts/release-branch-ruleset.json) to ` +
        `${RELEASE_BRANCH}; it requires a main→release pull request, merge-only merging, and this required check.`,
    );
  }

  for (const entry of requiredEntries) {
    if (entry.integration_id !== GITHUB_ACTIONS_INTEGRATION_ID) {
      problems.push(
        `The "${PROMOTION_CHECK_NAME}" required check uses integration_id ${JSON.stringify(entry.integration_id)}; ` +
          `expected ${GITHUB_ACTIONS_INTEGRATION_ID} (GitHub Actions). Fix the ruleset so only GitHub Actions can satisfy the check.`,
      );
    }
  }

  const rulesByRulesetId = new Map();
  for (const rule of effectiveRules) {
    if (!REQUIRED_RELEASE_RULE_TYPES.includes(rule.type)) continue;
    const rawId = rule.ruleset_id;
    const hasRulesetId =
      (typeof rawId === 'number' && Number.isInteger(rawId) && rawId > 0) ||
      (typeof rawId === 'string' && rawId.trim() !== '');
    if (!hasRulesetId) {
      problems.push(
        `The effective "${rule.type}" rule on ${RELEASE_BRANCH} does not report its source ruleset_id, so its ` +
          'enforcement and bypass actors cannot be verified. Refusing to continue.',
      );
      continue;
    }
    const id = String(rawId);
    const existing = rulesByRulesetId.get(id);
    if (existing) {
      existing.types.add(rule.type);
    } else {
      rulesByRulesetId.set(id, { id: rawId, types: new Set([rule.type]) });
    }
  }

  const detailedRulesets = new Map();
  for (const ruleset of rulesetDetails) {
    if (ruleset.id === undefined || ruleset.id === null) continue;
    detailedRulesets.set(String(ruleset.id), ruleset);
  }

  for (const { id, types } of rulesByRulesetId.values()) {
    const ruleset = detailedRulesets.get(String(id));
    if (!ruleset) {
      problems.push(
        `Could not load ruleset id ${id} that supplies the effective release branch protections. ` +
          'Refusing to continue (fail closed).',
      );
      continue;
    }
    const label = ruleset.name ? `"${ruleset.name}" (id ${id})` : `id ${id}`;
    if (ruleset.enforcement !== 'active') {
      problems.push(
        `The release ruleset ${label} has enforcement ${JSON.stringify(ruleset.enforcement)}; ` +
          'the template requires enforcement "active".',
      );
    }
    if (!Array.isArray(ruleset.bypass_actors)) {
      problems.push(
        `The release ruleset ${label} does not report bypass_actors as an array; ` +
          "cannot verify the template's empty bypass list.",
      );
    } else if (ruleset.bypass_actors.length !== 0) {
      problems.push(
        `The release ruleset ${label} has ${ruleset.bypass_actors.length} bypass actor(s); ` +
          'the template requires bypass_actors to be empty.',
      );
    }
    if (ruleset.target !== 'branch') {
      problems.push(`The release ruleset ${label} targets ${JSON.stringify(ruleset.target)} instead of "branch".`);
    }
    const detailTypes = new Set((Array.isArray(ruleset.rules) ? ruleset.rules : []).map((rule) => rule?.type));
    for (const type of types) {
      if (!detailTypes.has(type)) {
        problems.push(
          `The ruleset ${label} details do not contain the "${type}" rule reported as effective on ` +
            `${RELEASE_BRANCH}; refusing to rely on inconsistent ruleset data.`,
        );
      }
    }
    for (const rule of Array.isArray(ruleset.rules) ? ruleset.rules : []) {
      if (rule?.type === 'pull_request') validateMergeOnlyPullRequestRule(rule, `ruleset ${label}`, problems);
    }
  }

  return { ok: problems.length === 0, problems };
}

export function withoutAppleSigningEnvironment(env = {}) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith('APPLE_')));
}

export function evaluateUpdaterSigningPreflight({ env = {}, homeDir, inspectDefaultKey } = {}) {
  const updaterKey = updaterSigningKeySetting(env, homeDir);
  const problems = [];

  if (updaterKey.source === 'default') {
    if (typeof inspectDefaultKey !== 'function') {
      throw new TypeError(
        'evaluateUpdaterSigningPreflight requires inspectDefaultKey when resolving the default updater key.',
      );
    }
    const inspection = inspectDefaultKey(updaterKey.key) ?? {};
    if (!inspection.isFile) {
      problems.push(
        `The default updater signing key was not found at ${updaterKey.key}. Restore the existing passwordless ` +
          'key from its secure backup, or set TAURI_SIGNING_PRIVATE_KEY (key content or path). Do not generate or ' +
          'rotate the key silently: the updater public key in tauri.conf.json must continue to match existing installs.',
      );
    } else if (inspection.size === 0) {
      problems.push(`The default updater signing key at ${updaterKey.key} is empty.`);
    } else if (inspection.readError) {
      problems.push(`The default updater signing key at ${updaterKey.key} is not readable: ${inspection.readError}`);
    }
  }

  return { ok: problems.length === 0, problems, updaterKey };
}

export function formatReleasePlan({
  repository,
  headSha,
  releaseBranch = RELEASE_BRANCH,
  version,
  latestPublished = null,
  nodeArch,
  arch,
  notes = '',
  updaterKey,
  names,
}) {
  return [
    'Colima Manager release preflight',
    `  repository:   ${repository}`,
    `  source:       ${releaseBranch} at ${headSha} (clean; equals origin/${releaseBranch}; content/tree matches origin/main; SHAs may differ)`,
    `  version:      ${version} (package.json, Cargo.toml and tauri.conf.json agree)`,
    latestPublished === null
      ? '  published:    no published release yet'
      : `  published:    ${latestPublished} (highest published version)`,
    `  tag:          ${version}`,
    `  arch:         ${nodeArch} -> ${arch}`,
    `  notes:        CHANGELOG.md [${version}] (${notes.length} characters)`,
    `  promotion:    active release ruleset requires a main→release PR and the ${PROMOTION_CHECK_NAME} check; merge commits only`,
    '  ruleset:      active release-branch protections verified (merge-only pull_request, required check from GitHub Actions); no bypass actors',
    '  distribution: GitHub Releases only; no App Store, TestFlight, or Apple-hosted distribution',
    '  app signing:  unsigned or Tauri default ad-hoc; no Apple Developer ID or notarization',
    `  updater key:  ${
      updaterKey.source === 'default'
        ? `default passwordless key at ${updaterKey.key}`
        : 'TAURI_SIGNING_PRIVATE_KEY from environment'
    } (contents not printed)`,
    '  policy:       draft only; no publish, no overwrite, no force',
    `  warning:      ${UNSIGNED_RELEASE_WARNING}`,
    '  upload names:',
    ...Object.values(names).map((name) => `    - ${name}`),
  ];
}

export function redactSecrets(text, secrets = []) {
  const values = [
    ...new Set((Array.isArray(secrets) ? secrets : []).filter((value) => typeof value === 'string' && value !== '')),
  ].sort((left, right) => right.length - left.length);
  let redacted = String(text);
  for (const value of values) redacted = redacted.split(value).join('[REDACTED]');
  return redacted;
}

export function updaterSigningKeySetting(env = {}, homeDir) {
  const configured = env.TAURI_SIGNING_PRIVATE_KEY;
  if (typeof configured === 'string' && configured.trim() !== '') {
    return { key: configured, source: 'environment' };
  }
  if (typeof homeDir !== 'string' || homeDir === '') {
    throw new Error('Cannot resolve the default updater signing key because the home directory is unavailable.');
  }
  return { key: path.join(homeDir, '.tauri', 'colima-manager.key'), source: 'default' };
}

export async function resolveReleaseTarget({ release, resolveTagCommit, resolveCommitish }) {
  const tagName = typeof release?.tag_name === 'string' ? release.tag_name.trim() : '';
  if (tagName !== '') {
    const tagSha = await resolveTagCommit(tagName);
    if (tagSha !== null && tagSha !== undefined) {
      if (!isFullCommitSha(tagSha)) throw new Error(`tag "${tagName}" did not resolve to a full commit SHA`);
      return { sha: tagSha, source: `tag ${tagName}` };
    }
  }

  if (!release?.draft) {
    throw new Error(`published release tag ${JSON.stringify(tagName)} could not be resolved by the GitHub API`);
  }

  const commitish = typeof release.target_commitish === 'string' ? release.target_commitish.trim() : '';
  if (commitish === '') throw new Error('draft release has no tag and no target_commitish');
  const sha = await resolveCommitish(commitish);
  if (!isFullCommitSha(sha))
    throw new Error(`target_commitish ${JSON.stringify(commitish)} did not resolve to a full commit SHA`);
  return { sha, source: `draft target_commitish ${JSON.stringify(commitish)}` };
}

export async function inspectReleaseConflicts({
  releases,
  headSha,
  intendedTag = null,
  resolveTagCommit,
  resolveCommitish,
  ignoreReleaseIds = [],
  tags = [],
  ignoreTagNames = [],
}) {
  if (!isFullCommitSha(headSha)) throw new TypeError('inspectReleaseConflicts requires a full commit SHA.');
  const problems = [];
  const ignored = new Set((ignoreReleaseIds ?? []).map(String));
  const visible = (releases ?? []).filter((release) => !ignored.has(String(release.id)));
  const resolved = [];
  const resolvedTags = [];

  if (intendedTag) {
    const sameTag = visible.filter((release) => release.tag_name === intendedTag);
    for (const release of sameTag) {
      problems.push(
        `A ${release.draft ? 'draft' : 'published'} release already uses the intended tag "${intendedTag}"` +
          `${release.html_url ? ` (${release.html_url})` : ''}. Inspect it manually; this script will not overwrite, edit, or delete an existing release.`,
      );
    }

    let tagExists = null;
    try {
      tagExists = await resolveTagCommit(intendedTag);
    } catch (error) {
      problems.push(
        `Could not check whether the intended tag "${intendedTag}" exists via the GitHub API: ${errorMessage(error)}. Refusing to continue.`,
      );
    }
    if (tagExists !== null && tagExists !== undefined) {
      problems.push(
        `Git tag "${intendedTag}" already exists${sameTag.length === 0 ? ' (without a matching release)' : ''}. ` +
          'The release tag must be new; bump the version instead of reusing a tag.',
      );
    }
  }

  const ignoredTagNames = new Set((ignoreTagNames ?? []).map(String));
  for (const tag of Array.isArray(tags) ? tags : []) {
    const name = typeof tag?.name === 'string' ? tag.name.trim() : '';
    if (name === '') {
      problems.push('Encountered a repository tag entry without a name; refusing to continue (fail closed).');
      continue;
    }
    if (ignoredTagNames.has(name)) continue;
    if (!isFullCommitSha(tag?.sha)) {
      problems.push(
        `Could not resolve repository tag "${name}" to a full commit SHA. Refusing to continue (fail closed).`,
      );
      continue;
    }
    resolvedTags.push({ name, sha: tag.sha });
    if (tag.sha === headSha) {
      problems.push(
        `Git tag "${name}" already points at HEAD ${headSha}. Refusing to create another release for an ` +
          'already-tagged commit; bump the version instead of reusing a tag.',
      );
    }
  }

  for (const release of visible) {
    const label = release.tag_name || `id ${release.id ?? 'unknown'}`;
    const kind = release.draft ? 'draft release' : 'release';
    try {
      const target = await resolveReleaseTarget({ release, resolveTagCommit, resolveCommitish });
      resolved.push({ tag: label, draft: Boolean(release.draft), ...target });
      if (target.sha === headSha) {
        if (release.draft) {
          problems.push(
            `A draft release "${label}" already targets HEAD ${headSha}` +
              `${release.html_url ? ` (${release.html_url})` : ''}. Inspect or update that draft manually; ` +
              'this script will not delete, overwrite, or publish it.',
          );
        } else {
          problems.push(
            `Published release "${label}" already targets HEAD ${headSha}` +
              `${release.html_url ? ` (${release.html_url})` : ''}. Refusing to create another release for an already-released commit.`,
          );
        }
      }
    } catch (error) {
      problems.push(
        `Could not resolve the commit for ${kind} "${label}"` +
          `${release.target_commitish ? ` (target_commitish ${JSON.stringify(release.target_commitish)})` : ''}: ` +
          `${errorMessage(error)}. Refusing to continue (fail closed).`,
      );
    }
  }

  return { ok: problems.length === 0, problems, resolved, resolvedTags };
}

export function flattenSlurpedPages(pages, listKey = null) {
  const flattened = [];
  for (const page of Array.isArray(pages) ? pages : []) {
    if (Array.isArray(page)) flattened.push(...page);
    else if (listKey && Array.isArray(page?.[listKey])) flattened.push(...page[listKey]);
  }
  return flattened;
}
