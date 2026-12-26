import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import {
  GITHUB_ACTIONS_INTEGRATION_ID,
  MAIN_BRANCH,
  PROMOTION_CHECK_NAME,
  RELEASE_BRANCH,
  REPOSITORY,
  REQUIRED_RELEASE_RULE_TYPES,
  appleApiKeyFileCandidates,
  buildDmgNotarizationCommand,
  buildLatestJson,
  evaluatePromotionGate,
  evaluateReleaseSource,
  evaluateSigningEnv,
  evaluateVersionOrder,
  extractChangelogNotes,
  extractPackageVersion,
  extractTauriVersion,
  flattenSlurpedPages,
  inspectReleaseConflicts,
  isFullCommitSha,
  nodeArchToTauriArch,
  parseCargoPackageVersion,
  redactSecrets,
  releaseAssetNames,
  resolveAppVersion,
  resolveReleaseTarget,
  serializeLatestJson,
  updaterSigningKeySetting,
} from './release-lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STAGE_ROOT = path.join(ROOT, '.release-artifacts');
const FILES = {
  packageJson: path.join(ROOT, 'package.json'),
  cargoToml: path.join(ROOT, 'src-tauri', 'Cargo.toml'),
  tauriConfig: path.join(ROOT, 'src-tauri', 'tauri.conf.json'),
  changelog: path.join(ROOT, 'CHANGELOG.md'),
};
const BUNDLE_ROOT = path.join(ROOT, 'src-tauri', 'target', 'release', 'bundle');

const USAGE = `Usage: pnpm release:macos [--dry-run]

Build a signed, notarized macOS release locally and create a DRAFT GitHub
release. This script never publishes. It also never tags with force, overwrites
an asset, or edits/deletes an existing release.

Options:
  --dry-run    Run all guards and print the release plan; do not build or write.
  -h, --help   Show this help.

Required state:
  - macOS, CI unset, clean worktree, current branch exactly "release"
  - HEAD == origin/main == origin/release (an exact fast-forward mirror)
  - active release-branch ruleset with all template protections, no bypass actors,
    requiring "release-promotion-source" from GitHub Actions (integration_id
    ${GITHUB_ACTIONS_INTEGRATION_ID}), and a successful check run on HEAD
  - package.json, src-tauri/Cargo.toml and src-tauri/tauri.conf.json agree on a
    version greater than the highest published release
  - a non-empty CHANGELOG.md section for that version
  - a new tag/release, no release already targeting HEAD (including drafts), and
    no repository tag pointing at HEAD

Signing environment:
  - TAURI_SIGNING_PRIVATE_KEY (defaults to $HOME/.tauri/colima-manager.key)
  - APPLE_SIGNING_IDENTITY
  - APPLE_ID, APPLE_PASSWORD, APPLE_TEAM_ID
    or APPLE_API_KEY, APPLE_API_ISSUER (and APPLE_API_KEY_PATH if needed)

The script prints only whether secrets are present; it never prints their values.`;

function block(problems) {
  const list = (Array.isArray(problems) ? problems : [problems]).filter(Boolean).map(String);
  const error = new Error(list.join('\n'));
  error.releaseProblems = list;
  throw error;
}

function trimForDisplay(value, limit = 2000) {
  const trimmed = String(value).trim();
  return trimmed.length > limit ? `${trimmed.slice(0, limit)}\n...` : trimmed;
}

