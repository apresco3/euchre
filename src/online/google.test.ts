import { beforeEach, expect, it, vi } from "vitest";

const signIn = vi.fn(async (_: unknown): Promise<{ error: Error | null }> => ({ error: null }));
const bySupabase = vi.fn(async (_: unknown) => ({ error: null }));
vi.mock("./client", () => ({ supabase: { auth: { signInWithIdToken: signIn, signInWithOAuth: bySupabase } }, errorText: String }));

const kept = new Map<string, string>();
const place = { hash: "", pathname: "/", search: "", origin: "https://euchre-room.vercel.app" };
beforeEach(() => {
  kept.clear();
  signIn.mockClear();
  vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
  vi.stubGlobal("location", place);
  vi.stubGlobal("history", { replaceState: () => void (place.hash = "") });
});

it("asks Google to come straight back here, and signs in with what it brings", async () => {
  const { googleAddress, finishGoogle } = await import("./auth");
  const asked = new URL(await googleAddress()).searchParams;
  expect(asked.get("redirect_uri")).toBe("https://euchre-room.vercel.app/");
  expect(asked.get("response_type")).toBe("id_token");
  const { nonce } = JSON.parse(kept.get("euchre.google")!) as { nonce: string };
  expect(asked.get("nonce")).toMatch(/^[0-9a-f]{64}$/);
  expect(asked.get("nonce")).not.toBe(nonce);
  place.hash = `#state=${asked.get("state")}&id_token=a.b.c&authuser=0`;
  await finishGoogle();
  expect(signIn).toHaveBeenCalledWith({ provider: "google", token: "a.b.c", nonce });
  expect(place.hash).toBe("");
  expect(kept.size).toBe(0);
});

it("goes by way of Supabase when the token isn't taken", async () => {
  const { googleAddress, finishGoogle } = await import("./auth");
  const state = new URL(await googleAddress()).searchParams.get("state");
  signIn.mockResolvedValueOnce({ error: new Error("no") });
  const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
  place.hash = `#state=${state}&id_token=a.b.c`;
  await finishGoogle();
  quiet.mockRestore();
  expect(bySupabase).toHaveBeenCalledOnce();
});

it("takes no token that wasn't asked for here, and none after a refusal", async () => {
  const { googleAddress, finishGoogle } = await import("./auth");
  place.hash = "#state=google.1234&id_token=a.b.c";
  await finishGoogle();
  await googleAddress();
  place.hash = "#state=google.1234&id_token=a.b.c";
  await finishGoogle();
  const state = new URL(await googleAddress()).searchParams.get("state");
  place.hash = `#error=access_denied&state=${state}`;
  await finishGoogle();
  expect(signIn).not.toHaveBeenCalled();
});

it("knows a return from Google from the site's other links", async () => {
  const { googleReturn, returningFromSignIn } = await import("./config");
  expect(googleReturn("#t=ABCD")).toBeNull();
  expect(googleReturn("#access_token=x&state=y")).toBeNull();
  place.hash = "#state=google.1&id_token=x";
  expect(returningFromSignIn()).toBe(true);
  place.hash = "";
});
