import { z } from 'zod';

const project = z.string().regex(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/);
const origin = z.string().refine(value => {
 try { const url = new URL(value); return url.protocol === 'https:' && url.origin === value; }
 catch { return false; }
});
const schema = z.object({
 environment: z.enum(['dev', 'staging', 'prod']),
 projects: z.object({ dev: project, staging: project, prod: project }).strict(),
 projectId: project, origin, allowedOrigins: z.array(origin).min(1).max(16),
 siteKey: z.string().regex(/^[A-Za-z0-9_-]{20,200}$/),
}).strict();
export type ProjectPolicy = Readonly<z.infer<typeof schema>>;
export function projectPolicy(input: unknown): ProjectPolicy | null {
 const parsed = schema.safeParse(input);
 if (!parsed.success) return null;
 const value = parsed.data;
 if (new Set(Object.values(value.projects)).size !== 3 ||
     value.projects[value.environment] !== value.projectId ||
     !value.allowedOrigins.includes(value.origin)) return null;
 return Object.freeze({ ...value, projects: Object.freeze(value.projects), allowedOrigins: Object.freeze(value.allowedOrigins) }) as ProjectPolicy;
}
export type CloudFailure = 'ATTESTATION_DENIED' | 'RATE_LIMITED' | 'UNAVAILABLE';
export function cloudFailure(status: number): CloudFailure {
 return status === 401 || status === 403 ? 'ATTESTATION_DENIED' : status === 429 ? 'RATE_LIMITED' : 'UNAVAILABLE';
}
