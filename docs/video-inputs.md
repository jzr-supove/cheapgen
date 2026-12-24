# Video from frames, references and other videos

A video model takes input files in one of five ways. They can't be mixed in one request.

[Back to the README](../README.md)

![Three ways to steer a video: a first frame, a first and a last frame, or references](images/video-inputs.svg)

| Way | Flags | What the model does |
|---|---|---|
| First frame | `--image` | Starts the video from your image (image-to-video) |
| First and last frame | `--image` with `--last-image` | Runs the video from one image to the other |
| References | `--ref-image`, `--ref-video` and `--ref-audio`, each repeatable | Uses them as characters, products, styles, motion or voices (reference-to-video) |
| Edit a video | `--edit-video` | Changes a video you have, keeping its length and shape |
| Extend a video | `--extend-video` with `--duration` | Adds `--duration` new seconds after its end |

```sh
# Image to video, from a local file or a URL
cheapgen run seedance-2.0-mini --prompt "the boat drifts away" --image boat.png --wait

# Between a first and a last frame
cheapgen run seedance-2.0 --prompt "day turns to night" --image day.png --last-image night.png --wait

# From reference images, named in the prompt
cheapgen run seedance-2.0 --prompt "@image1 walks through @image2" --ref-image hero.png --ref-image street.jpg --wait

# From a reference image and a voice
cheapgen run seedance-2.0 --prompt "@image1 speaks with the voice of @audio1" --ref-image hero.png --ref-audio voice.wav --wait

# A character from an image, moving like the person in a video
cheapgen run seedance-2.0 --prompt "@image1 dances like the person in @video1" --ref-image hero.png --ref-video dance.mp4 --wait

# Edit a video
cheapgen run seedance-2.5 --prompt "make the car red" --edit-video drive.mp4 --wait

# Add 5 seconds to the end of a video
cheapgen run seedance-2.5 --prompt "the car drives into the sunset" --extend-video drive.mp4 --duration 5 --wait
```

To try a shot cheaply first, add `--draft`; see [Drafts](drafts.md).

With a first frame and no `--aspect`, most providers make the video the shape of the image. Krea
can't, and neither can fal or Higgsfield for `magi-2`, so they are used for a first frame only when
you give `--aspect`.

## Naming references in the prompt

Name a reference by its position: `@image1` is the first `--ref-image`, `@video1` the first
`--ref-video`, `@audio1` the first `--ref-audio`. Providers spell these names differently, and cheapgen rewrites them for the
provider that gets the job. No provider documents such names for `magi-2`; saying "the first reference
image" is safer there.

## How many references a model takes

| Model | Reference images | Reference videos | Reference audio | Audio with no image or video |
|---|---|---|---|---|
| seedance-2.0, -fast, -mini | up to 9 | up to 3, 15 seconds in total | up to 3, 15 seconds in total | no |
| seedance-2.5, seedance-2.6 | up to 30 | up to 10, 30 seconds in total | up to 10, 30 seconds in total | yes, on some providers |
| seedance-2.5-flash, seedance-2.6-flash, magi-2 | up to 10 | up to 5, 30 seconds in total | up to 5, 30 seconds in total | yes, on some providers |

Each reference video is at least 2 seconds long.

`cheapgen models --json` shows the same limits for scripts, under `references`, and the edit and
extend ranges below under `videoInput`.

## Editing and extending a video

| | seedance-2.0, -fast, -mini | seedance-2.5, seedance-2.6 and their -flash models |
|---|---|---|
| Video to edit | 2 to 15 seconds | 4 to 30 seconds |
| Video to extend | 2 to 15 seconds; adds 4 to 15 | 2 to 30 seconds; adds 4 to 30 |
| Providers | WaveSpeed | Kie, WaveSpeed, fal, Higgsfield (seedance-2.5 only) |

- An edit keeps the video's length (at least 4 seconds: a shorter video gives a 4-second
  result) and its shape, so `--duration` and `--aspect` aren't taken.
- An extension keeps the video's shape; `--duration` is the length of the new part (5 if not
  given).
- Replicate isn't used: its API has no way to say "edit" or "extend".
- `magi-2` can't edit or extend a video.

## Input files

- **Images** are PNG, JPEG or WebP, up to 30 MB, with each side between 300 and 6000 pixels and
  a width-to-height ratio between 0.4 and 2.5.
- **Audio** is WAV or MP3, up to 15 MB and at least 2 seconds long. Higgsfield's upload takes
  WAV but not MP3, so a local MP3 leaves it out of the quote.
- **Videos** are MP4 or MOV, up to 200 MB, with each side between 300 and 6000 pixels.
  - cheapgen reads a local video's length from the file.
  - For a video given as a URL, add `--input-seconds` with its length (all URL videos together,
    at least 2 seconds for each reference video). Without it, providers that charge for the input
    video show "price unknown" in the quote, and a run on one of them needs `--yes`.
  - Higgsfield's upload takes MP4 but not MOV. WaveSpeed's and Replicate's take files up to
    100 MB. fal takes at most 50 MB of reference video in total on the 2.0 models.
  - Kie takes videos of 480p to 720p size only (409,600 to 927,408 pixels) on the 2.0 and 2.5
    models, and up to 50 MB each on the 2.0 models. On the 2.6 models it has neither limit.
  - A local file over a limit leaves that provider out of the quote; a URL isn't checked, so the
    provider may refuse it.
- **Local files or URLs.** cheapgen checks a local file before it sends anything, and uploads it
  to the provider that runs the job, and to no other. It doesn't fetch URLs.
- **Real people.** The model rejects reference images that show a real person's face.

## Price

A last frame, reference images and audio don't change the price: no provider charges for each
image or for audio.

An input video does. Each provider charges differently, so the cheapest one depends on the
video's length:

| Provider | Reference video | Edit | Extend |
|---|---|---|---|
| Kie | input + output seconds, at a lower rate | the same (2.5, 2.6) | the same (2.5, 2.6) |
| Replicate | output seconds, at a higher rate | — | — |
| WaveSpeed | input + output seconds, at a lower rate | 2.0: input + output; 2.5, 2.6: input seconds | 2.0: new seconds; 2.5, 2.6: input + new seconds |
| fal | input + output, per token, at a lower rate | the same | the same |
| Higgsfield | output seconds, at its with-video rate | input seconds | new seconds |
| OpenRouter, Krea | input + output, per token, at a lower rate | — | — |

WaveSpeed counts each input clip as at least 2 seconds, and never less input than two thirds of
the output. OpenRouter and Krea also count at least two thirds of the output, rounded up.
OpenRouter has no upload, so a local reference video or audio file leaves it out of the quote. `cheapgen quote` with the same flags shows what each provider would charge.
