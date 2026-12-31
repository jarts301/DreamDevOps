import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { type Label, type Version, lineOf, nextVersion, parseTag, parseVersion, promotion, raisesLine, strongestLabel } from './version.ts';

const FIX = 'release: fix';

function version(text: string): Version {
  const parsed = parseVersion(text);
  assert.ok(parsed);
  return parsed;
}
const next = (line: string, tags: string[], label: Label = FIX) => nextVersion(version(line), tags, label);

test('betas count up from the highest one', () => {
  assert.equal(next('0.3.0', []), '0.3.0-beta.1');
  assert.equal(next('0.3.0', ['v0.3.0-beta.1', 'v0.3.0-beta.2']), '0.3.0-beta.3');
  assert.equal(next('0.3.0', ['v0.3.0-beta.10', 'v0.3.0-beta.9']), '0.3.0-beta.11');
});

test('after a stable comes the next patch', () => {
  assert.equal(next('0.3.0', ['v0.3.0-beta.1', 'v0.3.0-beta.2', 'v0.3.0']), '0.3.1-beta.1');
  assert.equal(next('0.3.0', ['v0.3.0', 'v0.3.1', 'v0.3.2', 'v0.3.3-beta.1']), '0.3.3-beta.2');
});

test('other lines do not count, and a raised line starts over', () => {
  assert.equal(next('0.3.0', ['v0.2.0', 'v0.2.1-beta.4', 'v0.4.0-beta.1']), '0.3.0-beta.1');
  assert.equal(next('0.4.0', ['v0.3.0', 'v0.3.1', 'v0.3.2-beta.3'], 'release: breaking'), '0.4.0-beta.1');
});

test("the line's own patch counts", () => {
  assert.equal(next('0.3.2', ['v0.3.0']), '0.3.2-beta.1');
});

test('tags that are not releases are ignored', () => {
  assert.equal(next('0.3.0', ['0.3.0', 'archive/t1features', 'v0.3.0-rc.1', 'v0.3', 'game-v0.3.0', 'v0.3.0x', 'v0.3.0-beta']), '0.3.0-beta.1');
});

test('every label that releases something numbers the same, and none releases nothing', () => {
  for (const label of ['release: breaking', 'release: feature', FIX] as const) {
    assert.equal(next('0.3.0', ['v0.3.0'], label), '0.3.1-beta.1');
  }
  assert.equal(next('0.3.0', ['v0.3.0-beta.1'], 'release: none'), null);
});

test('lines from 1.0 are refused', () => {
  assert.throws(() => next('1.0.0', []), /From 1\.0/);
});

