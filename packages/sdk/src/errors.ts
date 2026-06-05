export class UnitDefinitionError extends Error {
  public override readonly name = 'UnitDefinitionError';
}

export class UnitInputValidationError extends Error {
  public override readonly name = 'UnitInputValidationError';
  constructor(
    message: string,
    public readonly issues: unknown,
  ) {
    super(message);
  }
}

export class UnitOutputValidationError extends Error {
  public override readonly name = 'UnitOutputValidationError';
  constructor(
    message: string,
    public readonly issues: unknown,
  ) {
    super(message);
  }
}

export class SignatureMismatchError extends Error {
  public override readonly name = 'SignatureMismatchError';
}

export class SignatureFormatError extends Error {
  public override readonly name = 'SignatureFormatError';
}

export class SsrfBlockedError extends Error {
  public override readonly name = 'SsrfBlockedError';
  constructor(
    message: string,
    public readonly host: string,
  ) {
    super(message);
  }
}

export class FetchTimeoutError extends Error {
  public override readonly name = 'FetchTimeoutError';
}

/**
 * Thrown when an HTTP request receives a 401 Unauthorized response,
 * signaling the stored credential may be expired/revoked.
 * The engine walker recognises this error and attempts a token refresh + retry.
 */
export class HttpAuthError extends Error {
  public override readonly name = 'HttpAuthError';
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
  }
}
