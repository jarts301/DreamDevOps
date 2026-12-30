// The "Release label" check: is a pull request ready to become part of a release?
//
// - It has exactly one release label, which says what kind of version its merge makes.
// - `release: breaking` says what to do in the description's "Upgrading" section.
// - A new migration says in the "Rollback" section whether the previous version can still run.
//
// See "How the number is decided" and "Rollback" in docs/branching-release-ci-plan.md.
//
//   node tools/release/check-label.ts <pull-request.json> <base commit>
//
// The file is the pull request as GitHub's API returns it. New migrations are the ones in the
// working tree's commit that aren't in the base commit.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

export const LABELS = ['release: breaking', 'release: feature', 'release: fix', 'release: none'] as const;

export interface PullRequest {
  readonly labels: readonly string[];
  readonly body: string | null;
  /** Every file the pull request adds. */
  readonly addedFiles: readonly string[];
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
  if (chosen.includes('release: breaking') && section(pull.body, 'Upgrading') === '') {
    found.push("A 'release: breaking' pull request says what people running the platform must do, in its description's '## Upgrading' section. It is empty or missing.");
  }
  const migrations = pull.addedFiles.filter(isMigration);
  if (migrations.length > 0 && section(pull.body, 'Rollback') === '') {
    found.push(`The pull request adds a migration (${migrations.join(', ')}), so its description's '## Rollback' section says whether the previous version can run on the changed database. It is empty or missing.`);
  }
  return found;
}

function main(file: string | undefined, base: string | undefined): void {
  if (file === undefined || base === undefined) {
    throw new Error('Usage: node tools/release/check-label.ts <pull-request.json> <base commit>');
  }
  const pull = JSON.parse(readFileSync(file, 'utf8')) as { labels: { name: string }[]; body: string | null };
  // A renamed migration counts as added: the database runs it under its new name.
  const added = execFileSync('git', ['diff', '--name-only', '--no-renames', '--diff-filter=A', base, 'HEAD'], { encoding: 'utf8' });
  const labels = pull.labels.map((label) => label.name);
  const found = problems({ labels, body: pull.body, addedFiles: added.split('\n').filter((line) => line !== '') });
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
