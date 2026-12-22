# Drafts

Try a shot cheaply, then finish the one you like at 1080p or 4k.

[Back to the README](../README.md)

A draft is a 480p video that the provider can turn into the same shot in full quality. Another run
with the same prompt gives you a different video; finishing a draft regenerates the one you saw. Only `seedance-2.5` has drafts, on Kie, fal, Higgsfield and Krea.

```sh
# What does a draft cost, and what would finishing it cost? Sends nothing to generate.
cheapgen quote seedance-2.5 --duration 5 --draft

# Make a draft
cheapgen run seedance-2.5 --prompt "a paper boat on a pond" --draft --wait

# See the price of finishing it, then finish it
cheapgen finish krea:1a2b... --res 1080p --dry-run
cheapgen finish krea:1a2b... --res 1080p --wait
```

## When it saves money

You pay for the draft and for the finished video. A draft costs as much as any 480p video, and
finishing costs as much as making the video at that resolution. So drafts pay off when you would
otherwise make several videos at 1080p or 4k to get one good one. If the first try is usually fine,
skip the draft.

## Making a draft

- `--draft` works with `quote` and `run`, and with every kind of input: frames, references, and a
  video to edit or extend.
- A draft is always 480p.
- cheapgen picks the cheapest provider that makes drafts. The quote also shows the price of
  finishing there.

## Finishing a draft

- `cheapgen finish <job>` takes the job id of a draft that is done. `--res` is `1080p` (the default)
  or `4k`.
- Nothing else about the video can change: the prompt, inputs, length, shape and sound come from
  the draft.
- **Same provider.** Only the provider and account that made a draft can finish it, so there is no
  cheaper provider to fall back to.
- **Time limit.** 7 days on Kie and Higgsfield, 14 days on fal and Krea.
- **Same computer.** cheapgen finds the draft in your local spend log.
- The [cost limit](configuration.md) applies. A 1080p video usually costs more than the default
  limit of $1, so cheapgen asks for `--yes` or `--max-cost`.
- `--dry-run`, `--wait`, `--timeout`, `--download` and `--json` work as for
  [`run`](commands.md#run-options).
