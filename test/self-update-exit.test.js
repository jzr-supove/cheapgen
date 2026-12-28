// A finished command must exit at once, also when npm can't be reached: an aborted check may leave
// nothing open. Needs a real process and a real socket; an injected fetch can't show it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

const MODULE = new URL('../src/updates.js', import.meta.url).href;

test('an aborted request to a server that never answers does not keep the process open', async (t) => {
  const sockets = [];
  const server = net.createServer((s) => { sockets.push(s); s.on('error', () => {}); }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { for (const s of sockets) s.destroy(); server.close(); });
  const code = `const { npmFetch } = await import(${JSON.stringify(MODULE)});
    const stop = new AbortController();
    npmFetch('https://127.0.0.1:${server.address().port}/', { signal: stop.signal }).catch((e) => console.log(e.name));
    setTimeout(() => stop.abort(), 100);`;
  const started = Date.now();
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => child.kill());
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  await once(child, 'close');
  assert.equal(out.trim(), 'AbortError');
  assert.equal(sockets.length, 1, 'it did connect');
  assert.ok(Date.now() - started < 5_000, `took ${Date.now() - started} ms`);
});
