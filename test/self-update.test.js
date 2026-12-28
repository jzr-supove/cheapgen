// The new-version notice and `cheapgen update` (docs/features/self-update/spec.md).
//
// Nothing here runs npm or touches the network: the registry is faked in front of the fake fetch,
// io.exec is a fake npm, and io.packageDir is a temp folder. The harness turns the check off by
// default; make() turns it on.
//
// Many tests say "nothing happens". Each of those also shows, in the same environment, that the
// thing does happen once the one condition under test is removed.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createEnvironment, keysFor, KEYS, quoteArgs, runArgs, walkFiles } from './helpers/harness.js';
import { routesFor } from './helpers/providers.js';
import { buildIo, line, LEGACY } from './helpers/mcp.js';
import { draftEnv, makeDraft, finishOk } from './helpers/draft.js';
import {
  REGISTRY_URL, OLD, NEW, NOTICE, noticeFor, MINUTE, HOUR, DAY, pause, answers, intercept, skillFiles, writeTree, readTree,
  makePackage, make, slow, makeUpdate, fakeNpm, runDirect, statePath, iso, writeState, readState, advance,
} from './helpers/self-update.js';

const MINI = ['seedance-2.0-mini', '--res', '480p', '--duration', '5'];
const INSTALL = ['install', '-g', `cheapgen@${NEW}`, '--no-fund', '--no-audit'];
const stale = (e, extra = {}) => ({ checkedAt: iso(e, -25 * HOUR), latest: NEW, ...extra });
const fresh = (e, extra = {}) => ({ checkedAt: iso(e, -HOUR), latest: NEW, ...extra });

/** A command that succeeded and printed no notice and nothing else on stderr. */
function quiet(r, what = '') {
  assert.equal(r.code, 0, `${what} ${r.stdout}${r.stderr}`);
  assert.equal(r.stderr, '', what);
}

// ---------------------------------------------------------------------------------------------
// The request

describe('the version request', () => {
  test('one anonymous GET of the registry, with no key, body or anything about the user', async (t) => {
    const e = make(t);
    const r = await slow(e);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(e.reg.calls.length, 1);
    const [c] = e.reg.calls;
    assert.equal(c.url, REGISTRY_URL);
    assert.equal(c.method, 'GET');
    assert.equal(c.body, undefined);
    for (const name of ['authorization', 'x-api-key', 'cookie']) assert.ok(!(name in c.headers), name);
    const sent = JSON.stringify([c.url, c.headers]);
    for (const secret of [...Object.values(KEYS), e.home, e.cwd]) assert.ok(!sent.includes(secret), `sent ${secret}`);
  });

  test('a successful check is recorded in ~/.cheapgen/cache/version.json', async (t) => {
    const e = make(t);
    await slow(e);
    const state = readState(e);
    assert.equal(state.latest, NEW);
    assert.equal(Date.parse(state.checkedAt), e.clock.ms);
    assert.equal(Date.parse(state.notifiedAt), e.clock.ms);
    assert.equal(state.failedAt, undefined);
  });
});

// ---------------------------------------------------------------------------------------------
// Which commands check

