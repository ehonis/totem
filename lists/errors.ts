export class ListDomainError extends Error {
  declare code: string;
  declare status: number;
  declare details: any;

  constructor(code: string, message: string, { status = 400, details = {} }: { status?: number; details?: any } = {}) {
    super(message);
    this.name = 'ListDomainError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}
