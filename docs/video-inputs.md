# Video from frames and references

A video model takes input files in one of three ways. They can't be mixed in one request.

[Back to the README](../README.md)

![Three ways to steer a video: a first frame, a first and a last frame, or references](images/video-inputs.svg)

| Way | Flags | What the model does |
|---|---|---|
| First frame | `--image` | Starts the video from your image (image-to-video) |
| First and last frame | `--image` with `--last-image` | Runs the video from one image to the other |
| References | `--ref-image` and `--ref-audio`, each repeatable | Uses them as characters, products, styles or voices (reference-to-video) |

```sh
# Image to video, from a local file or a URL
cheapgen run seedance-2.0-mini --prompt "the boat drifts away" --image boat.png --wait

# Between a first and a last frame
cheapgen run seedance-2.0 --prompt "day turns to night" --image day.png --last-image night.png --wait

# From reference images, named in the prompt
cheapgen run seedance-2.0 --prompt "@image1 walks through @image2" --ref-image hero.png --ref-image street.jpg --wait

# From a reference image and a voice
cheapgen run seedance-2.0 --prompt "@image1 speaks with the voice of @audio1" --ref-image hero.png --ref-audio voice.wav --wait
```

## Naming references in the prompt

Name a reference by its position: `@image1` is the first `--ref-image`, `@audio1` the first
`--ref-audio`. Providers spell these names differently, and cheapgen rewrites them for the
provider that gets the job.

## How many references a model takes

| Model | Reference images | Reference audio | Audio with no image |
|---|---|---|---|
| seedance-2.0, -fast, -mini | up to 9 | up to 3, 15 seconds in total | no |
| seedance-2.5 | up to 30 | up to 10, 30 seconds in total | yes, on some providers |
| seedance-2.5-flash | up to 10 | up to 5, 30 seconds in total | yes, on some providers |

`cheapgen models --json` shows the same limits for scripts.

## Input files

- **Images** are PNG, JPEG or WebP, up to 30 MB, with each side between 300 and 6000 pixels and
  a width-to-height ratio between 0.4 and 2.5.
- **Audio** is WAV or MP3, up to 15 MB and at least 2 seconds long. Higgsfield's upload takes
  WAV but not MP3, so a local MP3 leaves it out of the quote.
- **Local files or URLs.** cheapgen checks a local file before it sends anything, and uploads it
  to the provider that runs the job, and to no other. It doesn't fetch URLs.
- **Real people.** The model rejects reference images that show a real person's face.

## Price

A last frame or references don't change the price: no provider charges for each image or for
audio.
