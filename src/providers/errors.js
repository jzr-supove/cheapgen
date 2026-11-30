// Submit failures, classified by adapters.

/** The provider definitely did not create a job: safe to try the next provider. */
export class SubmitRejected extends Error {
  constructor(message, { status = null, code = null } = {}) {
    super(message);
    this.name = 'SubmitRejected';
    this.status = status;
    this.code = code;
  }
}

/**
 * A job may exist and may be billed: never fall back automatically. `details` holds anything that
 * helps find the job later (for example an idempotency key); it goes in the spend log.
 */
export class SubmitUnknown extends Error {
  constructor(message, { status = null, details = null } = {}) {
    super(message);
    this.name = 'SubmitUnknown';
    this.status = status;
    this.details = details;
  }
}