function runCommand(command, args, { env = process.env, inherit = false, cwd = ROOT, secrets = [] } = {}) {
  const result = spawnSync(command, args, {
    cwd,
    env,
    encoding: 'utf8',
    stdio: inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
  });

  const commandLine = `${command} ${args.join(' ')}`;
  if (result.error) {
    throw new Error(redactSecrets(`Could not run ${commandLine}: ${result.error.message}`, secrets));
  }
  if (result.status !== 0) {
    const details = inherit
      ? ''
      : trimForDisplay(redactSecrets(`${result.stderr ?? ''}\n${result.stdout ?? ''}`, secrets));
    throw new Error(
      redactSecrets(
        `Command failed (${result.status ?? result.signal ?? 'unknown'}): ${commandLine}` +
          `${details ? `\n${details}` : ''}`,
        secrets,
      ),
    );
  }

  return { stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function readText(filePath, label) {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    throw new Error(`Could not read ${label} at ${filePath}: ${error.message}`);
  }
}

function apiPath(endpoint) {
  return `repos/${REPOSITORY}/${endpoint}`;
}

function ghApiJson(endpoint, { paginate = false, slurp = false } = {}) {
  const args = ['api'];
  if (paginate) args.push('--paginate');
  if (slurp) args.push('--slurp');
  args.push(endpoint);

  const result = runCommand('gh', args);
  try {
    return JSON.parse(result.stdout);
  } catch (error) {
    throw new Error(`gh api returned invalid JSON for ${endpoint}: ${error.message}`);
  }
}

function ciIsSet() {
  return process.env.CI !== undefined;
}

function readGitState() {
  return {
    branch: runCommand('git', ['branch', '--show-current']).stdout.trim(),
    worktreeStatus: runCommand('git', ['status', '--porcelain', '--untracked-files=all']).stdout,
    headSha: runCommand('git', ['rev-parse', 'HEAD']).stdout.trim(),
  };
}

function getRepositorySlug() {
  let parsed;
  try {
    parsed = JSON.parse(runCommand('gh', ['repo', 'view', '--json', 'nameWithOwner']).stdout);
  } catch (error) {
    throw new Error(
      `Could not identify the GitHub repository with gh repo view. Run gh auth status and check the repository remote.\n${error.message}`,
    );
  }
  if (typeof parsed?.nameWithOwner !== 'string' || parsed.nameWithOwner === '') {
    throw new Error('gh repo view did not return a nameWithOwner value.');
  }
  return parsed.nameWithOwner;
}

function getBranchHeadSha(branch) {
  let branchData;
  try {
    branchData = ghApiJson(apiPath(`branches/${encodeURIComponent(branch)}`));
  } catch (error) {
    throw new Error(
      `Could not read origin/${branch} via gh api. If origin/${branch} is missing, finish the ` +
        `release-branch bootstrap first. Check gh auth status and network access.\n${error.message}`,
    );
  }
  return isFullCommitSha(branchData?.commit?.sha) ? branchData.commit.sha : null;
}

function listBranchRules() {
  const pages = ghApiJson(apiPath(`rules/branches/${encodeURIComponent(RELEASE_BRANCH)}?per_page=100`), {
    paginate: true,
    slurp: true,
  });
  return flattenSlurpedPages(pages);
}

function fetchRulesetDetails(rules) {
  const ids = [
    ...new Set(
      (Array.isArray(rules) ? rules : [])
        .filter((rule) => REQUIRED_RELEASE_RULE_TYPES.includes(rule?.type))
        .map((rule) => rule?.ruleset_id)
        .filter(
          (id) =>
            (typeof id === 'number' && Number.isInteger(id) && id > 0) ||
            (typeof id === 'string' && id.trim() !== ''),
        ),
    ),
  ];

  return ids.map((id) => {
    try {
      return ghApiJson(apiPath(`rulesets/${encodeURIComponent(id)}`));
    } catch (error) {
      throw new Error(
        `Could not read the release ruleset (id ${id}) via gh api; the gate needs its enforcement and bypass_actors ` +
          `fields.\n${error.message}`,
      );
    }
  });
}

function listCheckRuns(sha) {
  const pages = ghApiJson(apiPath(`commits/${sha}/check-runs?per_page=100`), {
    paginate: true,
    slurp: true,
  });
  return flattenSlurpedPages(pages, 'check_runs');
}

function listReleases() {
  const pages = ghApiJson(apiPath('releases?per_page=100'), { paginate: true, slurp: true });
  return flattenSlurpedPages(pages);
}

function listTags() {
  const pages = ghApiJson(apiPath('tags?per_page=100'), { paginate: true, slurp: true });
  return flattenSlurpedPages(pages).map((tag) => ({
    name: typeof tag?.name === 'string' ? tag.name : '',
    sha: tag?.commit?.sha,
  }));
}

function resolveTagCommit(tag) {
  const refs = ghApiJson(apiPath(`git/matching-refs/tags/${encodeURIComponent(tag)}`));
  if (!Array.isArray(refs)) throw new Error(`Unexpected tag lookup response for ${tag}.`);
  const matches = refs.filter((entry) => entry?.ref === `refs/tags/${tag}`);
  if (matches.length > 1) throw new Error(`tag ${tag} matched multiple refs`);
  if (matches.length === 0) return null;

  let object = matches[0].object;
  for (let hops = 0; object?.type === 'tag'; hops += 1) {
    if (hops >= 10) throw new Error(`tag ${tag} has an unexpectedly deep tag chain`);
    object = ghApiJson(apiPath(`git/tags/${object.sha}`))?.object;
  }
  if (object?.type !== 'commit' || !isFullCommitSha(object.sha)) {
    throw new Error(`tag ${tag} does not resolve to a commit`);
  }
  return object.sha;
}

function resolveCommitish(ref) {
  const commit = ghApiJson(apiPath(`commits/${encodeURIComponent(ref)}`));
  if (!isFullCommitSha(commit?.sha)) throw new Error(`commitish ${JSON.stringify(ref)} did not resolve to a commit`);
  return commit.sha;
}

async function runRemoteGuards({ gitState, repository, version }) {
  const mainSha = getBranchHeadSha(MAIN_BRANCH);
  const releaseSha = getBranchHeadSha(RELEASE_BRANCH);
  const source = evaluateReleaseSource({
    ciSet: ciIsSet(),
    branch: gitState.branch,
    worktreeStatus: gitState.worktreeStatus,
    repository,
    headSha: gitState.headSha,
    mainSha,
    releaseSha,
  });
  if (!source.ok) return { ok: false, problems: source.problems, source };

  const rules = listBranchRules();
  const rulesets = fetchRulesetDetails(rules);
  const checkRuns = listCheckRuns(gitState.headSha);
  const gate = evaluatePromotionGate({ headSha: gitState.headSha, rules, rulesets, checkRuns });
  const releases = listReleases();
  const tags = listTags();
  const versionOrder = evaluateVersionOrder({ version, releases });
  const conflicts = await inspectReleaseConflicts({
    releases,
    headSha: gitState.headSha,
    intendedTag: version,
    tags,
    resolveTagCommit,
    resolveCommitish,
  });
  const problems = [...gate.problems, ...versionOrder.problems, ...conflicts.problems];

  return {
    ok: problems.length === 0,
    problems,
    source,
    gate,
    versionOrder,
    conflicts,
  };
}

function statFile(filePath) {
  try {
    return fs.statSync(filePath);
  } catch {
    return null;
  }
}

function isNonEmptyFile(filePath) {
  const stat = statFile(filePath);
  return Boolean(stat?.isFile() && stat.size > 0);
}

function checkSigningPreflight() {
  const signing = evaluateSigningEnv(process.env);
  const problems = [...signing.problems];
  const updaterKey = updaterSigningKeySetting(process.env, os.homedir());

  if (updaterKey.source === 'default') {
    const stat = statFile(updaterKey.key);
    if (!stat?.isFile()) {
      problems.push(
        `The default updater signing key was not found at ${updaterKey.key}. Restore the existing passwordless ` +
          'key from its secure backup, or set TAURI_SIGNING_PRIVATE_KEY (key content or path). Do not generate or ' +
          'rotate the key silently: the updater public key in tauri.conf.json must continue to match existing installs.',
      );
    } else if (stat.size === 0) {
      problems.push(`The default updater signing key at ${updaterKey.key} is empty.`);
    } else {
      try {
        fs.accessSync(updaterKey.key, fs.constants.R_OK);
      } catch (error) {
        problems.push(`The default updater signing key at ${updaterKey.key} is not readable: ${error.message}`);
      }
    }
  }

  let apiKeyPath = null;
  if (signing.notarizationMethod === 'api-key') {
    const explicitPath = process.env.APPLE_API_KEY_PATH?.trim();
    if (explicitPath) {
      apiKeyPath = path.resolve(ROOT, explicitPath);
      if (!isNonEmptyFile(apiKeyPath)) {
        problems.push(`APPLE_API_KEY_PATH does not point to a readable, non-empty .p8 file: ${apiKeyPath}`);
      }
    } else {
      const candidates = appleApiKeyFileCandidates({
        keyId: process.env.APPLE_API_KEY.trim(),
        cwd: ROOT,
        homeDir: os.homedir(),
      });
      apiKeyPath = candidates.find(isNonEmptyFile) ?? null;
      if (!apiKeyPath) {
        problems.push(
          "APPLE_API_KEY_PATH is not set and no AuthKey_<key-id>.p8 file was found in Tauri's default " +
            'private_keys directories. Set APPLE_API_KEY_PATH or install the key in one of those locations.',
        );
      }
    }
  }

  let identityCheck = 'not needed';
  const identity = process.env.APPLE_SIGNING_IDENTITY?.trim();
  if (identity && identity !== '-') {
    if (process.env.APPLE_CERTIFICATE && process.env.APPLE_CERTIFICATE_PASSWORD) {
      identityCheck = 'certificate environment (Tauri will import it)';
    } else {
      const security = runCommand('security', ['find-identity', '-v', '-p', 'codesigning']);
      if (!`${security.stdout}\n${security.stderr}`.includes(identity)) {
        identityCheck = 'missing';
        problems.push(
          'APPLE_SIGNING_IDENTITY was not found among valid codesigning identities. Run ' +
            '`security find-identity -v -p codesigning`, install the Developer ID Application certificate, ' +
            'or correct the identity value.',
        );
      } else {
        identityCheck = 'keychain match';
      }
    }
  }

  if (problems.length > 0) block(problems);

  const buildEnv = { ...process.env, TAURI_SIGNING_PRIVATE_KEY: updaterKey.key };
  if (apiKeyPath) buildEnv.APPLE_API_KEY_PATH = apiKeyPath;

  return { ...signing, updaterKey, identityCheck, apiKeyPath, buildEnv };
}

function printPreflight({ gitState, repository, version, notes, arch, names, latestPublished, gate, signing }) {
  const notarization =
    signing.notarizationMethod === 'apple-id'
      ? 'APPLE_ID / APPLE_PASSWORD / APPLE_TEAM_ID'
      : 'APPLE_API_KEY / APPLE_API_ISSUER';
  const checkRun = gate.latestCheckRun;

  console.log('Colima Manager release preflight');
  console.log(`  repository:   ${repository}`);
  console.log(
    `  source:       ${RELEASE_BRANCH} at ${gitState.headSha} (clean; equals origin/main and origin/${RELEASE_BRANCH})`,
  );
  console.log(`  version:      ${version} (package.json, Cargo.toml and tauri.conf.json agree)`);
  console.log(
    latestPublished === null
      ? '  published:    no published release yet'
      : `  published:    ${latestPublished} (highest published version)`,
  );
  console.log(`  tag:          ${version}`);
  console.log(`  arch:         ${process.arch} -> ${arch}`);
  console.log(`  notes:        CHANGELOG.md [${version}] (${notes.length} characters)`);
  console.log(
    `  promotion:    ${PROMOTION_CHECK_NAME} = ${checkRun.status}/${checkRun.conclusion} on ${gitState.headSha}; ` +
      `ruleset integration_id ${GITHUB_ACTIONS_INTEGRATION_ID}`,
  );
  console.log(`  signing:      APPLE_SIGNING_IDENTITY ${signing.identityCheck}; notarization via ${notarization}`);
  console.log(
    `  updater key:  ${
      signing.updaterKey.source === 'default'
        ? `default passwordless key at ${signing.updaterKey.key}`
        : 'TAURI_SIGNING_PRIVATE_KEY from environment'
    } (contents not printed)`,
  );
  console.log('  policy:       draft only; no publish, no overwrite, no force');
  console.log('  upload names:');
  for (const name of Object.values(names)) console.log(`    - ${name}`);
}

function listDirectory(directory) {
  try {
    return fs.readdirSync(directory);
  } catch (error) {
    throw new Error(`Could not read build output directory ${directory}: ${error.message}`);
  }
}

function locateBundleArtifacts({ productName, version, arch, buildStartedAt }) {
  const macosDir = path.join(BUNDLE_ROOT, 'macos');
  const dmgDir = path.join(BUNDLE_ROOT, 'dmg');
  const expectedDmg = path.join(dmgDir, `${productName}_${version}_${arch}.dmg`);
  const expectedArchive = path.join(macosDir, `${productName}.app.tar.gz`);

  let dmgPath = isNonEmptyFile(expectedDmg) ? expectedDmg : null;
  if (!dmgPath) {
    const candidates = listDirectory(dmgDir).filter(
      (name) => name.endsWith('.dmg') && name.includes(`_${version}_${arch}`),
    );
    if (candidates.length !== 1) {
      throw new Error(
        `Could not locate the built DMG for ${version}/${arch}. Expected ${expectedDmg}. ` +
          `Found DMGs: ${candidates.length === 0 ? '(none)' : candidates.join(', ')}. ` +
          'Run pnpm build:macos and try again.',
      );
    }
    dmgPath = path.join(dmgDir, candidates[0]);
  }

  let archivePath = isNonEmptyFile(expectedArchive) ? expectedArchive : null;
  if (!archivePath) {
    const candidates = listDirectory(macosDir).filter((name) => name.endsWith('.app.tar.gz'));
    if (candidates.length !== 1) {
      throw new Error(
        `Could not locate the updater archive for ${version}. Expected ${expectedArchive}. ` +
          `Found: ${candidates.length === 0 ? '(none)' : candidates.join(', ')}. ` +
          'Ensure createUpdaterArtifacts is enabled and run pnpm build:macos again.',
      );
    }
    archivePath = path.join(macosDir, candidates[0]);
  }

  const signaturePath = `${archivePath}.sig`;
  const appPath = archivePath.slice(0, -'.tar.gz'.length);
  if (!isNonEmptyFile(archivePath)) throw new Error(`Updater archive ${archivePath} is missing or empty.`);
  if (!isNonEmptyFile(signaturePath)) throw new Error(`Updater signature ${signaturePath} is missing or empty.`);
  if (!statFile(appPath)?.isDirectory()) throw new Error(`Signed app bundle ${appPath} is missing.`);

  const freshnessFloor = buildStartedAt - 5000;
  for (const [label, filePath] of [
    ['DMG', dmgPath],
    ['updater archive', archivePath],
    ['updater signature', signaturePath],
  ]) {
    const stat = statSyncFileOrThrow(filePath);
    if (stat.size === 0) throw new Error(`Built ${label} ${filePath} is empty.`);
    if (stat.mtimeMs < freshnessFloor) {
      throw new Error(
        `Built ${label} ${filePath} predates this build (stale artifact). Remove or inspect it and run pnpm build:macos again.`,
      );
    }
  }

  return { dmgPath, archivePath, signaturePath, appPath };
}

function statSyncFileOrThrow(filePath) {
  const stat = statFile(filePath);
  if (!stat?.isFile()) throw new Error(`Expected a file at ${filePath}.`);
  return stat;
}

function verifySignedBundle({ appPath, dmgPath }) {
  const problems = [];
  const check = (label, command, args) => {
    const result = spawnSync(command, args, {
      cwd: ROOT,
      env: process.env,
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
    });
    if (result.error) {
      problems.push(`${label} could not run: ${result.error.message}`);
      return null;
    }
    if (result.status !== 0) {
      const details = trimForDisplay(`${result.stderr ?? ''}\n${result.stdout ?? ''}`, 1200);
      problems.push(`${label} failed${details ? `:\n${details}` : ''}`);
      return null;
    }
    return result;
  };

  check('codesign verification of the app', 'codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath]);
  const identity = check('codesign identity inspection of the app', 'codesign', ['-dv', '--verbose=4', appPath]);
  if (identity) {
    const output = `${identity.stderr ?? ''}\n${identity.stdout ?? ''}`;
    if (!output.includes('Authority=Developer ID Application')) {
      problems.push(
        'codesign did not report a "Developer ID Application" authority for the app. ' +
          'Refusing to upload an ad-hoc or non-distribution signature.',
      );
    }
  }
  check('notarization ticket validation of the app (xcrun stapler validate)', 'xcrun', [
    'stapler',
    'validate',
    appPath,
  ]);
  check('Gatekeeper assessment of the app (spctl)', 'spctl', ['--assess', '--type', 'execute', '--verbose=4', appPath]);
  check('codesign verification of the DMG', 'codesign', ['--verify', '--verbose=2', dmgPath]);
  check('notarization ticket validation of the DMG (xcrun stapler validate)', 'xcrun', [
    'stapler',
    'validate',
    dmgPath,
  ]);
  check('Gatekeeper assessment of the DMG (spctl)', 'spctl', [
    '--assess',
    '--type',
    'open',
    '--context',
    'context:primary-signature',
    '--verbose=4',
    dmgPath,
  ]);

  if (problems.length > 0) block(problems);
}

function notarizeAndStapleDmg({ dmgPath, signing }) {
  const request = buildDmgNotarizationCommand({
    dmgPath,
    notarizationMethod: signing.notarizationMethod,
    env: process.env,
    apiKeyPath: signing.apiKeyPath,
  });
  const submitted = runCommand(request.command, request.args, { secrets: request.secrets });

  let status = null;
  try {
    const parsed = JSON.parse(submitted.stdout);
    if (typeof parsed?.status === 'string') status = parsed.status;
  } catch {
    // The explicit status check below fails closed when notarytool did not return JSON.
  }
  if (status !== 'Accepted') {
    block([
      `Apple notarization of the DMG did not report status "Accepted"` +
        `${status ? ` (got ${JSON.stringify(status)})` : ' (unexpected notarytool output)'}. ` +
        'Refusing to upload; inspect the notarytool result before retrying.',
    ]);
  }

  runCommand('xcrun', ['stapler', 'staple', dmgPath]);
  console.log('  notarized and stapled: DMG');
}

function stageAssets({ bundle, names, notes, version, arch }) {
  fs.mkdirSync(STAGE_ROOT, { recursive: true });
  const stageDir = fs.mkdtempSync(path.join(STAGE_ROOT, `${version}-${arch}-`));
  const signature = fs.readFileSync(bundle.signaturePath, 'utf8').trim();
  if (signature === '') throw new Error(`Updater signature ${bundle.signaturePath} is empty.`);

  const pubDate = new Date().toISOString();
  const manifest = buildLatestJson({
    version,
    notes,
    pubDate,
    arch,
    signature,
    tag: version,
  });
  const assetPaths = [
    path.join(stageDir, names.dmg),
    path.join(stageDir, names.updater),
    path.join(stageDir, names.updaterSignature),
    path.join(stageDir, names.manifest),
  ];

  fs.copyFileSync(bundle.dmgPath, assetPaths[0]);
  fs.copyFileSync(bundle.archivePath, assetPaths[1]);
  fs.copyFileSync(bundle.signaturePath, assetPaths[2]);
  fs.writeFileSync(assetPaths[3], serializeLatestJson(manifest), 'utf8');

  const notesPath = path.join(stageDir, 'release-notes.md');
  fs.writeFileSync(notesPath, `${notes}\n`, 'utf8');
  for (const assetPath of assetPaths) {
    if (!isNonEmptyFile(assetPath)) throw new Error(`Staged asset ${assetPath} is missing or empty.`);
  }

  return { stageDir, assetPaths, notesPath, manifest, pubDate };
}

function createDraftRelease({ tag, headSha, assetPaths, notesPath }) {
  const result = runCommand('gh', [
    'release',
    'create',
    tag,
    ...assetPaths,
    '--repo',
    REPOSITORY,
    '--title',
    tag,
    '--notes-file',
    notesPath,
    '--draft',
    '--target',
    headSha,
  ]);
  return result.stdout.trim();
}

function printNextSteps({ tag, url }) {
  console.log('\nDraft release created (NOT published).');
  console.log(`  URL: ${url}`);
  console.log('\nNext steps:');
  console.log('  1. Review the draft release, notes, and every uploaded asset at the URL above.');
  console.log(`     gh release view ${tag} --repo ${REPOSITORY} --json isDraft,url,tagName,assets`);
  console.log(
    '  2. Publishing is intentionally NOT performed by this script. Only after the maintainer gives ' +
      'separate explicit confirmation, follow .skills/publish-release/SKILL.md and run:',
  );
  console.log(`       gh release edit ${tag} --repo ${REPOSITORY} --draft=false`);
  console.log(
    '  3. A draft is not served by /releases/latest/download/latest.json; the updater manifest and assets ' +
      'go live only after publishing.',
  );
  console.log('  4. Never publish this commit again or reuse this version/tag.');
}

function parseCli() {
  try {
    return parseArgs({
      args: process.argv.slice(2),
      options: {
        'dry-run': { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
      allowPositionals: false,
      strict: true,
    }).values;
  } catch (error) {
    throw new Error(`${error.message}\n\n${USAGE}`);
  }
}

async function main(options) {
  if (process.platform !== 'darwin') block(['release:macos only runs locally on macOS.']);

  const gitState = readGitState();
  const localSource = evaluateReleaseSource({
    ciSet: ciIsSet(),
    branch: gitState.branch,
    worktreeStatus: gitState.worktreeStatus,
    repository: REPOSITORY,
    headSha: gitState.headSha,
    mainSha: gitState.headSha,
    releaseSha: gitState.headSha,
  });
  if (!localSource.ok) block(localSource.problems);

  const packageText = readText(FILES.packageJson, 'package.json');
  const cargoText = readText(FILES.cargoToml, 'src-tauri/Cargo.toml');
  const tauriConfigText = readText(FILES.tauriConfig, 'src-tauri/tauri.conf.json');
  const version = resolveAppVersion({
    packageVersion: extractPackageVersion(packageText),
    tauriVersion: extractTauriVersion(tauriConfigText),
    cargoVersion: parseCargoPackageVersion(cargoText),
  });
  const notes = extractChangelogNotes(readText(FILES.changelog, 'CHANGELOG.md'), version);

  let tauriConfig;
  try {
    tauriConfig = JSON.parse(tauriConfigText);
  } catch (error) {
    throw new Error(`src-tauri/tauri.conf.json is not valid JSON: ${error.message}`);
  }
  const productName =
    typeof tauriConfig.productName === 'string' && tauriConfig.productName.trim() !== ''
      ? tauriConfig.productName
      : 'Colima Manager';

  const arch = nodeArchToTauriArch(process.arch);
  const names = releaseAssetNames(version, arch);
  const repository = getRepositorySlug();

  const remote = await runRemoteGuards({ gitState, repository, version });
  if (!remote.ok) block(remote.problems);

  const signing = checkSigningPreflight();
  printPreflight({
    gitState,
    repository,
    version,
    notes,
    arch,
    names,
    latestPublished: remote.versionOrder.latestPublished,
    gate: remote.gate,
    signing,
  });

  if (options['dry-run']) {
    console.log('\nDry run only: guards passed. No build, tag, or GitHub write was performed.');
    return;
  }

  console.log('\nBuilding the signed, notarized app and DMG with pnpm build:macos ...');
  const buildStartedAt = Date.now();
  runCommand('pnpm', ['build:macos'], { env: signing.buildEnv, inherit: true });

  const bundle = locateBundleArtifacts({ productName, version, arch, buildStartedAt });
  notarizeAndStapleDmg({ dmgPath: bundle.dmgPath, signing });
  verifySignedBundle(bundle);
  const staged = stageAssets({ bundle, names, notes, version, arch });

  console.log(`\nStaged upload assets in ${staged.stageDir}`);
  for (const assetPath of staged.assetPaths) {
    console.log(`  - ${path.basename(assetPath)} (${fs.statSync(assetPath).size} bytes)`);
  }

  const gitStateAfterBuild = readGitState();
  if (gitStateAfterBuild.headSha !== gitState.headSha) {
    block([
      `HEAD moved during the build (${gitState.headSha} -> ${gitStateAfterBuild.headSha}); the staged artifacts ` +
        'do not match the release commit. Refusing to upload.',
    ]);
  }
  const recheck = await runRemoteGuards({ gitState: gitStateAfterBuild, repository, version });
  if (!recheck.ok) {
    block([
      'Release state changed while building, or the staged directory is not gitignored; refusing to upload.',
      ...recheck.problems,
    ]);
  }

  let createOutput;
  try {
    createOutput = createDraftRelease({
      tag: version,
      headSha: gitState.headSha,
      assetPaths: staged.assetPaths,
      notesPath: staged.notesPath,
    });
  } catch (error) {
    try {
      const partial = listReleases().filter((release) => release.tag_name === version);
      for (const release of partial) {
        console.error(
          `A release entry for ${version} exists after the failed create: ${release.html_url ?? '(no URL)'} ` +
            `(draft=${release.draft}). Inspect it before retrying.`,
        );
      }
    } catch {
      // The original create error is the actionable failure.
    }
    throw new Error(
      `Could not create the draft release for ${version}.\n${error.message}\n` +
        'Inspect the GitHub releases page before retrying; a partial draft may exist. This script never deletes, overwrites, or force-pushes.',
    );
  }
  console.log(`\ngh release create returned: ${createOutput || '(no URL output)'}`);

  const releasesAfter = listReleases();
  const matching = releasesAfter.filter((release) => release.tag_name === version);
  if (matching.length !== 1) {
    block([
      `gh release create succeeded but the release list has ${matching.length} entries for tag ${version}. ` +
        'Do not retry blindly; inspect the GitHub releases page and clean up manually.',
    ]);
  }
  const draft = matching[0];
  const draftUrl = draft.html_url ?? createOutput;
  console.log(`Draft URL: ${draftUrl}`);

  const afterProblems = [];
  if (draft.draft !== true) {
    afterProblems.push(
      `Release ${version} exists but is not a draft. This script only creates drafts; inspect the release immediately.`,
    );
  }

  let draftTarget;
  try {
    draftTarget = await resolveReleaseTarget({ release: draft, resolveTagCommit, resolveCommitish });
  } catch (error) {
    afterProblems.push(`Could not resolve the newly created draft's target commit: ${error.message}`);
  }
  if (draftTarget && draftTarget.sha !== gitState.headSha) {
    afterProblems.push(
      `Newly created draft resolves to ${draftTarget.sha}, not HEAD ${gitState.headSha}. Do not publish it; inspect it manually.`,
    );
  }

  const uploadedAssets = new Map((Array.isArray(draft.assets) ? draft.assets : []).map((asset) => [asset.name, asset]));
  for (const name of Object.values(names)) {
    const asset = uploadedAssets.get(name);
    if (!asset) {
      afterProblems.push(`Uploaded draft is missing expected asset "${name}".`);
    } else if (typeof asset.size === 'number' && asset.size <= 0) {
      afterProblems.push(`Uploaded draft asset "${name}" is empty.`);
    }
  }

  if (afterProblems.length === 0) {
    const tagsAfter = listTags();
    const afterConflicts = await inspectReleaseConflicts({
      releases: releasesAfter.filter((release) => release.id !== draft.id),
      headSha: gitState.headSha,
      intendedTag: null,
      tags: tagsAfter,
      ignoreTagNames: [version],
      resolveTagCommit,
      resolveCommitish,
    });
    if (!afterConflicts.ok) {
      afterProblems.push(...afterConflicts.problems.map((problem) => `Post-create verification: ${problem}`));
    }
  }

  if (afterProblems.length > 0) {
    block([
      `Draft ${draftUrl} was created, but post-create verification failed. Do not publish it until resolved.`,
      ...afterProblems,
    ]);
  }

  printNextSteps({ tag: version, url: draftUrl });
}

let options;
try {
  options = parseCli();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

if (options?.help) {
  console.log(USAGE);
} else if (options) {
  try {
    await main(options);
  } catch (error) {
    console.error('\nRelease blocked. Nothing was published.\n');
    const problems = error?.releaseProblems ?? [error?.message ?? String(error)];
    for (const problem of problems) console.error(`- ${problem}`);
    process.exitCode = 1;
  }
}
