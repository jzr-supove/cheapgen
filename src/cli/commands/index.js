import { quote } from './quote.js';
import { run } from './run.js';
import { finish } from './finish.js';
import { status, wait, cancel } from './jobs.js';
import { providers, models, spend, prices } from './info.js';
import { config } from './config.js';
import { skill } from './skill.js';
import { mcp } from './mcp.js';
import { update } from './update.js';

export const COMMANDS = { providers, models, quote, run, finish, status, wait, cancel, spend, prices, config, skill, mcp, update };

export const HELP = `cheapgen: send each AI video or image request to the cheapest connected provider.

Usage:
  cheapgen providers                 list providers, keys, and balances
  cheapgen models [--search TEXT]    list the supported models
  cheapgen quote <model> [params]    price a request on every provider
  cheapgen run <model> --prompt TEXT [params] [options]
  cheapgen finish <job> [--res 1080p|4k] [options]
                                     turn a draft into a full-quality video
  cheapgen status <job>              check a job (job ids look like kie:task_123)
  cheapgen cancel <job>              stop a job (Replicate, fal; Higgsfield while queued)
  cheapgen wait <job>                wait for a job, then download it
  cheapgen spend [--since DATE]      summarize the local spend log
  cheapgen prices [model] [--check]  show bundled prices and how old they are
  cheapgen config set-key <provider> store an API key (asks for it)
  cheapgen config get-key <provider> show whether a key is set (last 4 characters)
  cheapgen config list               list keys and settings
  cheapgen config show | path | set <key> <value>
  cheapgen skill install [--agent claude|codex|cursor|copilot|opencode] [--project]
                                     add the agent skill (also: skill uninstall, skill path)
  cheapgen mcp                       run the MCP server on stdin/stdout, for AI agents
  cheapgen update                    install the latest version with npm

Parameters:
  --prompt TEXT      what to generate
  --image FILE|URL   video models: the first frame (image-to-video)
                     image models: an image to edit; repeat it to combine several
                     (PNG, JPEG or WebP, up to 30 MB each; local files are uploaded)
  --last-image FILE|URL   video: the last frame, together with --image
  --ref-image FILE|URL    video: a reference image (a character, product or style); repeat it
  --ref-audio FILE|URL    video: reference audio (WAV or MP3, 2 to 15 seconds; 30 on
                     magi-2 and the 2.5 and 2.6 models)
  --ref-video FILE|URL    video: a reference video (MP4 or MOV, 2 to 15 seconds; 30 on
                     magi-2 and the 2.5 and 2.6 models); repeat it
                     References can't be combined with --image. Name them in the prompt as
                     @image1, @video1, @audio1. \`cheapgen models --json\` shows how many a model takes.
  --edit-video FILE|URL   video: change this video as the prompt says; the result is as long
                     as the input (no --duration, no --aspect)
  --extend-video FILE|URL video: continue this video; --duration is the length of the new part
  --input-seconds N  the total length of the videos given as URLs (local files are measured);
                     without it, a price that depends on the input's length is unknown
                     Local files are uploaded to the provider that runs the job. The model
                     rejects reference images that show a real person's face.
  --res 480p|720p|1080p|4k (default 720p,     --size 1K|2K|4K|... (images; default 1K, or the model's smallest)
    or 1080p for magi-2)
  --duration SECONDS (default 5)              --aspect 16:9|9:16|1:1|... (default 16:9)
                                              --aspect auto: follow the first input image (the
                                              default when editing an image)
  --audio | --no-audio (default on)           --allow-auto-duration (accept the maximum cost)
  --seed N           repeat a result; only providers that take a seed for the model are used
  --draft            seedance-2.5: a 480p draft that \`cheapgen finish <job>\` can turn into the same
                     video at 1080p or 4k, on the same provider (Kie, fal, Higgsfield or Krea)
  1080p and 4k on seedance-2.0-mini, -fast and seedance-2.5-flash are WaveSpeed's upscaled 720p,
  off by default. Allow them with: cheapgen config set allowVariants true

Run options (finish takes them too, except --provider and --exclude):
  --provider ID      use this provider only     --exclude ID   skip a provider for this run
  --max-cost USD     cost limit for this run     --yes          start even if over the limit
  --dry-run          show the request and estimate, send nothing
  --wait             wait for the result         --timeout SECONDS
  --download DIR     where to save results (default ./cheapgen-out)   --no-download
  --json             machine-readable output

Keys: set KIE_API_KEY, REPLICATE_API_TOKEN, WAVESPEED_API_KEY, FAL_KEY, HIGGSFIELD_API_KEY,
OPENROUTER_API_KEY or KREA_API_KEY, or store one with \`cheapgen config set-key <provider>\`, which asks for the key and hides it.
A Higgsfield key is KEY_ID:KEY_SECRET.
`;
