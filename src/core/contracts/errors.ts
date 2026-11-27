import { z } from 'zod';

export const errorCode = z.enum(['POLICY_DENIED','STALE_OPERATION','MODEL_UNAVAILABLE','INVALID_INPUT','STORAGE_FULL','CONFLICT','QUOTA','TIMEOUT','CANCELLED','INTERNAL']);
export type ErrorCode = z.infer<typeof errorCode>;
const retryable = new Set<ErrorCode>(['MODEL_UNAVAILABLE','STORAGE_FULL','CONFLICT','QUOTA','TIMEOUT']);
export const safeError = z.object({ code: errorCode, retryable: z.boolean() }).strict()
  .refine(value => value.retryable === retryable.has(value.code));
export type SafeError = z.infer<typeof safeError>;
export function failure(code: ErrorCode): SafeError {
  return { code, retryable: retryable.has(code) };
}
