export type DataAgentRuntimeErrorCode =
  | "INVALID_COMMAND"
  | "UNSUPPORTED_PROTOCOL_VERSION"
  | "INVALID_CONTEXT"
  | "SESSION_ACCESS_DENIED"
  | "SESSION_BUSY"
  | "CLARIFICATION_SETTLED"
  | "LLM_NOT_CONFIGURED";

export class DataAgentRuntimeError extends Error {
  readonly code: DataAgentRuntimeErrorCode;
  readonly details?: unknown;

  constructor(
    code: DataAgentRuntimeErrorCode,
    message: string,
    details?: unknown,
  ) {
    super(message);
    this.name = "DataAgentRuntimeError";
    this.code = code;
    this.details = details;
  }
}
