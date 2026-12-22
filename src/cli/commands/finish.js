// `cheapgen finish <job>`: turn a draft into the same video at 1080p or 4k, on the provider that
// made it. The prompt, inputs, length, shape and sound come from the draft.
import { CliError, EXIT, usageError } from '../../errors.js';
import { ADAPTERS } from '../../providers/index.js';
import { rankCandidates } from '../../router.js';
import { parseJobId } from '../../jobs.js';
import { findJob, joinJobs, readSpend } from '../../spend-log.js';
import { draftEntry, finishBefore, finishRequest } from '../../drafts.js';
import { noExtraArgs } from './shared.js';
import { requireProvider, readStatus } from './jobs.js';
import { launch, launchOptions } from './run.js';

const FLAGS = new Set(['res', 'dry-run', 'max-cost', 'yes', 'wait', 'timeout', 'download', 'no-download', 'json']);

export async function finish(app) {
  noExtraArgs(app, 1, 'cheapgen finish <job> [--res 1080p|4k] [options]');
  const other = Object.keys(app.flags).find((f) => !FLAGS.has(f));
  if (other) {
    throw usageError(`--${other} can't be used with finish: the prompt, inputs, length, shape, sound and provider come from the `
      + 'draft. To change them, make a new draft.');
  }
  const job = app.args[0];
  const { provider, nativeId } = parseJobId(job);

  const record = findJob(app.io.homedir, job);
  if (!record?.submittedAt) {
    throw usageError(`${job} isn't in this computer's spend log, so cheapgen can't tell whether it is a draft.`);
  }
  const draft = record.params?.draft ? draftEntry(app.catalog, provider, record.model) : undefined;
  if (!draft) throw usageError(`${job} is an ordinary video, and only a draft can be finished. Make one with \`cheapgen run ... --draft\`.`);
  const { finishResolutions } = app.catalog.models[record.model].draft;
  const resolution = app.flags.res ?? finishResolutions[0];
  if (!finishResolutions.includes(resolution)) {
    throw usageError(`a draft can be finished at ${finishResolutions.join(' or ')}, not ${resolution}`);
  }
  const options = launchOptions(app, 'video');

  requireProvider(app, provider);
  const before = finishBefore(draft, record.submittedAt);
  if (app.io.now().getTime() > Date.parse(before)) {
    throw new CliError(EXIT.NO_PROVIDER, 'draft_expired', `${ADAPTERS[provider].displayName} keeps a draft for ${draft.days} days, and `
      + `${job} could be finished until ${before}. Nothing was sent. Make a new draft.`, { provider, job });
  }
  const draftId = await readyDraftId(app, { job, provider, nativeId, meta: record.meta });

  const earlier = joinJobs(readSpend(app.io.homedir)).find((j) => j.params?.draftJob === job && j.params.resolution === resolution
    && !['failed', 'cancelled'].includes(j.state));
  if (earlier) app.out.warn(`this draft was already finished at ${resolution}, as ${earlier.job}. Finishing it again can be billed again.`);

  const request = finishRequest(app.catalog, record, { resolution, job, draftId });
  const { ranked } = await rankCandidates(app, request, { provider });
  return launch(app, request, ranked, { ...options, pinned: true });
}

/** The id the provider finishes the draft by. Throws unless the draft succeeded. */
async function readyDraftId(app, { job, provider, nativeId, meta }) {
  const notReady = (why) => new CliError(EXIT.NO_PROVIDER, 'draft_not_ready', `${job} can't be finished: ${why}. Nothing was sent.`,
    { provider, job });
  const s = await readStatus(app, { job, provider, nativeId, meta });
  if (s.state === 'queued' || s.state === 'running') {
    throw notReady(`the draft is still being made. Wait for it with \`cheapgen wait ${job}\``);
  }
  if (s.state !== 'succeeded') throw notReady(`the draft ${s.state}${s.error?.message ? ` (${s.error.message})` : ''}`);
  if (!ADAPTERS[provider].draftIdInResult) return nativeId;
  if (!s.draftId) throw notReady(`${ADAPTERS[provider].displayName}'s result has no draft id`);
  return s.draftId;
}
