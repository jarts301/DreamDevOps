import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { type PullRequest, isMigration, problems, section } from './check-label.ts';
import { lineOf } from './version.ts';

const MIGRATION = 'apps/api/src/builds/migrations/0035_add_column.sql';
const TEMPLATE = readFileSync(new URL('../../.github/pull_request_template.md', import.meta.url), 'utf8');

const line = (base: string, head: string) => ({ base: lineOf(`{"version":"${base}"}`), head: lineOf(`{"version":"${head}"}`) });

const check = (labels: string[], body: string | null = null, addedFiles: string[] = [], rest: Partial<PullRequest> = {}) =>
  problems({ labels, body, addedFiles, changedReleasedMigrations: [], line: line('0.2.0', '0.3.0'), ...rest });

test('one release label passes, beside other labels', () => {
  for (const label of ['release: feature', 'release: fix', 'release: none']) {
    assert.deepEqual(check([label, 'documentation']), [], label);
  }
});

test('no release label fails, and lookalikes do not count', () => {
  for (const labels of [[], ['bug'], ['release:fix', 'Release: fix', 'release']]) {
    const found = check(labels);
    assert.equal(found.length, 1);
    assert.match(found[0] ?? '', /no release label.*'release: fix'/);
  }
});

test('two release labels fail', () => {
  assert.match(check(['release: fix', 'release: feature']).join(), /more than one/);
});

test('a breaking change needs upgrade notes', () => {
  assert.deepEqual(check(['release: breaking'], '## Upgrading\n\nSet `NEW_SETTING`.'), []);
  for (const body of [null, '', '## What changes\n\nA change.', '## Upgrading\n\n## Rollback\n\nYes.', TEMPLATE]) {
    const found = check(['release: breaking'], body);
    assert.equal(found.length, 1);
    assert.match(found[0] ?? '', /Upgrading/);
  }
});

test('a breaking change raises the version line', () => {
  const breaking = (base: string, head: string) => check(['release: breaking'], '## Upgrading\n\nSteps.', [], { line: line(base, head) });
  assert.deepEqual(breaking('0.2.0', '0.3.0'), []);
  assert.deepEqual(breaking('0.9.0', '1.0.0'), []);
  assert.match(breaking('0.2.0', '0.2.0').join(), /from 0\.2\.0 to 0\.3\.0\. It is 0\.2\.0/);
  assert.match(breaking('0.2.0', '0.2.1').join(), /to 0\.3\.0/);
  assert.match(breaking('1.3.0', '1.4.0').join(), /to 2\.0\.0/);
  assert.match(breaking('', '0.3.0').join(), /can't be read before/);
  assert.match(breaking('0.2.0', '').join(), /can't be read after/);
  assert.deepEqual(check(['release: feature'], null, [], { line: line('0.2.0', '0.2.0') }), []);
});

test('a released migration cannot change, whatever the label', () => {
  for (const label of ['release: fix', 'release: none']) {
    assert.match(check([label], null, [], { changedReleasedMigrations: [MIGRATION] }).join(), /already in a release .*0035_add_column\.sql/);
  }
});

test('a new migration needs a word on rollback, whatever the label', () => {
  for (const label of ['release: feature', 'release: none']) {
    assert.deepEqual(check([label], '## Rollback\n\nYes, the column is optional.', [MIGRATION]), []);
    for (const body of [null, TEMPLATE]) {
      assert.match(check([label], body, [MIGRATION]).join(), /0035_add_column\.sql.*Rollback/);
    }
  }
});

test('every problem is reported at once', () => {
  assert.equal(check([], '', [MIGRATION]).length, 2);
  assert.equal(check(['release: breaking'], '', [MIGRATION]).length, 2);
});

test('only SQL files in the platform\'s migration folders are migrations', () => {
  assert.ok(isMigration(MIGRATION));
  assert.ok(isMigration('packages/shared-kernel/migrations/0004_x.sql'));
  assert.ok(!isMigration('apps/api/src/builds/migrations/README.md'));
  assert.ok(!isMigration('blueprints/a/1.0.0/files/src/migrations/0001_x.sql'));
  assert.ok(!isMigration('infra/local/postgres/init.sql'));
});

test('a section keeps its sub-headings and ends at the next heading of its level', () => {
  const body = '## Upgrading\r\n\r\n### From 0.2\r\n\r\nSteps.\r\n\r\n## Rollback\r\n\r\nYes.';
  assert.equal(section(body, 'Upgrading'), '### From 0.2\n\nSteps.');
  assert.equal(section(body, 'rollback'), 'Yes.');
  assert.equal(section('### upgrading ###\nSteps.\n## Next', 'Upgrading'), 'Steps.');
  assert.equal(section('## Upgrading agents\n\nSteps.', 'Upgrading'), '');
  assert.equal(section('## Upgrading\n<!-- Only for\nbreaking. -->\n', 'Upgrading'), '');
});
