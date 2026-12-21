/**
 * Send email over adapter callbacks, with address parsing and message validation that run before
 * any adapter. Adapters for real providers implement `EmailClientArgs`.
 * @module
 */
export * from "./EmailError.ts";
export * from "./EmailAddress.ts";
export * from "./EmailMessage.ts";
export * from "./EmailClient.ts";
export * from "./MemoryEmailAdapter.ts";