test('the strongest label wins, and anything else is refused', () => {
  assert.equal(strongestLabel(['release: none', FIX, 'release: feature']), 'release: feature');
  assert.equal(strongestLabel([FIX, 'release: breaking', 'release: none']), 'release: breaking');
  assert.equal(strongestLabel(['release: none', 'release: none']), 'release: none');
  assert.throws(() => strongestLabel([FIX, 'bug']), /isn't a release label/);
  assert.throws(() => strongestLabel([]), /No release label/);
});

test('promoting a beta names its stable, the one before, and the betas to delete', () => {
  const tags = ['v0.2.0', 'v0.2.1', 'v0.3.0-beta.1', 'v0.3.0-beta.10', 'v0.3.0-beta.2', 'v0.3.1-beta.1', '0.2.0'];
  assert.deepEqual(promotion('v0.3.0-beta.2', tags), {
    stable: '0.3.0',
    previous: 'v0.2.1',
    betas: ['v0.3.0-beta.1', 'v0.3.0-beta.2', 'v0.3.0-beta.10'],
  });
  assert.deepEqual(promotion('v0.3.0-beta.1', ['v0.3.0-beta.1']), { stable: '0.3.0', previous: null, betas: ['v0.3.0-beta.1'] });
});

test('the stable before is the newest lower one, not the newest', () => {
  assert.equal(promotion('v0.3.1-beta.1', ['v0.3.0', 'v0.3.1-beta.1', 'v0.4.0', 'v0.2.9']).previous, 'v0.3.0');
});

test('promoting deletes betas left of a finished number, and keeps those of an unfinished one', () => {
  assert.deepEqual(promotion('v0.5.3-beta.2', ['v0.5.2', 'v0.5.2-beta.9', 'v0.5.3-beta.1', 'v0.5.3-beta.2']).betas, ['v0.5.2-beta.9', 'v0.5.3-beta.1', 'v0.5.3-beta.2']);
  assert.deepEqual(promotion('v0.5.0-beta.1', ['v0.4.0', 'v0.4.1-beta.1', 'v0.5.0-beta.1', 'v0.6.0-beta.1']).betas, ['v0.5.0-beta.1']);
});

test('promoting refuses what is not a beta, is missing, or is already released', () => {
  for (const tag of ['v0.3.0', '0.3.0-beta.1', 'v0.3.0-rc.1']) {
    assert.throws(() => promotion(tag, [tag]), /isn't a beta/);
  }
  assert.throws(() => promotion('v0.3.0-beta.3', ['v0.3.0-beta.1']), /There is no tag/);
  assert.throws(() => promotion('v0.3.0-beta.1', ['v0.3.0-beta.1', 'v0.3.0']), /already released/);
});

test('a new line is a new minor while 0.x, and a new major from 1.0', () => {
  const raises = (base: string, head: string) => raisesLine(version(base), version(head));
  assert.ok(raises('0.2.5', '0.3.0'));
  assert.ok(raises('0.9.0', '1.0.0'));
  assert.ok(raises('1.2.0', '2.0.0'));
  assert.ok(!raises('0.2.0', '0.2.9'));
  assert.ok(!raises('0.3.0', '0.2.0'));
  assert.ok(!raises('1.2.0', '1.3.0'));
});

test('reads tags and the line', () => {
  assert.deepEqual(parseTag('v0.3.1-beta.12'), { major: 0, minor: 3, patch: 1, beta: 12 });
  assert.equal(parseTag('0.3.0'), null);
  assert.deepEqual(lineOf('{"version":"0.12.3"}'), { major: 0, minor: 12, patch: 3, beta: null });
  assert.equal(lineOf('{"version":"0.3.0-beta.1"}'), null);
  assert.equal(lineOf('{}'), null);
});

test('the command reads the repository it runs in', () => {
  const folder = mkdtempSync(join(tmpdir(), 'release-version-'));
  try {
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: folder, stdio: 'pipe' });
    const run = (...args: string[]) => {
      const { status, stdout, stderr } = spawnSync(process.execPath, [fileURLToPath(new URL('version.ts', import.meta.url)), ...args], { cwd: folder, encoding: 'utf8' });
      return { status, stdout, stderr };
    };
    writeFileSync(join(folder, 'package.json'), '{"version":"0.2.0"}');
    git('init', '-q');
    git('add', '-A');
    git('commit', '-qm', 'Start');
    assert.deepEqual(run('--label', FIX), { status: 0, stdout: '0.2.0-beta.1\n', stderr: '' });
    assert.deepEqual(run('--label', 'release: none'), { status: 0, stdout: '', stderr: '' });
    git('tag', 'v0.2.0-beta.1');
    assert.equal(run('--label', 'release: none', '--label', FIX).stdout, '0.2.0-beta.2\n');
    assert.equal(run('--promote', 'v0.2.0-beta.1').stdout, 'stable=0.2.0\nprevious=\nbetas=v0.2.0-beta.1\n');
    git('tag', 'v0.2.0');
    assert.equal(run('--label', FIX).stdout, '0.2.1-beta.1\n');
    for (const [args, message] of [[['--label', 'fix'], /isn't a release label/], [[], /Give either/], [['--promote', 'v0.2.0-beta.1'], /already released/]] as const) {
      const { status, stdout, stderr } = run(...args);
      assert.deepEqual([status, stdout], [1, '']);
      assert.match(stderr, message);
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("the repository's own versions agree", () => {
  const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
  const root = lineOf(read('package.json'));
  assert.ok(root, 'The root package.json has a plain version');
  const lock = JSON.parse(read('package-lock.json')) as { version: string; packages: Record<string, { version: string }> };
  const rootVersion = (JSON.parse(read('package.json')) as { version: string }).version;
  assert.deepEqual([lock.version, lock.packages['']?.version], [rootVersion, rootVersion], 'package-lock.json has the root version: run npm install');

  const agent = (JSON.parse(read('apps/agent/package.json')) as { version: string }).version;
  const chart = read('charts/dreamdevops-agent/Chart.yaml');
  assert.equal(/^version: (\S+)\s*$/m.exec(chart)?.[1], agent, "The chart's version is the agent's");
  assert.equal(/^appVersion: "(\S+)"\s*$/m.exec(chart)?.[1], agent, "The chart's appVersion is the agent's");
});
