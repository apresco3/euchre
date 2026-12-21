/**
 * Keeps server secrets out of the browser bundle (used by vite.config.ts, tested in src/online/secretGuard.test.ts).
 *
 * On Vercel the Supabase integration puts both kinds of value in the build's environment: the public
 * address and publishable (anon) key, which are meant for browsers, and the service-role key, JWT
 * secret and database passwords, which must never leave the server. The build therefore:
 *   1. reads only the two public values, by name (never a whole prefix of the environment);
 *   2. refuses a "public" key that is really a secret one;
 *   3. fails if any secret value from the environment turns up in a built file.
 */

type Env = Readonly<Record<string, string | undefined>>;

/** The only names the browser build reads, in order of preference. */
export const PUBLIC_URL_NAMES = ["VITE_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_URL"] as const;
export const PUBLIC_KEY_NAMES = ["VITE_SUPABASE_PUBLISHABLE_KEY", "VITE_SUPABASE_ANON_KEY", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "NEXT_PUBLIC_SUPABASE_ANON_KEY"] as const;

const first = (env: Env, names: readonly string[]): string => names.map((n) => (env[n] ?? "").trim()).find((v) => v !== "") ?? "";

/** Whether a key is one that bypasses row level security: a `sb_secret_` key or a JWT whose role is service_role. */
export function looksSecret(key: string): boolean {
  if (key.startsWith("sb_secret_")) return true;
  const payload = key.split(".")[1];
  if (!payload) return false;
  try {
    const json = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/"))) as { role?: unknown };
    return json.role === "service_role" || json.role === "supabase_admin";
  } catch {
    return false;
  }
}

/** The public Supabase address and key for the browser; both empty when either is missing (online features off). */
export function publicSupabase(env: Env): { url: string; key: string } {
  const url = first(env, PUBLIC_URL_NAMES);
  const key = first(env, PUBLIC_KEY_NAMES);
  if (url === "" || key === "") return { url: "", key: "" };
  if (looksSecret(key)) throw new Error("The public Supabase key in the environment is a secret (service-role) key. Use the anon or publishable key.");
  if (!/^https?:\/\//.test(url)) throw new Error("The Supabase URL in the environment isn't an http(s) address.");
  return { url, key };
}

const SECRET_NAME = /^(SUPABASE_SERVICE_ROLE_KEY|SUPABASE_SECRET_KEY|SUPABASE_JWT_SECRET|POSTGRES_.+)$/;
/** Not secrets, and short common words that would turn up in any code. */
const IGNORED = new Set(["POSTGRES_USER", "POSTGRES_DATABASE", "POSTGRES_HOST"]);

/** The secret values present in the environment, by name. */
export function secretValues(env: Env): { name: string; value: string }[] {
  const allowed = new Set([first(env, PUBLIC_URL_NAMES), first(env, PUBLIC_KEY_NAMES)]);
  return Object.entries(env).flatMap(([name, raw]) => {
    const value = (raw ?? "").trim();
    return SECRET_NAME.test(name) && !IGNORED.has(name) && value.length >= 8 && !allowed.has(value) ? [{ name, value }] : [];
  });
}

/** The names of the secrets whose value appears in `code`. */
export function leakedSecrets(code: string, secrets: readonly { name: string; value: string }[]): string[] {
  return secrets.filter((s) => code.includes(s.value)).map((s) => s.name);
}
