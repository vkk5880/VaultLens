import { z } from 'zod';

const project = z.string().regex(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/);
const publicConfig = z.object({
  apiKey: z.string().regex(/^AIza[A-Za-z0-9_-]{35}$/),
  appId: z.string().regex(/^1:\d+:web:[a-f0-9]+$/),
  projectId: project,
  authDomain: z.string().min(1).max(253),
}).strict();

const environment = z.object({
  mode: z.enum(['dev', 'staging', 'prod']),
  devProject: project.optional(),
  stagingProject: project.optional(),
  prodProject: project.optional(),
  allowSharedProject: z.boolean().optional(),
  config: publicConfig,
}).strict();

export type PublicFirebaseConfig = Readonly<z.infer<typeof publicConfig>>;
export type FirebaseConfigResult =
  | { readonly state: 'disabled'; readonly reason: 'INVALID_CONFIG' | 'PROJECT_MISMATCH' }
  | { readonly state: 'configured'; readonly config: PublicFirebaseConfig };

export function validateFirebaseConfig(input: unknown): FirebaseConfigResult {
  const parsed = environment.safeParse(input);
  if (!parsed.success) return { state: 'disabled', reason: 'INVALID_CONFIG' };
  const { mode, devProject, stagingProject, prodProject, allowSharedProject, config } = parsed.data;
  const expected = mode === 'dev' ? devProject : mode === 'staging' ? stagingProject : prodProject;
  const providedProjects = [devProject, stagingProject, prodProject].filter((p): p is string => Boolean(p));
  if (
    !expected ||
    (!allowSharedProject && new Set(providedProjects).size !== providedProjects.length) ||
    config.projectId !== expected ||
    config.authDomain !== expected + '.firebaseapp.com'
  ) {
    return { state: 'disabled', reason: 'PROJECT_MISMATCH' };
  }
  return { state: 'configured', config: Object.freeze(config) };
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** Reads only the expected public Vite fields; never forwards arbitrary environment values. */
export function readFirebaseConfig(env: Readonly<Record<string, unknown>>): FirebaseConfigResult {
  return validateFirebaseConfig({
    mode: env.VITE_FIREBASE_ENV,
    devProject: optionalString(env.VITE_FIREBASE_DEV_PROJECT),
    stagingProject: optionalString(env.VITE_FIREBASE_STAGING_PROJECT),
    prodProject: optionalString(env.VITE_FIREBASE_PROD_PROJECT),
    ...(env.VITE_FIREBASE_ALLOW_SHARED_PROJECT === 'true' ? { allowSharedProject: true } : {}),
    config: {
      projectId: env.VITE_FIREBASE_PROJECT_ID,
      apiKey: env.VITE_FIREBASE_API_KEY,
      appId: env.VITE_FIREBASE_APP_ID,
      authDomain: env.VITE_FIREBASE_AUTH_DOMAIN,
    },
  });
}

/** Reads public Firebase configuration from the Vite runtime environment (`import.meta.env`). */
export function readRuntimeFirebaseConfig(): FirebaseConfigResult {
  const env = (import.meta as { readonly env?: Readonly<Record<string, unknown>> }).env ?? {};
  return readFirebaseConfig(env);
}
