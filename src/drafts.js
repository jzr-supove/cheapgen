// Seedance 2.5 drafts: a 480p video that the provider that made it can finish at 1080p or 4k.
// models.json says who makes them: a provider entry's `draft` has the days a draft stays
// finishable, the finishing endpoint or model (`finishId`) and the field for the draft's id.
const DAY_MS = 24 * 60 * 60 * 1000;

/** The provider's `draft` block for a model, or undefined. */
export const draftEntry = (catalog, providerId, model) => catalog.models[model]?.providers?.[providerId]?.draft;

/** Until when a draft submitted at `submittedAt` can be finished, as an ISO time. */
export const finishBefore = (draft, submittedAt) => new Date(Date.parse(submittedAt) + draft.days * DAY_MS).toISOString();

/** What to tell the user about a draft that was made. */
export const finishHint = (job, before) => `This is a draft. Finish it at 1080p or 4k before ${before.slice(0, 16).replace('T', ' ')} UTC `
  + `with: cheapgen finish ${job}`;

/**
 * The request that finishes a draft, from what the spend log keeps of it (its mode and logged
 * params). It carries what the price depends on; the provider is sent only `finish.draftId` and
 * the resolution.
 */
export function finishRequest(catalog, { model, mode, params }, { resolution, job, draftId }) {
  const auto = params.duration === 'auto';
  const { frameSeries, durations } = catalog.models[model];
  return Object.freeze({
    model, kind: 'video', frameSeries: frameSeries ?? model, mode, resolution, aspectRatio: params.aspectRatio,
    duration: auto ? -1 : params.duration, autoDuration: auto, maxDuration: durations.max, audio: params.audio, count: 1,
    ...(params.inputSeconds === undefined ? {} : { videoInput: true, inputSeconds: params.inputSeconds }),
    finish: Object.freeze({ job, draftId }),
  });
}
