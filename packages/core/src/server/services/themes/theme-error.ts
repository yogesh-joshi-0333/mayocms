export class ThemeError extends Error {
  public readonly code: string;
  public readonly httpStatus: number;

  constructor(code: string, message: string, httpStatus: number = 400) {
    super(message);
    this.name = 'ThemeError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}
