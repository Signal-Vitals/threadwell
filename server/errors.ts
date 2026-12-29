export class HttpError extends Error {
  status: number;
  details?: Record<string, unknown>;
  constructor(status: number, message: string, details?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.details = details;
  }
}
export const badRequest = (message: string, details?: Record<string, unknown>) => new HttpError(400, message, details);
export const forbidden = (message = 'Your role does not allow this.') => new HttpError(403, message);
export const notFound = (what = 'That record') => new HttpError(404, `${what} was not found, or you cannot see it.`);
export const conflict = (message: string, details?: Record<string, unknown>) => new HttpError(409, message, details);
