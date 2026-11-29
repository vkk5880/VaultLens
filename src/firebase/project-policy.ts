import { z } from 'zod';

const project = z.string().regex(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/);

/** Returns true for exact HTTP loopback origins (`localhost`, `127.0.0.1`, `[::1]`). */
export function isLoopbackOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === 'http:' &&
      url.origin === value &&
      (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]')
    );
  } catch {
    return false;
  }
}

const origin = z.string().refine(value => {
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' && url.origin === value) || isLoopbackOrigin(value);
  } catch {
    return false;
  }
});

const schema = z.object({
  environment: z.enum(['dev', 'staging', 'prod']),
  projects: z.object({
    dev: project.optional(),
    staging: project.optional(),
    prod: project.optional(),
  }).strict(),
  allowSharedProject: z.boolean().optional(),
  projectId: project,
  origin,
  allowedOrigins: z.array(origin).min(1).max(16),
  siteKey: z.union([z.string().regex(/^[A-Za-z0-9_-]{20,200}$/), z.literal('')]).optional(),
}).strict();

export type ProjectPolicy = Readonly<{
  environment: 'dev' | 'staging' | 'prod';
  projects: Readonly<{ dev?: string; staging?: string; prod?: string }>;
  allowSharedProject?: boolean;
  projectId: string;
  origin: string;
  allowedOrigins: readonly string[];
  siteKey: string;
}>;

export function projectPolicy(input: unknown): ProjectPolicy | null {
  const parsed = schema.safeParse(input);
  if (!parsed.success) return null;
  const value = parsed.data;
  const activeProject = value.projects[value.environment];
  const providedProjects = Object.values(value.projects).filter((p): p is string => Boolean(p));
  if (
    !activeProject ||
    activeProject !== value.projectId ||
    (!value.allowSharedProject && new Set(providedProjects).size !== providedProjects.length) ||
    !value.allowedOrigins.includes(value.origin)
  ) {
    return null;
  }
  const projects: { dev?: string; staging?: string; prod?: string } = {};
  if (value.projects.dev !== undefined) projects.dev = value.projects.dev;
  if (value.projects.staging !== undefined) projects.staging = value.projects.staging;
  if (value.projects.prod !== undefined) projects.prod = value.projects.prod;
  return Object.freeze({
    environment: value.environment,
    projects: Object.freeze(projects),
    ...(value.allowSharedProject !== undefined ? { allowSharedProject: value.allowSharedProject } : {}),
    projectId: value.projectId,
    origin: value.origin,
    allowedOrigins: Object.freeze(value.allowedOrigins),
    siteKey: value.siteKey ?? '',
  });
}

/** Checks whether the current runtime origin is permitted by the project policy. */
export function isAuthorizedOrigin(policy: ProjectPolicy, runtimeOrigin?: string): boolean {
  if (!policy.allowedOrigins.includes(policy.origin)) return false;
  if (!runtimeOrigin) return true;
  if (policy.allowedOrigins.includes(runtimeOrigin)) return true;
  return (
    isLoopbackOrigin(runtimeOrigin) &&
    (policy.environment === 'dev' || policy.allowedOrigins.some(isLoopbackOrigin))
  );
}

export type CloudFailure = 'ATTESTATION_DENIED' | 'RATE_LIMITED' | 'UNAVAILABLE';
export function cloudFailure(status: number): CloudFailure {
  return status === 401 || status === 403 ? 'ATTESTATION_DENIED' : status === 429 ? 'RATE_LIMITED' : 'UNAVAILABLE';
}
