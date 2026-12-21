import { describe, expect, it } from "vitest";
import { leakedSecrets, looksSecret, publicSupabase, secretValues } from "../../scripts/secretGuard";

const jwt = (role: string) => `eyJhbGciOiJIUzI1NiJ9.${btoa(JSON.stringify({ role })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}.sig`;

describe("keeping server secrets out of the browser build", () => {
  const env = {
    NEXT_PUBLIC_SUPABASE_URL: "https://abc.supabase.co",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: jwt("anon"),
    SUPABASE_URL: "https://abc.supabase.co",
    SUPABASE_ANON_KEY: jwt("anon"),
    SUPABASE_SERVICE_ROLE_KEY: jwt("service_role"),
    SUPABASE_SECRET_KEY: "sb_secret_0123456789abcdef",
    SUPABASE_JWT_SECRET: "super-secret-jwt-signing-key",
    POSTGRES_PASSWORD: "p4ssw0rd-very-long",
    POSTGRES_URL: "postgres://postgres:p4ssw0rd-very-long@db.abc.supabase.co:6543/postgres",
    POSTGRES_USER: "postgres",
    POSTGRES_HOST: "db.abc.supabase.co",
  };

  it("reads only the public address and key", () => {
    expect(publicSupabase(env)).toEqual({ url: "https://abc.supabase.co", key: jwt("anon") });
    expect(publicSupabase({ ...env, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_xyz" }).key).toBe("sb_publishable_xyz");
    expect(publicSupabase({ ...env, VITE_SUPABASE_URL: "http://127.0.0.1:54321", VITE_SUPABASE_ANON_KEY: "local" })).toEqual({ url: "http://127.0.0.1:54321", key: "local" });
  });

  it("is off unless both are there: the server-only names don't count", () => {
    expect(publicSupabase({})).toEqual({ url: "", key: "" });
    expect(publicSupabase({ SUPABASE_URL: "https://abc.supabase.co", SUPABASE_ANON_KEY: jwt("anon"), SUPABASE_SERVICE_ROLE_KEY: jwt("service_role") })).toEqual({ url: "", key: "" });
    expect(publicSupabase({ NEXT_PUBLIC_SUPABASE_URL: "https://abc.supabase.co" })).toEqual({ url: "", key: "" });
  });

  it("refuses a secret key offered as the public one", () => {
    expect(looksSecret(jwt("service_role"))).toBe(true);
    expect(looksSecret("sb_secret_abc")).toBe(true);
    expect(looksSecret(jwt("anon"))).toBe(false);
    expect(looksSecret("sb_publishable_abc")).toBe(false);
    expect(() => publicSupabase({ ...env, NEXT_PUBLIC_SUPABASE_ANON_KEY: jwt("service_role") })).toThrow(/secret/);
    expect(() => publicSupabase({ ...env, VITE_SUPABASE_ANON_KEY: "sb_secret_abc" })).toThrow(/secret/);
  });

  it("finds a secret value in built code, and doesn't cry wolf over the public ones", () => {
    const secrets = secretValues(env);
    expect(secrets.map((s) => s.name).sort()).toEqual(["POSTGRES_PASSWORD", "POSTGRES_URL", "SUPABASE_JWT_SECRET", "SUPABASE_SECRET_KEY", "SUPABASE_SERVICE_ROLE_KEY"]);
    const fine = `const url="${env.NEXT_PUBLIC_SUPABASE_URL}",key="${env.NEXT_PUBLIC_SUPABASE_ANON_KEY}";channel.on("postgres_changes")`;
    expect(leakedSecrets(fine, secrets)).toEqual([]);
    expect(leakedSecrets(`${fine};const k="${env.SUPABASE_SERVICE_ROLE_KEY}"`, secrets)).toEqual(["SUPABASE_SERVICE_ROLE_KEY"]);
    expect(leakedSecrets(`x="${env.POSTGRES_URL}"`, secrets).sort()).toEqual(["POSTGRES_PASSWORD", "POSTGRES_URL"]);
  });
});
