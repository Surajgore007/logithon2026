export class AppError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const badRequest = (message: string, details?: unknown) => new AppError(400, 'bad_request', message, details);
export const unauthorized = (message = 'Please sign in') => new AppError(401, 'unauthorized', message);
export const forbidden = (message = 'You do not have access to this') => new AppError(403, 'forbidden', message);
export const notFound = (what = 'Item') => new AppError(404, 'not_found', `${what} not found`);
export const conflict = (message: string, details?: unknown) => new AppError(409, 'conflict', message, details);
export const tooMany = (message = 'Too many attempts. Please wait and try again.') => new AppError(429, 'rate_limited', message);

/** Raised when an optimistic-concurrency version check fails. */
export const staleVersion = (what: string) =>
  new AppError(409, 'stale_version', `${what} was changed by someone else. Reload to see the latest version, then try again.`);
