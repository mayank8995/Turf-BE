export class ApiError extends Error {
  /**
   * @param {number} statusCode HTTP status
   * @param {string} message human-readable message
   * @param {{ code?: string, details?: object }} [extra] machine-readable code and extra data for clients
   */
  constructor(statusCode, message, { code, details } = {}) {
    super(message);
    this.statusCode = statusCode;
    if (code) this.code = code;
    if (details) this.details = details;
  }
}
