import { isDataAgentErrorEnvelope } from "@data-agent/contracts";

export class DataAgentTransportError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryable: boolean;

  constructor(options: { status: number; code: string; message: string; retryable: boolean }) {
    super(options.message);
    this.name = "DataAgentTransportError";
    this.status = options.status;
    this.code = options.code;
    this.retryable = options.retryable;
  }
}

export async function parseHttpErrorResponse(
  response: Response,
  fallbackMessage: string,
): Promise<DataAgentTransportError> {
  const defaultRetryable = response.status >= 500 || response.status === 408 || response.status === 429;
  let parsed: unknown;
  try {
    const text = await response.text();
    if (text) parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }

  if (isDataAgentErrorEnvelope(parsed)) {
    const message = parsed.error.message.trim() || fallbackMessage;
    return new DataAgentTransportError({
      status: response.status,
      code: parsed.error.code,
      message,
      retryable: parsed.error.retryable,
    });
  }

  if (parsed && typeof parsed === "object" && "error" in parsed) {
    const errorObj = (parsed as { error?: unknown }).error;
    if (errorObj && typeof errorObj === "object") {
      const record = errorObj as { code?: unknown; message?: unknown; retryable?: unknown };
      const code = typeof record.code === "string" && record.code.trim() ? record.code : "HTTP_ERROR";
      const message = typeof record.message === "string" && record.message.trim() ? record.message : fallbackMessage;
      const retryable = typeof record.retryable === "boolean" ? record.retryable : defaultRetryable;
      return new DataAgentTransportError({ status: response.status, code, message, retryable });
    }
  }

  return new DataAgentTransportError({
    status: response.status,
    code: "HTTP_ERROR",
    message: fallbackMessage,
    retryable: defaultRetryable,
  });
}
