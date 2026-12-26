export class ThemeError extends Error {
  public readonly code: string;
  public readonly httpStatus: number;
  /** Extra facts for the admin screen, sent along with the error. */
  public readonly details?: Record<string, unknown>;

  constructor(code: string, message: string, httpStatus: number = 400, details?: Record<string, unknown>) {
    super(message);
    this.name = 'ThemeError';
    this.code = code;
    this.httpStatus = httpStatus;
    this.details = details;
  }
}