describe('commands that check', () => {
  const kie = () => routesFor({ kie: {} });
  const CASES = [
    ['providers', ['providers'], {}],
    ['quote', quoteArgs(...MINI), {}],
    ['run', runArgs(...MINI, '--dry-run'), {}],
    ['status', ['status', 'kie:task_kie_001'], {}],
    ['wait', ['wait', 'kie:task_kie_001', '--no-download'], {}],
    ['cancel', ['cancel', 'replicate:pred_1'], { env: keysFor('replicate'),
      routes: [{ method: 'POST', url: 'https://api.replicate.com/v1/predictions/pred_1/cancel',
        json: { id: 'pred_1', status: 'canceled' } }] }],
    ['prices', ['prices'], {}],
    ['prices --check', ['prices', 'seedance-2.0-mini', '--check'], { routes: [...kie(),
      { method: '*', url: /^https:\/\//, status: 503, body: 'down' }] }],
  ];
  for (const [what, argv, options] of CASES) {
    test(`cheapgen ${what}`, async (t) => {
      const e = make(t, options);
      const r = await e.run(argv);
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.equal(e.reg.calls.length, 1);
    });
  }

  test('cheapgen finish', async (t) => {
    const pkg = makePackage(t);
    const e = draftEnv(t, ['kie'], { packageDir: pkg.dir });
    const reg = intercept(e);
    const draft = await makeDraft(e, 'kie', '--duration', '5');
    assert.equal(reg.calls.length, 0, 'the check was off while the draft was made');
    e.env.CHEAPGEN_UPDATE_CHECK = '1';
    await finishOk(e, draft.job, '--res', '1080p', '--yes');
    assert.equal(reg.calls.length, 1);
  });
});

describe('commands that never check and never show the notice', () => {
  const CASES = [['models'], ['models', '--search', 'seedream'], ['spend'], ['config', 'show'], ['config', 'list'], ['config', 'path'],
    ['config', 'set', 'maxCostPerRun', '0.5'], ['config', 'get-key', 'kie'], ['skill', 'path'], ['skill', 'install', '--agent', 'claude'],
    ['--help'], ['help'], [], ['--version'], ['providers', '--help'], ['providers', '--version']];
  for (const argv of CASES) {
    test(`cheapgen ${argv.join(' ') || '(no arguments)'}`, async (t) => {
      const e = make(t);
      writeState(e, stale(e));                 // a check is due and a newer version is known
      const r = await e.run(argv);
      assert.equal(e.reg.calls.length, 0);
      assert.doesNotMatch(r.stdout + r.stderr, /is available/);
      const control = await slow(e);
      assert.equal(control.stderr, NOTICE);
      assert.equal(e.reg.calls.length, 1);
    });
  }

  test('cheapgen mcp, including a quote through it', async (t) => {
    const e = make(t);
    writeState(e, stale(e));
    const { main } = await import('../src/cli/main.js');
    const { io, out } = buildIo(e);
    io.packageDir = e.pkg.dir;
    io.mcpInput = (async function* input() {
      yield line({ jsonrpc: '2.0', id: 1, method: 'initialize',
        params: { protocolVersion: LEGACY, capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
      yield line({ jsonrpc: '2.0', id: 2, method: 'tools/call',
        params: { name: 'quote', arguments: { model: 'seedance-2.0-mini', resolution: '480p', duration: 5 } } });
      await pause(150);
    }());
    assert.equal(await main(['mcp'], io), 0);
    e.fake.assertClean();
    assert.match(out.stdout, /quoteId/, 'the quote tool ran');
    assert.equal(e.reg.calls.length, 0);
    assert.doesNotMatch(out.stdout + out.stderr, /is available/);
    assert.equal((await slow(e)).stderr, NOTICE, 'control: a CLI command does show it');
  });
});

// ---------------------------------------------------------------------------------------------
// Timing

describe('at most one check a day', () => {
  test('no request 23h59m after a check; a request 24h01m after it', async (t) => {
    const e = make(t);
    await slow(e);
    advance(e, 23 * HOUR + 59 * MINUTE);
    await slow(e);
    assert.equal(e.reg.calls.length, 1);
    advance(e, 2 * MINUTE);
    await slow(e);
    assert.equal(e.reg.calls.length, 2);
  });

  const FAILURES = {
    'the fetch throws': answers.fails(new TypeError('fetch failed')),
    'the request times out': answers.fails(new DOMException('timed out', 'TimeoutError')),
    'HTTP 500 with a good body': answers.json({ version: NEW }, 500),
    'HTTP 404 with a good body': answers.json({ version: NEW }, 404),
    'a body that is not JSON': answers.text('<html>rate limited</html>'),
    'an empty body': answers.text(''),
    'JSON without a version': answers.json({ name: 'cheapgen' }),
    'JSON null': answers.json(null),
  };
  for (const [what, answer] of Object.entries(FAILURES)) {
    test(`${what}: one try, silent, recorded, and no new try for an hour`, async (t) => {
      const e = make(t, { answer });
      const off = await make(t, { env: { CHEAPGEN_UPDATE_CHECK: '0' } }).run(['providers']);
      const r = await slow(e);
      quiet(r);
      assert.equal(r.stdout, off.stdout);
      assert.equal(e.reg.calls.length, 1, 'no retries');
      assert.equal(Date.parse(readState(e).failedAt), e.clock.ms);
      assert.equal(readState(e).latest, undefined);

      advance(e, 59 * MINUTE);
      quiet(await slow(e));
      assert.equal(e.reg.calls.length, 1, 'still inside the hour');
      advance(e, 2 * MINUTE);
      e.reg.answer = answers.version(NEW);
      const later = await slow(e);
      assert.equal(e.reg.calls.length, 2);
      assert.equal(later.stderr, NOTICE);
    });
  }

  test('a failed check keeps the known version, which is still announced', async (t) => {
    const e = make(t, { answer: answers.fails(new TypeError('fetch failed')) });
    writeState(e, { checkedAt: iso(e, -400 * DAY), latest: NEW });
    const r = await slow(e);
    assert.equal(e.reg.calls.length, 1);
    assert.equal(r.stderr, NOTICE, 'a cached version of any age counts');
    assert.equal(readState(e).latest, NEW);
  });

  for (const field of ['checkedAt', 'failedAt']) {
    test(`a ${field} in the future counts as no time`, async (t) => {
      const e = make(t);
      writeState(e, { [field]: iso(e, HOUR) });
      await slow(e);
      assert.equal(e.reg.calls.length, 1);
    });

    test(`control: a ${field} a few minutes ago stops the request`, async (t) => {
      const e = make(t);
      writeState(e, { [field]: iso(e, -5 * MINUTE) });
      quiet(await slow(e));
      assert.equal(e.reg.calls.length, 0);
      advance(e, DAY);
      await slow(e);
      assert.equal(e.reg.calls.length, 1);
    });
  }
});

describe('it never delays a command', () => {
  for (const [what, argv] of [['a command that asks a provider', ['providers']], ['a command that asks nobody', ['prices']]]) {
    test(`${what}: a check that never answers is aborted when the command is done`, async (t) => {
      const e = make(t, { answer: answers.never });
      const started = performance.now();
      const r = await e.run(argv);
      assert.ok(performance.now() - started < 1_500, `took ${Math.round(performance.now() - started)} ms`);
      quiet(r);
      assert.equal(e.reg.calls.length, 1, 'the check was started');
      assert.equal(e.reg.calls[0].signal?.aborted, true, 'and aborted');
    });
  }

  for (const [what, answer] of [['no answer', answers.never], ['an answer whose body never ends', answers.neverBody]]) {
    test(`${what}: aborting is not a failure, and the next command tries again`, async (t) => {
      const e = make(t, { answer });
      await slow(e);
      await pause(30);                        // anything the aborted check still does happens now
      assert.equal(e.reg.calls.length, 1);
      assert.equal(readState(e).failedAt, undefined);
      assert.equal(readState(e).checkedAt, undefined);
      e.reg.answer = answers.version(NEW);
      const r = await slow(e);
      assert.equal(e.reg.calls.length, 2);
      assert.equal(r.stderr, NOTICE);
    });
  }

  test('an aborted check keeps the cache, and the cached version is announced', async (t) => {
    const e = make(t, { answer: answers.never });
    writeState(e, stale(e));
    const r = await slow(e);
    await pause(30);
    assert.equal(e.reg.calls.length, 1);
    assert.equal(r.stderr, NOTICE);
    assert.equal(readState(e).latest, NEW);
    assert.equal(readState(e).failedAt, undefined);
  });
});

// ---------------------------------------------------------------------------------------------
// The notice

describe('the notice', () => {
  test('one line on stderr with the exact text; stdout and the exit code are as without the check', async (t) => {
    for (const flags of [[], ['--json']]) {
      const off = await slow(make(t, { env: { CHEAPGEN_UPDATE_CHECK: '0' } }), ...flags);
      const on = await slow(make(t), ...flags);
      quiet(off);
      assert.equal(on.code, off.code);
      assert.equal(on.stdout, off.stdout);
      assert.equal(on.stderr, `cheapgen ${NEW} is available (you have ${OLD}). Run: cheapgen update\n`);
    }
  });

  test('it comes after the command\'s own output', async (t) => {
    const e = make(t);
    const r = await runDirect(e, ['providers']);
    assert.equal(r.code, 0, r.stderr);
    assert.ok(r.log.some(([stream]) => stream === 'stdout'));
    assert.deepEqual(r.log.at(-1), ['stderr', NOTICE]);
    assert.equal(r.stderr, NOTICE);
  });

  const FAILED = [
    ['a usage error', ['quote', 'no-such-model'], {}, 2],
    ['no keys', ['providers'], { env: { KIE_API_KEY: undefined } }, 3],
    ['a failed job, checked during this command', ['wait', 'kie:task_kie_001', '--no-download'],
      { routes: routesFor({ kie: { states: ['fail'] } }), noCache: true }, 6],
  ];
  for (const [what, argv, { noCache, ...options }, code] of FAILED) {
    for (const flags of [[], ['--json']]) {
      test(`after a command that failed (${what}) ${flags.join('')}`, async (t) => {
        const offEnv = make(t, { ...options, env: { ...options.env, CHEAPGEN_UPDATE_CHECK: '0' } });
        const off = await offEnv.run([...argv, ...flags]);
        const e = make(t, options);
        if (!noCache) writeState(e, fresh(e));
        const on = await e.run([...argv, ...flags]);
        assert.equal(off.code, code, off.stdout + off.stderr);
        assert.equal(on.code, code);
        assert.equal(on.stdout, off.stdout);
        assert.equal(on.stderr, off.stderr + NOTICE);
      });
    }
  }

  test('a version from the cache is announced without a request', async (t) => {
    const e = make(t);
    writeState(e, fresh(e));
    assert.equal((await slow(e)).stderr, NOTICE);
    assert.equal(e.reg.calls.length, 0);
  });

  test('once in 24 hours', async (t) => {
    const e = make(t);
    assert.equal((await slow(e)).stderr, NOTICE);
    advance(e, HOUR);
    quiet(await slow(e));
    advance(e, 22 * HOUR + 59 * MINUTE);
    quiet(await slow(e));
    advance(e, 2 * MINUTE);
    assert.equal((await slow(e)).stderr, NOTICE);
  });

  test('a new check does not forget when the notice was last shown', async (t) => {
    const e = make(t, { answer: answers.version('0.7.2') });
    writeState(e, stale(e, { notifiedAt: iso(e, -HOUR) }));
    quiet(await slow(e));
    assert.equal(e.reg.calls.length, 1);
    assert.equal(readState(e).latest, '0.7.2');
    advance(e, 23 * HOUR + MINUTE);
    assert.equal((await slow(e)).stderr, `${noticeFor('0.7.2')}\n`);
  });

  test('a notifiedAt in the future counts as no time', async (t) => {
    const e = make(t);
    writeState(e, fresh(e, { notifiedAt: iso(e, HOUR) }));
    assert.equal((await slow(e)).stderr, NOTICE);
  });
});

describe('versions are compared by number', () => {
  const CASES = [
    ['0.9.0', '0.10.0', true], ['0.10.0', '0.9.0', false], ['0.7.9', '0.7.10', true], ['9.0.0', '10.0.0', true],
    ['10.0.0', '9.0.0', false], ['0.99.99', '1.0.0', true], ['1.0.0', '0.99.99', false], ['0.7.0', '0.7.0', false],
    ['0.7.1', '0.7.0', false],
  ];
  for (const [have, latest, shown] of CASES) {
    test(`installed ${have}, latest ${latest}: ${shown ? 'a' : 'no'} notice`, async (t) => {
      const e = make(t, { version: have, answer: answers.version(latest) });
      const r = await slow(e);
      assert.equal(r.code, 0, r.stderr);
      assert.equal(e.reg.calls.length, 1);
      assert.equal(r.stderr, shown ? `${noticeFor(latest, have)}\n` : '');
    });
  }

  for (const have of ['0.7.0-beta.1', '0.7', 'v0.7.0', '0.7.0+local', '']) {
    test(`an installed version of ${JSON.stringify(have)} gets no notice`, async (t) => {
      const e = make(t, { version: have, answer: answers.version('9.9.9') });
      writeState(e, fresh(e, { latest: '9.9.9' }));
      quiet(await slow(e));
      e.pkg.setVersion(OLD);
      assert.equal((await slow(e)).stderr, `${noticeFor('9.9.9')}\n`, 'control: a plain version does get it');
    });
  }

  test('a package without a readable package.json: no notice and no complaint', async (t) => {
    const e = make(t);
    writeState(e, fresh(e));
    fs.rmSync(path.join(e.pkg.dir, 'package.json'));
    quiet(await slow(e));
    e.pkg.setVersion(OLD);
    assert.equal((await slow(e)).stderr, NOTICE, 'control');
  });
});

const BAD_VERSIONS = ['9.9', '9.9.9.9', 'v9.9.9', '9.9.9-beta.1', '9.9.9+build', ' 9.9.9', '9.9.9 ', '9.9.9\n', '9.9.9\r\nrun this',
  '9.9.9\u001b[31m', '\u001b]0;owned\u00079.9.9', '9.9.9\u0000', '9.9.9; rm -rf ~', '９.９.９', 'latest', '', 9, null, ['9.9.9'],
  { version: '9.9.9' }];

describe('a version that is not plain X.Y.Z is never printed', () => {
  for (const bad of BAD_VERSIONS) {
    test(`from the registry: ${JSON.stringify(bad)} is a failed check`, async (t) => {
      const e = make(t, { answer: answers.version(bad) });
      quiet(await slow(e));
      assert.equal(e.reg.calls.length, 1);
      assert.equal(Date.parse(readState(e).failedAt), e.clock.ms);
      assert.equal(readState(e).latest, undefined);
    });

    test(`from the cache: ${JSON.stringify(bad)} is not shown`, async (t) => {
      const e = make(t, { answer: answers.version(OLD) });
      writeState(e, fresh(e, { latest: bad }));
      quiet(await slow(e));
      writeState(e, fresh(e));
      assert.equal((await slow(e)).stderr, NOTICE, 'control: a plain version in the same cache is shown');
    });
  }

  test('a bad answer does not replace the known version', async (t) => {
    const e = make(t, { answer: answers.version('9.9.9\u001b[2J') });
    writeState(e, stale(e));
    assert.equal((await slow(e)).stderr, NOTICE);
    assert.equal(e.reg.calls.length, 1);
    assert.equal(readState(e).latest, NEW);
  });
});

describe('a broken or unusable cache', () => {
  const JUNK = ['not json {', '', '[]', '"text"', 'null', '7', '{}',
    '{"checkedAt":"yesterday","failedAt":"yesterday","notifiedAt":"yesterday","latest":7}',
    '{"checkedAt":{},"failedAt":[],"notifiedAt":true}'];
  for (const junk of JUNK) {
    test(`content ${JSON.stringify(junk)} counts as empty`, async (t) => {
      const e = make(t);
      writeState(e, junk);
      const r = await slow(e);
      assert.equal(r.code, 0, r.stderr);
      assert.equal(e.reg.calls.length, 1);
      assert.equal(r.stderr, NOTICE);
      assert.equal(readState(e).latest, NEW);
    });
  }

  // With nowhere to record notifiedAt, showing the notice and leaving it out are both accepted.
  const UNUSABLE = {
    'version.json is a folder': (e) => fs.mkdirSync(statePath(e), { recursive: true }),
    'the cache folder is a file': (e) => {
      fs.mkdirSync(path.join(e.home, '.cheapgen'), { recursive: true });
      fs.writeFileSync(path.dirname(statePath(e)), 'a file where the cache folder should be');
    },
  };
  for (const [what, breakIt] of Object.entries(UNUSABLE)) {
    test(`${what}: the command is unaffected and nothing is said about the cache`, async (t) => {
      const off = await slow(make(t, { env: { CHEAPGEN_UPDATE_CHECK: '0' } }));
      const e = make(t);
      breakIt(e);
      const r = await slow(e);
      assert.equal(e.reg.calls.length, 1);
      assert.equal(r.code, 0, r.stderr);
      assert.equal(r.stdout, off.stdout);
      assert.ok(r.stderr === '' || r.stderr === NOTICE, r.stderr);
    });
  }
});

// ---------------------------------------------------------------------------------------------
// Turning it off

/** A check is due and a newer version is known: off means neither a request nor a notice. */
async function assertOff(e, what = '') {
  const before = JSON.stringify(stale(e));
  writeState(e, before);
  quiet(await slow(e), what);
  assert.equal(e.reg.calls.length, 0, `${what}: no request`);
  assert.equal(fs.readFileSync(statePath(e), 'utf8'), before, `${what}: the cache is left alone`);
}

async function assertOn(e, what = '') {
  writeState(e, stale(e));
  const r = await slow(e);
  assert.equal(r.code, 0, `${what} ${r.stderr}`);
  assert.equal(r.stderr, NOTICE, what);
  assert.equal(e.reg.calls.length, 1, `${what}: one request`);
}

/** No CHEAPGEN_UPDATE_CHECK at all. */
function byDefault(t, options = {}) {
  const e = make(t, options);
  delete e.env.CHEAPGEN_UPDATE_CHECK;
  return e;
}

describe('turning it off', () => {
  test('on by default', async (t) => {
    await assertOn(byDefault(t));
    await assertOn(make(t, { env: { CHEAPGEN_UPDATE_CHECK: '' } }), 'an empty variable');
  });

  for (const value of ['0', 'false', 'off', 'FALSE', 'Off']) {
    test(`CHEAPGEN_UPDATE_CHECK=${value} is off`, async (t) => {
      const e = make(t, { env: { CHEAPGEN_UPDATE_CHECK: value } });
      await assertOff(e, value);
      e.env.CHEAPGEN_UPDATE_CHECK = '1';
      await assertOn(e, 'control');
    });
  }

  for (const value of ['1', 'true', 'on', 'yes', 'no']) {
    test(`CHEAPGEN_UPDATE_CHECK=${value} is on, whatever CI and the config say`, async (t) => {
      await assertOn(make(t, { env: { CHEAPGEN_UPDATE_CHECK: value, CI: 'true' }, userConfig: { updateCheck: false } }), value);
    });
  }

  for (const ci of ['true', '1', 'yes']) {
    test(`CI=${ci} is off, even with updateCheck: true`, async (t) => {
      const e = byDefault(t, { env: { CI: ci }, userConfig: { updateCheck: true } });
      await assertOff(e, ci);
      delete e.env.CI;
      await assertOn(e, 'control');
    });
  }

  for (const ci of ['', '0', 'false']) {
    test(`CI=${JSON.stringify(ci)} leaves it on`, async (t) => {
      await assertOn(byDefault(t, { env: { CI: ci } }), ci);
    });
  }

  for (const [where, options] of [['the user config', { userConfig: { updateCheck: false } }],
    ['the project config', { projectConfig: { updateCheck: false } }],
    ['the project config over the user\'s true', { userConfig: { updateCheck: true }, projectConfig: { updateCheck: false } }]]) {
    test(`updateCheck: false in ${where} is off, without a warning`, async (t) => {
      const e = byDefault(t, options);
      await assertOff(e, where);
      e.env.CHEAPGEN_UPDATE_CHECK = '1';
      await assertOn(e, 'control');
    });
  }

  test('updateCheck: true is on, without a warning', async (t) => {
    await assertOn(byDefault(t, { userConfig: { updateCheck: true } }));
  });

  test('CHEAPGEN_UPDATE_CHECK=0 beats updateCheck: true', async (t) => {
    const e = make(t, { env: { CHEAPGEN_UPDATE_CHECK: '0' }, userConfig: { updateCheck: true } });
    await assertOff(e);
    delete e.env.CHEAPGEN_UPDATE_CHECK;
    await assertOn(e, 'control');
  });
});

describe('the updateCheck setting', () => {
  for (const value of ['false', 0, null, [], {}]) {
    test(`updateCheck: ${JSON.stringify(value)} is a config error`, async (t) => {
      const e = make(t, { userConfig: { updateCheck: value } });
      const r = await slow(e, '--json');
      assert.equal(r.code, 2, r.stdout + r.stderr);
      assert.equal(r.error?.code, 'usage');
      assert.match(r.error.message, /"updateCheck".*true or false/);
    });
  }

  test('its default is true', async (t) => {
    const e = createEnvironment(t);
    const r = await e.run(['config', 'show', '--json']);
    assert.equal(r.json.settings.updateCheck, true);
  });

  test('`config set updateCheck false` turns the check off', async (t) => {
    const e = byDefault(t);
    const set = await e.run(['config', 'set', 'updateCheck', 'false']);
    assert.equal(set.code, 0, set.stderr);
    assert.equal(JSON.parse(fs.readFileSync(e.userConfigPath, 'utf8')).updateCheck, false);
    await assertOff(e);
  });

  test('`config set updateCheck maybe` is refused', async (t) => {
    const e = createEnvironment(t);
    const r = await e.run(['config', 'set', 'updateCheck', 'maybe']);
    assert.equal(r.code, 2, r.stderr);
    assert.match(r.stderr, /"updateCheck".*true or false/);
    assert.ok(!fs.existsSync(e.userConfigPath));
  });
});

// ---------------------------------------------------------------------------------------------
// cheapgen update

const update = (e, ...args) => e.run(['update', ...args]);

describe('update: installs a newer version', () => {
  test('asks the registry once, then npm, in the home folder, and reports both versions', async (t) => {
    const e = makeUpdate(t);
    const r = await update(e);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.stdout, `Updated cheapgen ${OLD} -> ${NEW}.\n`);
    assert.equal(r.stderr, `Installing cheapgen ${NEW} with npm...\n`);
    assert.deepEqual(e.reg.calls.map((c) => [c.method, c.url]), [['GET', REGISTRY_URL]]);
    assert.equal(e.calls.length, 0, 'no provider is contacted');
    assert.notEqual(e.home, e.cwd);
    assert.deepEqual(e.npm.calls, [
      { command: 'npm', args: ['root', '-g'], cwd: e.home },
      { command: 'npm', args: INSTALL, cwd: e.home },
    ]);
  });

  test('the "Installing" notice is printed before npm installs', async (t) => {
    const e = makeUpdate(t);
    let printed = null;
    const r = await runDirect(e, ['update'], (log) => ({
      exec: async (command, args, options) => {
        if (args[0] === 'install') printed = log.map(([, s]) => s).join('');
        return e.npm.exec(command, args, options);
      },
    }));
    assert.equal(r.code, 0, r.stderr);
    assert.equal(printed, `Installing cheapgen ${NEW} with npm...\n`);
  });

  test('--json', async (t) => {
    const e = makeUpdate(t);
    const r = await update(e, '--json');
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), { from: OLD, version: NEW, updated: true, skills: [] });
  });

  test('compares by number: 0.9.0 is updated to 0.10.0', async (t) => {
    const e = makeUpdate(t, { version: '0.9.0', latest: '0.10.0' });
    const r = await update(e);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.ok(e.npm.installs()[0]?.args.includes('cheapgen@0.10.0'));
  });

  test('works with the check off by CI and config', async (t) => {
    const e = makeUpdate(t, { env: { CI: 'true' }, userConfig: { updateCheck: false } });
    delete e.env.CHEAPGEN_UPDATE_CHECK;
    const r = await update(e);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(e.pkg.version(), NEW);
  });

  test('with the check on there is still one request and no notice', async (t) => {
    const e = makeUpdate(t, { env: { CHEAPGEN_UPDATE_CHECK: '1' } });
    writeState(e, stale(e));
    const r = await update(e);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.stderr, `Installing cheapgen ${NEW} with npm...\n`);
    assert.equal(e.reg.calls.length, 1);
  });

  test('asks the registry even when the cache is fresh and a check failed a moment ago', async (t) => {
    const e = makeUpdate(t);
    writeState(e, { checkedAt: iso(e), latest: OLD, failedAt: iso(e) });
    const r = await update(e);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(e.reg.calls.length, 1);
    assert.equal(e.pkg.version(), NEW);
  });

  test('the cache then names the new version, so no stale notice follows', async (t) => {
    const e = makeUpdate(t, { routes: routesFor({ kie: {} }), env: keysFor('kie') });
    writeState(e, fresh(e, { latest: '0.7.2' }));       // a version npm no longer calls the latest
    const r = await update(e);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(readState(e).latest, NEW);
    e.env.CHEAPGEN_UPDATE_CHECK = '1';
    quiet(await slow(e));
  });

  test('without any cache before, the new version is written to it', async (t) => {
    const e = makeUpdate(t);
    await update(e);
    assert.equal(readState(e).latest, NEW);
  });

  for (const [what, link] of [['npm prints a linked prefix', 'npm'], ['the package is reached through a link', 'package']]) {
    test(`links are resolved: ${what}`, async (t) => {
      const pkg = makePackage(t);
      const linked = `${pkg.prefix}-link`;
      fs.symlinkSync(pkg.prefix, linked, 'junction');
      t.after(() => fs.rmSync(linked, { force: true }));
      const viaLink = (p) => p.replace(pkg.prefix, linked);
      const npm = fakeNpm(pkg, { root: link === 'npm' ? viaLink(pkg.root) : pkg.root });
      const e = createEnvironment(t, { packageDir: link === 'package' ? viaLink(pkg.dir) : pkg.dir, exec: npm.exec });
      intercept(e);
      const r = await update(e);
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.equal(npm.installs().length, 1);
    });
  }

  test('npm\'s Windows line ending after the root folder is fine', async (t) => {
    const e = makeUpdate(t);
    const npm = fakeNpm(e.pkg, { root: `${e.pkg.root}\r` });
    const r = await e.run(['update'], { exec: npm.exec });
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(npm.installs().length, 1);
  });
});

describe('update: already the latest', () => {
  test('says so, without npm', async (t) => {
    const e = makeUpdate(t, { latest: OLD });
    const r = await update(e);
    quiet(r);
    assert.equal(r.stdout, `cheapgen ${OLD} is the latest version.\n`);
    assert.deepEqual(e.npm.calls, []);
    assert.equal(e.reg.calls.length, 1);
  });

  for (const [have, latest] of [[OLD, OLD], ['0.8.0', NEW], ['0.10.0', '0.9.0']]) {
    test(`--json: installed ${have}, latest ${latest}`, async (t) => {
      const e = makeUpdate(t, { version: have, latest });
      const r = await update(e, '--json');
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.deepEqual(JSON.parse(r.stdout), { from: have, version: have, updated: false, skills: [] });
      assert.deepEqual(e.npm.calls, []);
      assert.equal(e.pkg.version(), have);
    });
  }
});

/** Exit code and error code, with and without --json, on a fresh environment each time. */
async function assertFails(build, exit, code) {
  const e = build();
  const r = await update(e, '--json');
  assert.equal(r.code, exit, r.stdout + r.stderr);
  const body = JSON.parse(r.stdout);
  assert.equal(body.error.code, code);
  const text = build();
  const plain = await update(text);
  assert.equal(plain.code, exit, plain.stderr);
  assert.equal(plain.stdout, '');
  assert.ok(plain.stderr.includes('cheapgen: '), plain.stderr);
  return { e, message: body.error.message, plain };
}

describe('update: no usable answer from the registry', () => {
  const ANSWERS = {
    'the fetch throws': answers.fails(new TypeError('fetch failed')),
    'the request times out': answers.fails(new DOMException('timed out', 'TimeoutError')),
    'HTTP 500 with a good body': answers.json({ version: NEW }, 500),
    'HTTP 404 with a good body': answers.json({ version: NEW }, 404),
    'a body that is not JSON': answers.text('<html>'),
    'JSON without a version': answers.json({}),
    ...Object.fromEntries(['9.9', 'v9.9.9', '9.9.9-rc.1', '9.9.9\u001b[31m', '9.9.9 && whoami', 9]
      .map((v) => [`the version ${JSON.stringify(v)}`, answers.version(v)])),
  };
  for (const [what, answer] of Object.entries(ANSWERS)) {
    test(`${what}: update_failed, exit 1, nothing changed`, async (t) => {
      const { e, plain } = await assertFails(() => makeUpdate(t, { answer }), 1, 'update_failed');
      assert.deepEqual(e.npm.calls, []);
      assert.equal(e.reg.calls.length, 1);
      assert.equal(e.pkg.version(), OLD);
      assert.ok(!plain.stderr.includes('9.9'), plain.stderr);
      assert.ok(!plain.stderr.includes('\u001b'));
    });
  }
});

describe('update: a copy that npm install -g did not put there', () => {
  const CASES = {
    'npm\'s global root is another folder': (t) => ({ root: path.join(makePackage(t).prefix, 'lib', 'node_modules') }),
    'npm\'s global root has no cheapgen': (t) => ({ root: path.join(makePackage(t).prefix, 'empty') }),
    'npm root -g fails': () => ({ rootResult: { code: 1, stdout: '', stderr: 'npm ERR! broken\n' } }),
    'npm cannot start': () => ({ rootResult: { code: null, stdout: '', stderr: 'spawn npm ENOENT' } }),
    'npm prints nothing': () => ({ rootResult: { code: 0, stdout: '', stderr: '' } }),
  };
  for (const [what, npm] of Object.entries(CASES)) {
    test(`${what}: not_npm_global, exit 2, nothing changed`, async (t) => {
      const build = () => {
        const e = makeUpdate(t, { npm: npm(t) });
        writeTree(path.join(e.home, '.claude', 'skills', 'cheapgen'), skillFiles('0.1.0'));
        return e;
      };
      const { e, message } = await assertFails(build, 2, 'not_npm_global');
      assert.ok(message.includes(e.pkg.dir), message);
      assert.match(message, /install/i);
      assert.deepEqual(e.npm.installs(), []);
      assert.equal(e.pkg.version(), OLD);
      assert.deepEqual(readTree(path.join(e.home, '.claude', 'skills', 'cheapgen')), skillFiles('0.1.0'));
    });
  }

  test('a checkout linked there with `npm link` keeps its link', async (t) => {
    const checkout = makePackage(t);
    const linked = makePackage(t);
    fs.rmSync(linked.dir, { recursive: true });
    fs.symlinkSync(checkout.dir, linked.dir, 'junction');
    const npm = fakeNpm(checkout, { root: linked.root });
    const e = createEnvironment(t, { packageDir: checkout.dir, exec: npm.exec });
    intercept(e);
    const r = await update(e, '--json');
    assert.equal(r.code, 2, r.stdout + r.stderr);
    assert.equal(r.error.code, 'not_npm_global');
    assert.deepEqual(npm.installs(), []);
    assert.ok(fs.lstatSync(linked.dir).isSymbolicLink());
  });
});

describe('update: an installed version that can\'t be compared', () => {
  for (const version of ['0.7.0-beta.1', undefined]) {
    test(`${version}: update_failed, exit 1, nothing changed`, async (t) => {
      const e = makeUpdate(t);
      e.pkg.setVersion(version);
      const r = await update(e, '--json');
      assert.equal(r.code, 1, r.stdout + r.stderr);
      assert.equal(r.error.code, 'update_failed');
      assert.ok(r.error.message.includes(`npm install -g cheapgen@${NEW}`), r.error.message);
      assert.deepEqual(e.npm.calls, []);
    });
  }
});

describe('update: npm install fails', () => {
  const noise = Array.from({ length: 4000 }, (_, i) => `npm ERR! line ${i}`).join('\n');
  const output = `START-OF-NPM-OUTPUT\n${noise}\nEACCES permission denied END-OF-NPM-OUTPUT\n`;
  const CASES = {
    'a non-zero exit, output on stderr': { code: 243, stdout: '', stderr: output },
    'a non-zero exit, output on stdout': { code: 1, stdout: output, stderr: '' },
    'it cannot start': { code: null, stdout: '', stderr: output },
  };
  for (const [what, installResult] of Object.entries(CASES)) {
    test(`${what}: update_failed with the end of npm's output and the command to run`, async (t) => {
      const { e, message } = await assertFails(() => makeUpdate(t, { npm: { installResult } }), 1, 'update_failed');
      assert.equal(e.npm.installs().length, 1);
      assert.ok(message.includes('END-OF-NPM-OUTPUT'), message.slice(-300));
      assert.ok(!message.includes('START-OF-NPM-OUTPUT'), 'only the end of the output');
      assert.match(message, new RegExp(`npm install -g cheapgen@${NEW.replaceAll('.', '\\.')}`));
    });
  }

  const UNCHANGED = {
    'package.json still says the old version': () => {},
    'package.json says another version': (pkg) => pkg.release('0.7.2'),
    'package.json is gone': (pkg) => fs.rmSync(path.join(pkg.dir, 'package.json')),
  };
  for (const [what, onInstall] of Object.entries(UNCHANGED)) {
    test(`npm succeeds but ${what}: update_failed`, async (t) => {
      const { e } = await assertFails(() => makeUpdate(t, { npm: { onInstall } }), 1, 'update_failed');
      assert.equal(e.npm.installs().length, 1);
    });
  }
});

describe('update: takes no arguments', () => {
  for (const args of [['x'], [NEW], ['x', 'y'], ['--dry-run'], ['--check']]) {
    test(`update ${args.join(' ')} is a usage error`, async (t) => {
      const e = makeUpdate(t);
      const r = await update(e, ...args, '--json');
      assert.equal(r.code, 2, r.stdout + r.stderr);
      assert.equal(r.error.code, 'usage');
      assert.equal(e.reg.calls.length, 0);
      assert.deepEqual(e.npm.calls, []);
      const control = await update(e);
      assert.equal(control.code, 0, control.stdout + control.stderr);
    });
  }
});

// ---------------------------------------------------------------------------------------------
// The skill copies

const AGENT_DIRS = ['.claude', '.agents', '.cursor', '.copilot'];
const skillDir = (base, agentDir) => path.join(base, agentDir, 'skills', 'cheapgen');
const put = (dir, files) => { writeTree(dir, files); return dir; };

describe('update: refreshes installed skill copies', () => {
  test('after an install, every user copy gets the new package\'s files', async (t) => {
    const e = makeUpdate(t);
    // Identical to the old package, so only reading the files after npm finds a difference.
    const dirs = AGENT_DIRS.map((a) => put(skillDir(e.home, a), skillFiles(OLD)));
    const r = await update(e, '--json');
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.deepEqual([...r.json.skills].sort(), [...dirs].sort());
    for (const dir of dirs) assert.deepEqual(readTree(dir), skillFiles(NEW), dir);
  });

  test('text output: one "refreshed skill:" line per copy, after the result', async (t) => {
    const e = makeUpdate(t);
    const dirs = ['.claude', '.copilot'].map((a) => put(skillDir(e.home, a), skillFiles(OLD)));
    const r = await update(e);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const [first, ...rest] = r.stdout.trimEnd().split('\n');
    assert.equal(first, `Updated cheapgen ${OLD} -> ${NEW}.`);
    assert.deepEqual(rest.sort(), dirs.map((d) => `refreshed skill: ${d}`).sort());
  });

  test('when already the latest, outdated copies are still refreshed', async (t) => {
    const e = makeUpdate(t, { latest: OLD });
    const dir = put(skillDir(e.home, '.agents'), skillFiles('0.1.0'));
    const r = await update(e);
    quiet(r);
    assert.equal(r.stdout, `cheapgen ${OLD} is the latest version.\nrefreshed skill: ${dir}\n`);
    assert.deepEqual(readTree(dir), skillFiles(OLD));
    assert.deepEqual(e.npm.calls, []);
  });

  test('a stale extra file, a missing file and a changed nested file each count as different', async (t) => {
    const e = makeUpdate(t, { latest: OLD });
    const extra = put(skillDir(e.home, '.claude'), { ...skillFiles(OLD), 'old.md': 'left over' });
    const missing = put(skillDir(e.home, '.agents'), { 'SKILL.md': skillFiles(OLD)['SKILL.md'] });
    const nested = put(skillDir(e.home, '.cursor'), { ...skillFiles(OLD), 'references/models.md': 'edited' });
    const r = await update(e, '--json');
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.deepEqual([...r.json.skills].sort(), [extra, missing, nested].sort());
    for (const dir of [extra, missing, nested]) assert.deepEqual(readTree(dir), skillFiles(OLD), dir);
  });

  test('an identical copy is left alone and not reported', async (t) => {
    const e = makeUpdate(t, { latest: OLD });
    const same = put(skillDir(e.home, '.claude'), skillFiles(OLD));
    const other = put(skillDir(e.home, '.agents'), skillFiles('0.1.0'));
    const past = new Date('2020-01-01T00:00:00Z');
    for (const f of walkFiles(same)) fs.utimesSync(f, past, past);
    const r = await update(e, '--json');
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.deepEqual(r.json.skills, [other]);
    for (const f of walkFiles(same)) assert.equal(fs.statSync(f).mtimeMs, past.getTime(), f);
  });

  test('never creates one', async (t) => {
    const e = makeUpdate(t);
    fs.mkdirSync(path.join(e.home, '.claude', 'skills'), { recursive: true });
    fs.mkdirSync(path.join(e.home, '.agents'), { recursive: true });
    const r = await update(e, '--json');
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.deepEqual(r.json.skills, []);
    for (const a of AGENT_DIRS) assert.ok(!fs.existsSync(skillDir(e.home, a)), a);
    assert.ok(!fs.existsSync(path.join(e.home, '.cursor')));
  });

  test('never touches a link', async (t) => {
    const e = makeUpdate(t, { latest: OLD });
    const target = put(path.join(e.cwd, 'my-skill'), skillFiles('0.1.0'));
    const link = skillDir(e.home, '.claude');
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(target, link, 'junction');
    const plain = put(skillDir(e.home, '.agents'), skillFiles('0.1.0'));
    const r = await update(e, '--json');
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.deepEqual(r.json.skills, [plain]);
    assert.ok(fs.lstatSync(link).isSymbolicLink());
    assert.deepEqual(readTree(target), skillFiles('0.1.0'));
  });

  test('never touches another skill', async (t) => {
    const e = makeUpdate(t, { latest: OLD });
    const foreign = put(skillDir(e.home, '.claude'), skillFiles('0.1.0', 'something-else'));
    const unnamed = put(skillDir(e.home, '.cursor'), { 'notes.txt': 'mine' });
    const sibling = put(path.join(e.home, '.agents', 'skills', 'other'), skillFiles('0.1.0', 'other'));
    const ours = put(skillDir(e.home, '.agents'), skillFiles('0.1.0'));
    const r = await update(e, '--json');
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.deepEqual(r.json.skills, [ours]);
    assert.deepEqual(readTree(foreign), skillFiles('0.1.0', 'something-else'));
    assert.deepEqual(readTree(unnamed), { 'notes.txt': 'mine' });
    assert.deepEqual(readTree(sibling), skillFiles('0.1.0', 'other'));
  });

  test('never touches project folders', async (t) => {
    const e = makeUpdate(t);
    const project = [...AGENT_DIRS, '.github'].map((a) => put(skillDir(e.cwd, a), skillFiles('0.1.0')));
    const user = put(skillDir(e.home, '.claude'), skillFiles('0.1.0'));
    const r = await update(e, '--json');
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.deepEqual(r.json.skills, [user]);
    for (const dir of project) assert.deepEqual(readTree(dir), skillFiles('0.1.0'), dir);
  });

  test('a copy that cannot be written is a warning with its path; the others are refreshed', {
    skip: process.platform === 'win32' || process.getuid?.() === 0,
  }, async (t) => {
    const e = makeUpdate(t);
    const locked = put(skillDir(e.home, '.claude'), skillFiles('0.1.0'));
    const open = put(skillDir(e.home, '.agents'), skillFiles('0.1.0'));
    const entries = [path.dirname(locked), locked, path.join(locked, 'references'), ...walkFiles(locked)];
    for (const p of entries) fs.chmodSync(p, fs.statSync(p).isDirectory() ? 0o500 : 0o400);
    try {
      const r = await update(e, '--json');
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.ok(r.stderr.split('\n').some((l) => /warning/i.test(l) && l.includes(locked)), r.stderr);
      assert.deepEqual(r.json.skills, [open]);
      assert.deepEqual(readTree(open), skillFiles(NEW));
    } finally {
      for (const p of entries) if (fs.existsSync(p)) fs.chmodSync(p, 0o700);
    }
  });

  test('a copy whose folder can\'t be written to stays complete', {
    skip: process.platform === 'win32' || process.getuid?.() === 0,
  }, async (t) => {
    const e = makeUpdate(t, { latest: OLD });
    const dir = put(skillDir(e.home, '.claude'), skillFiles('0.1.0'));
    fs.chmodSync(path.dirname(dir), 0o500);
    try {
      const r = await update(e, '--json');
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.match(r.stderr, /couldn't refresh/);
      assert.deepEqual(readTree(dir), skillFiles('0.1.0'));
    } finally {
      fs.chmodSync(path.dirname(dir), 0o700);
    }
    const again = await update(e, '--json');
    assert.deepEqual(again.json.skills, [dir]);
    assert.deepEqual(readTree(dir), skillFiles(OLD));
    assert.deepEqual(fs.readdirSync(path.dirname(dir)), ['cheapgen'], 'nothing left behind');
  });

  test('no refresh when the install failed', async (t) => {
    const e = makeUpdate(t, { npm: { installResult: { code: 1, stdout: '', stderr: 'no' } } });
    const dir = put(skillDir(e.home, '.claude'), skillFiles('0.1.0'));
    const r = await update(e);
    assert.equal(r.code, 1, r.stderr);
    assert.deepEqual(readTree(dir), skillFiles('0.1.0'));
  });
});

// ---------------------------------------------------------------------------------------------
// The default io.exec, with a fake `npm` script as the only thing on PATH

describe('update with the default exec', { skip: process.platform === 'win32' }, () => {
  /** Runs `cheapgen update --json` without io.exec; `script(e, log)` is the body of `npm`, or null for no npm. */
  async function withNpm(t, script) {
    const e = makeUpdate(t);
    const bin = path.join(e.pkg.prefix, 'fake-bin');
    const log = path.join(e.pkg.prefix, 'npm.log');
    fs.mkdirSync(bin);
    if (script) fs.writeFileSync(path.join(bin, 'npm'), `#!/bin/sh\n${script(e, log)}\n`, { mode: 0o755 });
    const before = process.env.PATH;
    process.env.PATH = bin;
    e.env.PATH = bin;
    try {
      const r = await runDirect(e, ['update', '--json']);
      return { ...r, e, log: fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '' };
    } finally {
      process.env.PATH = before;
    }
  }
  const npmScript = (install) => (e, log) => [
    `echo "$(pwd -P)|$*" >> '${log}'`,
    `if [ "$1" = root ]; then echo '${e.pkg.root}'; exit 0; fi`,
    install(e),
  ].join('\n');

  test('runs npm from the home folder', async (t) => {
    const r = await withNpm(t, npmScript((e) => `echo '{"version":"${NEW}"}' > '${path.join(e.pkg.dir, 'package.json')}'`));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const home = fs.realpathSync(r.e.home);
    assert.equal(r.log, `${home}|root -g\n${home}|${INSTALL.join(' ')}\n`);
  });

  test('reports npm\'s exit code and output', async (t) => {
    const r = await withNpm(t, npmScript(() => 'echo "EACCES from the script" >&2; exit 7'));
    assert.equal(r.code, 1, r.stdout + r.stderr);
    const { error } = JSON.parse(r.stdout);
    assert.equal(error.code, 'update_failed');
    assert.match(error.message, /EACCES from the script/);
  });

  test('npm missing: not_npm_global', async (t) => {
    const r = await withNpm(t, null);
    assert.equal(r.code, 2, r.stdout + r.stderr);
    assert.equal(JSON.parse(r.stdout).error.code, 'not_npm_global');
  });
});

// ---------------------------------------------------------------------------------------------
// The timeouts, in real time. They run side by side.

describe('timeouts', { concurrency: true }, () => {
  test('the check gives up after 3 seconds while a longer command goes on, and that is a failure', async (t) => {
    let abortedAfter = null;
    const started = performance.now();
    const e = make(t, { delayMs: 3_900, answer: (init) => {
      init.signal.addEventListener('abort', () => { abortedAfter ??= performance.now() - started; }, { once: true });
      return answers.never(init);
    } });
    const r = await slow(e);
    quiet(r);
    assert.equal(e.reg.calls.length, 1);
    assert.ok(abortedAfter >= 2_800 && abortedAfter < 3_800, `aborted after ${abortedAfter} ms`);
    assert.equal(Date.parse(readState(e).failedAt), e.clock.ms);
  });

  test('update waits longer than 3 seconds for the registry', async (t) => {
    const e = makeUpdate(t, { answer: answers.later(3_600, (init) => {
      init.signal?.throwIfAborted();
      return answers.version(OLD)(init);
    }) });
    const r = await update(e);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(r.stdout, `cheapgen ${OLD} is the latest version.\n`);
  });
});

// ---------------------------------------------------------------------------------------------
// Help and docs

describe('the docs tell about it', () => {
  test('--help lists cheapgen update', async (t) => {
    const r = await createEnvironment(t).run(['--help']);
    assert.match(r.stdout, /cheapgen update/);
  });

  const read = (rel) => fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
  for (const file of ['README.md', 'docs/commands.md', 'docs/agents.md', 'skills/cheapgen/SKILL.md']) {
    test(`${file} names cheapgen update`, () => {
      assert.match(read(file), /cheapgen update/);
    });
  }

  test('docs/configuration.md names the setting, the variable and where the request goes', () => {
    const text = read('docs/configuration.md');
    for (const word of ['updateCheck', 'CHEAPGEN_UPDATE_CHECK', 'registry.npmjs.org']) assert.ok(text.includes(word), word);
  });
});
