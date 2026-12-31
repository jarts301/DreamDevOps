// The "Release label" check: is a pull request ready to become part of a release?
//
// - It has exactly one release label, which says what kind of version its merge makes.
// - `release: breaking` raises the version line in the root package.json, and says what to do in
//   the description's "Upgrading" section.
// - A new migration says in the "Rollback" section whether the previous version can still run.
// - A migration that is in a release, even a beta, stays as it is: databases have already run it.
//
// See "How the number is decided" and "Rollback" in docs/branching-release-ci-plan.md.
//
//   node tools/release/check-label.ts <pull-request.json> <base commit>
//
// The file is the pull request as GitHub's API returns it. The changes are the ones between the
// base commit and the one checked out, and the releases are the repository's tags.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { LABELS, type Version, format, lineOf, raisesLine, releaseTags } from './version.ts';

export interface PullRequest {
  readonly labels: readonly string[];
  readonly body: string | null;
  /** Every file the pull request adds. */
  readonly addedFiles: readonly string[];
  /** The migrations it edits or deletes that a release has. */
  readonly changedReleasedMigrations: readonly string[];
  /** The version line before and after it. Null when it can't be read. */
  readonly line: { readonly base: Version | null; readonly head: Version | null };
}

/** The text under a heading, up to the next heading of its level or above, without comments. */
export function section(body: string | null, title: string): string {
  const lines = (body ?? '').replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/);
  const level = (line: string) => /^(#{1,6})\s/.exec(line)?.[1]?.length ?? null;
  const start = lines.findIndex(
    (line) => level(line) !== null && line.replace(/^#+\s+|\s*#*\s*$/g, '').toLowerCase() === title.toLowerCase(),
  );
  if (start === -1) {
    return '';
  }
  const own = level(lines[start] ?? '') ?? 1;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => (level(line) ?? Infinity) <= own);
  return (end === -1 ? rest : rest.slice(0, end)).join('\n').trim();
}

export function isMigration(file: string): boolean {
  return /^(apps|packages)\/.*\/migrations\/[^/]+\.sql$/.test(file);
}

/** What is wrong with the pull request. Empty when it passes. */
export function problems(pull: PullRequest): string[] {
  const found: string[] = [];
  const chosen = LABELS.filter((label) => pull.labels.includes(label));
  if (chosen.length === 0) {
    found.push(`The pull request has no release label. Add one of: ${LABELS.map((label) => `'${label}'`).join(', ')}.`);
  } else if (chosen.length > 1) {
    found.push(`The pull request has more than one release label: ${chosen.map((label) => `'${label}'`).join(', ')}. Keep one.`);
  }
  if (chosen.includes('release: breaking')) {
    const { base, head } = pull.line;
    if (base === null || head === null) {
      found.push(`The version in the root package.json can't be read ${base === null ? 'before' : 'after'} the pull request.`);
    } else if (!raisesLine(base, head)) {
      const wanted = base.major === 0 ? { ...base, minor: base.minor + 1, patch: 0 } : { ...base, major: base.major + 1, minor: 0, patch: 0 };
      found.push(`A 'release: breaking' pull request raises the version in the root package.json, here from ${format(base)} to ${format(wanted)}. It is ${format(head)}. Run: npm version ${format(wanted)} --no-git-tag-version`);
    }
  }
  if (chosen.includes('release: breaking') && section(pull.body, 'Upgrading') === '') {
    found.push("A 'release: breaking' pull request says what people running the platform must do, in its description's '## Upgrading' section. It is empty or missing.");
  }
  const migrations = pull.addedFiles.filter(isMigration);
  if (migrations.length > 0 && section(pull.body, 'Rollback') === '') {
    found.push(`The pull request adds a migration (${migrations.join(', ')}), so its description's '## Rollback' section says whether the previous version can run on the changed database. It is empty or missing.`);
  }
  if (pull.changedReleasedMigrations.length > 0) {
    found.push(`The pull request edits or deletes a migration that is already in a release (${pull.changedReleasedMigrations.join(', ')}). Databases have already run it, so add a new migration instead.`);
  }
  return found;
}

function git(...args: string[]): string {
  return execFileSync('git', args, { encoding: 'utf8' });
}

/** The files with these kinds of change. A renamed file counts as deleted and added. */
function changed(base: string, kinds: string): string[] {
  return git('-c', 'core.quotePath=false', 'diff', '--name-only', '--no-renames', `--diff-filter=${kinds}`, base, 'HEAD').split('\n').filter((line) => line !== '');
}

function inARelease(files: readonly string[]): string[] {
  return files.length === 0 ? [] : files.filter((file) => releaseTags().some((tag) => git('ls-tree', '--name-only', tag, '--', file) !== ''));
}

function main(file: string | undefined, base: string | undefined): void {
  if (file === undefined || base === undefined) {
    throw new Error('Usage: node tools/release/check-label.ts <pull-request.json> <base commit>');
  }
  const pull = JSON.parse(readFileSync(file, 'utf8')) as { labels: { name: string }[]; body: string | null };
  const labels = pull.labels.map((label) => label.name);
  const found = problems({
    labels,
    body: pull.body,
    // A renamed migration counts as new: the database runs it under its new name.
    addedFiles: changed(base, 'A'),
    changedReleasedMigrations: inARelease(changed(base, 'MTD').filter(isMigration)),
    line: { base: lineOf(git('show', `${base}:package.json`)), head: lineOf(git('show', 'HEAD:package.json')) },
  });
  for (const problem of found) {
    console.log(`::error::${problem}`);
  }
  if (found.length > 0) {
    process.exitCode = 1;
  } else {
    console.log(`Ready: '${LABELS.find((label) => labels.includes(label))}'.`);
  }
}

if (import.meta.main) {
  main(process.argv[2], process.argv[3]);
}
