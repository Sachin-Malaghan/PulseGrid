// Consistent API errors (design §7).
export class AppError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) { super(message); }
}
export const badRequest = (m: string, d?: unknown) => new AppError(400, 'bad_request', m, d);
export const unauthorized = (m = 'Sign in required') => new AppError(401, 'unauthorized', m);
export const forbidden = (m = 'Not allowed') => new AppError(403, 'forbidden', m);
export const notFound = (what = 'Resource') => new AppError(404, 'not_found', `${what} not found`);
export const conflict = (m: string) => new AppError(409, 'conflict', m);
export const tooMany = (m = 'Rate limit exceeded') => new AppError(429, 'rate_limited', m);
