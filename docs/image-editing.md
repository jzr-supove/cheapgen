# Editing images

Every image model takes input images. Give `--image` once to edit a picture, or several times to
combine pictures.

[Back to the README](../README.md)

```sh
# Edit one image
cheapgen run seedream-5.5 --prompt "make it night" --image photo.png --wait

# Combine several: repeat --image
cheapgen run nano-banana-2.1 --prompt "put the cat on the sofa" --image cat.png --image sofa.jpg --wait

# What would the edit cost, and where?
cheapgen quote seedream-5.5 --image photo.png
```

## Input files

- **Formats.** PNG, JPEG or WebP, up to 30 MB each.
- **Local files or URLs.** A local file is uploaded to the provider that runs the job, and to no
  other. cheapgen doesn't fetch URLs; it passes them on.
- **Limits.** Providers differ in how many inputs they take and how large each may be. `quote`
  lists the providers that can't take a request, with the reason, and `run` skips them.

## Shape of the result

The result follows the first input's shape unless you set `--aspect`. That is `--aspect auto`,
the default when editing.

Some providers can't follow an image given as a URL. `quote` says so, and `--aspect 1:1` (or any
other ratio) brings them back.

At 8K (`nano-banana-3` only) a PNG can be about 100 MB, and the job may take longer than the default
wait of 5 minutes; `--timeout 900` waits up to 15.

## Price

Some providers charge for each input image and some don't. The quote includes it, so the cheapest
provider for an edit isn't always the cheapest one for a plain image.
