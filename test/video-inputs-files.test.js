// Checks on local input files for the video models: last frames, reference images, reference
// audio and the first frame. A bad file is refused (exit 2) before any request; a URL is never
// fetched or measured. Also the audio reader itself (`probeAudio`).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeImage, growTo, pngBytes, jpegBytes, webpLossyBytes, MB } from './helpers/images.js';
import { wavBytes, mp3Bytes, mp3Seconds, writeAudio } from './helpers/audio.js';
import { envFor, IMG, AUD, COMMANDS, refuse, accept, FAMILY_2_0 } from './helpers/video-files.js';

const GIF = Buffer.concat([Buffer.from('GIF89a'), Buffer.from([0x10, 0x00, 0x10, 0x00]), Buffer.alloc(64)]);
const GARBAGE = Buffer.from('just some words, not a media file at all');
const write = (e, name, bytes) => writeImage(e.cwd, name, bytes);

// ---------------------------------------------------------------------------------------------
// Images given as a last frame or a reference image.

/** The flags that make a request around one image given with `flag`. */
const around = (flag, file) => (flag === '--last-image' ? ['--image', IMG('first'), '--last-image', file] : ['--ref-image', file]);

describe('last-frame and reference images: local file checks', () => {
  // [name, file name, builder of the bytes (or a function that writes), words the message must contain]
  const BAD = [
    ['a file that does not exist', 'missing.png', null, []],
    ['text with a .png name', 'notes.png', () => GARBAGE, []],
    ['a GIF', 'anim.gif', () => GIF, []],
    ['a GIF with a .png name', 'anim.png', () => GIF, []],
    ['an empty file', 'empty.png', () => Buffer.alloc(0), []],
    ['a file over 30 MB', 'huge.png', (e) => {
      growTo(write(e, 'huge.png', pngBytes(1000, 1000)), 31 * MB);
      return null;
    }, []],
    ['a side of 299 px (wide)', 'narrow.png', () => pngBytes(400, 299), ['300']],
    ['a side of 299 px (tall)', 'narrow.png', () => pngBytes(299, 400), ['300']],
    ['a side of 6001 px', 'huge-side.png', () => pngBytes(6001, 3000), ['6000']],
    ['a JPEG with a side of 299 px', 'small.jpg', () => jpegBytes(299, 400), ['300']],
    ['a WebP with a side of 6001 px', 'big.webp', () => webpLossyBytes(6001, 3000), ['6000']],
    ['a ratio of 3.0 (3000x1000)', 'wide.png', () => pngBytes(3000, 1000), []],
    ['a ratio of 0.33 (1000x3000)', 'tall.png', () => pngBytes(1000, 3000), []],
  ];
  const GOOD = [
    ['a small PNG', 'ok.png', () => pngBytes(640, 480)],
    ['a JPEG', 'ok.jpg', () => jpegBytes(1280, 720)],
    ['a WebP', 'ok.webp', () => webpLossyBytes(720, 1280)],
    ['a ratio of 2.5 (2500x1000)', 'ratio-high.png', () => pngBytes(2500, 1000)],
    ['a ratio of 0.4 (400x1000)', 'ratio-low.png', () => pngBytes(400, 1000)],
    ['the smallest side allowed (300x300)', 'min.png', () => pngBytes(300, 300)],
    ['the largest side allowed (6000x3000)', 'max.png', () => pngBytes(6000, 3000)],
    ['a PNG named .txt (the type comes from the bytes)', 'picture.txt', () => pngBytes(640, 480)],
  ];

  for (const flag of ['--last-image', '--ref-image']) {
    for (const [cmdName, argv] of Object.entries(COMMANDS)) {
      describe(`${flag} on ${cmdName}`, () => {
        for (const [name, file, make, words] of BAD) {
          test(`refused: ${name}`, async (t) => {
            const e = envFor(t, ['kie', 'wavespeed']);
            write(e, 'control.png', pngBytes(640, 480));
            await accept(e, argv('seedance-2.0', ...around(flag, 'control.png')));
            const bytes = make?.(e);
            if (bytes) write(e, file, bytes);
            await refuse(e, argv('seedance-2.0', ...around(flag, file)), [flag, ...words]);
          });
        }

        for (const [name, file, make] of GOOD) {
          test(`accepted: ${name}`, async (t) => {
            const e = envFor(t, ['kie', 'wavespeed']);
            write(e, file, make());
            await accept(e, argv('seedance-2.0', ...around(flag, file)));
          });
        }
      });
    }
  }

  test('a bad image after good ones still refuses the whole request', async (t) => {
    const e = envFor(t);
    write(e, 'good.png', pngBytes(640, 480));
    write(e, 'bad.png', pngBytes(100, 100));
    await accept(e, COMMANDS.quote('seedance-2.0', '--ref-image', 'good.png', '--ref-image', IMG('url')));
    await refuse(e, COMMANDS.quote('seedance-2.0', '--ref-image', 'good.png', '--ref-image', IMG('url'), '--ref-image', 'bad.png'), ['--ref-image']);
  });

  test('a URL is never measured: any https address passes', async (t) => {
    const e = envFor(t);
    await accept(e, COMMANDS.quote('seedance-2.0', '--image', 'https://example.com/tiny', '--last-image', 'https://example.com/no-extension'));
    await accept(e, COMMANDS.quote('seedance-2.0', '--ref-image', 'https://example.com/a?x=1', '--ref-image', 'https://example.com/b.gif'));
    assert.equal(e.calls.length, 0, 'nothing is fetched');
  });

  test('an absolute path works like a relative one', async (t) => {
    const e = envFor(t);
    const file = write(e, 'abs.png', pngBytes(299, 400));
    await refuse(e, COMMANDS.quote('seedance-2.0', ...around('--ref-image', file)), ['--ref-image', '300']);
  });

  test('the checks apply to every video model', async (t) => {
    const e = envFor(t);
    write(e, 'narrow.png', pngBytes(400, 299));
    for (const model of ['seedance-2.0-mini', 'seedance-2.0-fast', 'seedance-2.5-flash', 'seedance-2.5']) {
      await refuse(e, COMMANDS.quote(model, '--ref-image', 'narrow.png'), ['--ref-image', '300']);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// The first frame.

describe('first frame (--image on a video model)', () => {
  for (const [cmdName, argv] of Object.entries(COMMANDS)) {
    test(`${cmdName}: a readable local 512x288 PNG is refused`, async (t) => {
      const e = envFor(t, ['kie']);
      write(e, 'ok.png', pngBytes(1280, 720));
      write(e, 'small.png', pngBytes(512, 288));
      await accept(e, argv('seedance-2.0', '--image', 'ok.png'));
      await refuse(e, argv('seedance-2.0', '--image', 'small.png'), ['300']);
    });

    test(`${cmdName}: the other size limits apply to a readable first frame`, async (t) => {
      const e = envFor(t, ['kie']);
      write(e, 'huge-side.png', pngBytes(6001, 3000));
      write(e, 'wide.jpg', jpegBytes(3000, 1000));
      await refuse(e, argv('seedance-2.0', '--image', 'huge-side.png'), ['6000']);
      await refuse(e, argv('seedance-2.0', '--image', 'wide.jpg'));
    });

    test(`${cmdName}: a local 1280x720 first frame and a 1280x720 last frame both pass`, async (t) => {
      const e = envFor(t, ['kie']);
      write(e, 'hd.png', pngBytes(1280, 720));
      write(e, 'last.png', pngBytes(1280, 720));
      await accept(e, argv('seedance-2.0', '--image', 'hd.png', '--last-image', 'last.png'));
    });
  }

  test('a small first frame is refused together with a good last frame', async (t) => {
    const e = envFor(t);
    write(e, 'small.png', pngBytes(512, 288));
    write(e, 'last.png', pngBytes(1280, 720));
    await refuse(e, COMMANDS.quote('seedance-2.0', '--image', 'small.png', '--last-image', 'last.png'), ['300']);
  });

  test('a local file that is not a readable PNG, JPEG or WebP is accepted as before', async (t) => {
    const e = envFor(t);
    write(e, 'frame.gif', GIF);
    write(e, 'frame.png', GARBAGE);
    for (const file of ['frame.gif', 'frame.png']) {
      const r = await accept(e, COMMANDS.quote('seedance-2.0', '--image', file));
      assert.equal(r.json.mode, 'image-to-video', file);
    }
  });

  test('a second --image on a video model is still refused', async (t) => {
    const e = envFor(t);
    await refuse(e, COMMANDS.quote('seedance-2.0', '--image', IMG('a'), '--image', IMG('b')));
  });
});

// ---------------------------------------------------------------------------------------------
// Reference audio files.

const image = IMG('anchor');
const audioFlags = (...files) => ['--ref-image', image, ...files.flatMap((f) => ['--ref-audio', f])];

describe('reference audio: local file checks', () => {
  // Each case writes its files and returns the --ref-audio arguments.
  const BAD = [
    ['a file that does not exist', () => ['missing.wav']],
    ['text named .mp3', (e) => [writeAudio(e.cwd, 'notes.mp3', GARBAGE)]],
    ['a PNG named .wav', (e) => [writeAudio(e.cwd, 'pic.wav', pngBytes(640, 480))]],
    ['an empty file named .wav', (e) => [writeAudio(e.cwd, 'empty.wav', Buffer.alloc(0))]],
    ['a WAV over 15 MB', (e) => [growTo(writeAudio(e.cwd, 'big.wav', wavBytes(5)), 16 * MB)]],
    ['an MP3 over 15 MB', (e) => [growTo(writeAudio(e.cwd, 'big.mp3', mp3Bytes(5)), 16 * MB)]],
    ['a 1.5 second WAV', (e) => [writeAudio(e.cwd, 'short.wav', wavBytes(1.5))]],
    ['a 16 second WAV', (e) => [writeAudio(e.cwd, 'long.wav', wavBytes(16))]],
    ['two 8.5 second WAVs (17 seconds in total)', (e) => [writeAudio(e.cwd, 'a.wav', wavBytes(8.5)), writeAudio(e.cwd, 'b.wav', wavBytes(8.5))]],
    ['a good WAV and a missing one', (e) => [writeAudio(e.cwd, 'a.wav', wavBytes(5)), 'missing.wav']],
    ['a 16 second MP3 with a Xing header', (e) => [writeAudio(e.cwd, 'x.mp3', mp3Bytes(16, { header: 'Xing' }))]],
    ['a 16 second MP3 with an Info header', (e) => [writeAudio(e.cwd, 'i.mp3', mp3Bytes(16, { header: 'Info' }))]],
    ['a 16 second MP3 with an ID3 tag and a Xing header', (e) => [writeAudio(e.cwd, 'x.mp3', mp3Bytes(16, { header: 'Xing', id3Bytes: 2000 }))]],
    ['a 16 second MP3 with an ID3 tag and an Info header', (e) => [writeAudio(e.cwd, 'i.mp3', mp3Bytes(16, { header: 'Info', id3Bytes: 2000 }))]],
    ['a 1 second MP3 with a Xing header', (e) => [writeAudio(e.cwd, 's.mp3', mp3Bytes(1))]],
  ];
  const GOOD = [
    ['a 5 second WAV', (e) => [writeAudio(e.cwd, 'a.wav', wavBytes(5))]],
    ['a 2 second WAV (the shortest allowed)', (e) => [writeAudio(e.cwd, 'a.wav', wavBytes(2))]],
    ['two 7 second WAVs (14 seconds in total)', (e) => [writeAudio(e.cwd, 'a.wav', wavBytes(7)), writeAudio(e.cwd, 'b.wav', wavBytes(7))]],
    ['a 10 second MP3 with a Xing header', (e) => [writeAudio(e.cwd, 'x.mp3', mp3Bytes(10, { header: 'Xing' }))]],
    ['a 10 second MP3 with an Info header and an ID3 tag', (e) => [writeAudio(e.cwd, 'i.mp3', mp3Bytes(10, { header: 'Info', id3Bytes: 3000 }))]],
    ['a (nominally) 40 second MP3 with no length header: its length is unknown', (e) => [writeAudio(e.cwd, 'n.mp3', mp3Bytes(40, { header: null }))]],
    ['the same with an ID3 tag in front', (e) => [writeAudio(e.cwd, 'n.mp3', mp3Bytes(40, { header: null, id3Bytes: 1000 }))]],
    ['a WAV named clip.mp3 (the type comes from the bytes)', (e) => [writeAudio(e.cwd, 'clip.mp3', wavBytes(5))]],
    ['an MP3 named clip.wav', (e) => [writeAudio(e.cwd, 'clip.wav', mp3Bytes(5))]],
    ['a file with no extension', (e) => [writeAudio(e.cwd, 'clip', wavBytes(5))]],
    ['an audio URL, never fetched', () => [AUD('remote')]],
    ['a URL beside a good local file', (e) => [AUD('remote'), writeAudio(e.cwd, 'a.wav', wavBytes(5))]],
  ];

  for (const [cmdName, argv] of Object.entries(COMMANDS)) {
    describe(cmdName, () => {
      for (const [name, make] of BAD) {
        test(`refused on seedance-2.0: ${name}`, async (t) => {
          const e = envFor(t, ['kie', 'wavespeed']);
          await accept(e, argv('seedance-2.0', ...audioFlags(AUD('control'))));
          const files = make(e);
          await refuse(e, argv('seedance-2.0', ...audioFlags(...files)));
        });
      }
      for (const [name, make] of GOOD) {
        test(`accepted on seedance-2.0: ${name}`, async (t) => {
          const e = envFor(t, ['kie', 'wavespeed']);
          const files = make(e);
          await accept(e, argv('seedance-2.0', ...audioFlags(...files)));
        });
      }
    });
  }

  test('the same bad files are refused on every video model, for the reasons that do not depend on the model', async (t) => {
    const e = envFor(t);
    writeAudio(e.cwd, 'notes.mp3', GARBAGE);
    writeAudio(e.cwd, 'short.wav', wavBytes(1.5));
    writeAudio(e.cwd, 'fine.wav', wavBytes(5));
    for (const model of ['seedance-2.0-mini', 'seedance-2.0-fast', 'seedance-2.5-flash', 'seedance-2.5']) {
      await accept(e, COMMANDS.quote(model, ...audioFlags('fine.wav')));
      await refuse(e, COMMANDS.quote(model, ...audioFlags('notes.mp3')));
      await refuse(e, COMMANDS.quote(model, ...audioFlags('short.wav')));
    }
  });

  test('length limits on the 2.0 family are the same on mini, fast and the full model', async (t) => {
    const e = envFor(t);
    writeAudio(e.cwd, 'long.wav', wavBytes(16));
    writeAudio(e.cwd, 'fine.wav', wavBytes(14));
    for (const model of FAMILY_2_0) {
      await accept(e, COMMANDS.quote(model, ...audioFlags('fine.wav')));
      await refuse(e, COMMANDS.quote(model, ...audioFlags('long.wav')));
    }
  });
});

describe('reference audio: the 2.5 family allows up to 30 seconds', () => {
  for (const model of ['seedance-2.5', 'seedance-2.5-flash']) {
    test(`${model}: a 16 second WAV passes, a 31 second one fails`, async (t) => {
      const e = envFor(t);
      writeAudio(e.cwd, 'sixteen.wav', wavBytes(16));
      writeAudio(e.cwd, 'thirty-one.wav', wavBytes(31));
      await accept(e, COMMANDS.quote(model, ...audioFlags('sixteen.wav')));
      await refuse(e, COMMANDS.quote(model, ...audioFlags('thirty-one.wav')));
    });

    test(`${model}: two 14 second files pass (28 in total) and two 16 second files fail (32 in total)`, async (t) => {
      const e = envFor(t);
      writeAudio(e.cwd, 'a14.wav', wavBytes(14));
      writeAudio(e.cwd, 'b14.wav', wavBytes(14));
      writeAudio(e.cwd, 'a16.wav', wavBytes(16));
      writeAudio(e.cwd, 'b16.wav', wavBytes(16));
      await accept(e, COMMANDS.quote(model, ...audioFlags('a14.wav', 'b14.wav')));
      await refuse(e, COMMANDS.quote(model, ...audioFlags('a16.wav', 'b16.wav')));
    });

    test(`${model}: a 1.5 second WAV still fails (2 seconds is the shortest)`, async (t) => {
      const e = envFor(t);
      writeAudio(e.cwd, 'short.wav', wavBytes(1.5));
      writeAudio(e.cwd, 'two.wav', wavBytes(2));
      await accept(e, COMMANDS.quote(model, ...audioFlags('two.wav')));
      await refuse(e, COMMANDS.quote(model, ...audioFlags('short.wav')));
    });
  }

  test('a 16 second WAV is accepted on seedance-2.5 and refused on seedance-2.0 (same file)', async (t) => {
    const e = envFor(t);
    writeAudio(e.cwd, 'sixteen.wav', wavBytes(16));
    await accept(e, COMMANDS.quote('seedance-2.5', ...audioFlags('sixteen.wav')));
    await refuse(e, COMMANDS.quote('seedance-2.0', ...audioFlags('sixteen.wav')));
  });

  test('audio alone on seedance-2.5 is checked too: a missing file is refused', async (t) => {
    const e = envFor(t);
    await accept(e, COMMANDS.quote('seedance-2.5', '--ref-audio', AUD('remote')));
    await refuse(e, COMMANDS.quote('seedance-2.5', '--ref-audio', 'missing.wav'));
  });
});

describe('WAV length is read correctly whatever the format', () => {
  // Each variant is accepted at 14.5 seconds and refused at 16 seconds on a 2.0 model, so a
  // reader that misreads the byte rate (by channels or sample rate) or skips the extra chunk fails.
  const VARIANTS = [
    ['mono, 8 kHz', {}],
    ['mono, 16 kHz', { sampleRate: 16000 }],
    ['stereo, 44.1 kHz', { channels: 2, sampleRate: 44100 }],
    ['mono, 22.05 kHz', { sampleRate: 22050 }],
    ['stereo, 8 kHz', { channels: 2 }],
    ['mono, 48 kHz', { sampleRate: 48000 }],
    ['mono with a LIST chunk before the data', { extraChunkBytes: 1000 }],
    ['stereo 44.1 kHz with an odd-sized LIST chunk before the data', { channels: 2, sampleRate: 44100, extraChunkBytes: 333 }],
  ];
  for (const [name, opts] of VARIANTS) {
    test(`${name}: 14.5 seconds passes and 16 seconds is refused`, async (t) => {
      const e = envFor(t);
      writeAudio(e.cwd, 'fits.wav', wavBytes(14.5, opts));
      writeAudio(e.cwd, 'over.wav', wavBytes(16, opts));
      await accept(e, COMMANDS.quote('seedance-2.0', ...audioFlags('fits.wav')));
      await refuse(e, COMMANDS.quote('seedance-2.0', ...audioFlags('over.wav')));
    });
  }

  test('a 1.5 second stereo file is too short and a 2.5 second one is not', async (t) => {
    const e = envFor(t);
    writeAudio(e.cwd, 'short.wav', wavBytes(1.5, { channels: 2, sampleRate: 44100 }));
    writeAudio(e.cwd, 'ok.wav', wavBytes(2.5, { channels: 2, sampleRate: 44100 }));
    await refuse(e, COMMANDS.quote('seedance-2.0', ...audioFlags('short.wav')));
    await accept(e, COMMANDS.quote('seedance-2.0', ...audioFlags('ok.wav')));
  });
});

// ---------------------------------------------------------------------------------------------
// The audio reader.

describe('probeAudio', () => {
  const tmp = (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cheapgen-audio-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
  };
  const probe = async (file) => {
    const media = await import('../src/media.js');
    assert.equal(typeof media.probeAudio, 'function', 'src/media.js exports probeAudio');
    return media.probeAudio(file);
  };
  const near = (actual, expected, msg) => {
    assert.equal(typeof actual, 'number', `${msg ?? 'seconds'} is a number, got ${actual}`);
    assert.ok(Math.abs(actual - expected) <= 0.01, `${msg ?? 'seconds'}: ${actual} is not within 0.01 of ${expected}`);
  };

  const WAVS = [
    ['mono 8 kHz', 2.5, {}],
    ['mono 16 kHz', 7.25, { sampleRate: 16000 }],
    ['stereo 44.1 kHz', 3.5, { channels: 2, sampleRate: 44100 }],
    ['mono 22.05 kHz', 10, { sampleRate: 22050 }],
    ['8-bit mono 8 kHz', 4, { bitsPerSample: 8 }],
    ['with a LIST chunk before the data', 6, { extraChunkBytes: 1000 }],
    ['with an odd-sized LIST chunk before the data', 6, { extraChunkBytes: 33 }],
  ];
  for (const [name, seconds, opts] of WAVS) {
    test(`WAV, ${name}: type, size and exact length`, async (t) => {
      const bytes = wavBytes(seconds, opts);
      const file = writeAudio(tmp(t), 'a.wav', bytes);
      const info = await probe(file);
      assert.ok(info, 'a WAV is recognised');
      assert.equal(info.type, 'wav');
      assert.equal(info.bytes, bytes.length);
      near(info.seconds, seconds);
    });
  }

  test('a WAV is recognised from its bytes whatever its name', async (t) => {
    const file = writeAudio(tmp(t), 'recording.mp3', wavBytes(3));
    const info = await probe(file);
    assert.equal(info?.type, 'wav');
    near(info.seconds, 3);
  });

  const MP3S = [
    ['Xing header', 10, { header: 'Xing' }],
    ['Info header', 10, { header: 'Info' }],
    ['Xing header and an ID3 tag', 12.5, { header: 'Xing', id3Bytes: 2000 }],
    ['Info header and an ID3 tag', 7, { header: 'Info', id3Bytes: 5000 }],
    ['Xing header, 30 seconds', 30, { header: 'Xing' }],
  ];
  for (const [name, seconds, opts] of MP3S) {
    test(`MP3 with ${name}: type, size and the length from the frame count`, async (t) => {
      const bytes = mp3Bytes(seconds, opts);
      const file = writeAudio(tmp(t), 'a.mp3', bytes);
      const info = await probe(file);
      assert.ok(info, 'an MP3 is recognised');
      assert.equal(info.type, 'mp3');
      assert.equal(info.bytes, bytes.length);
      near(info.seconds, mp3Seconds(seconds));
    });
  }

  for (const id3Bytes of [0, 1500]) {
    test(`MP3 with no length header${id3Bytes ? ' and an ID3 tag' : ''}: the type is known, the length is null`, async (t) => {
      const bytes = mp3Bytes(20, { header: null, id3Bytes });
      const file = writeAudio(tmp(t), 'a.mp3', bytes);
      const info = await probe(file);
      assert.ok(info, 'the MP3 is recognised');
      assert.equal(info.type, 'mp3');
      assert.equal(info.bytes, bytes.length);
      assert.equal(info.seconds, null);
    });
  }

  const NOT_AUDIO = [
    ['text', GARBAGE],
    ['a PNG', pngBytes(100, 100)],
    ['a GIF', GIF],
    ['an empty file', Buffer.alloc(0)],
    ['a RIFF file that is not WAVE (a WebP)', webpLossyBytes(100, 100)],
  ];
  for (const [name, bytes] of NOT_AUDIO) {
    test(`${name} is neither WAV nor MP3: null`, async (t) => {
      const file = writeAudio(tmp(t), 'a.wav', bytes);
      assert.equal(await probe(file), null);
    });
  }
});
