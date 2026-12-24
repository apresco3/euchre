/**
 * Whether the online features are built in. The values are put in by the build (vite.config.ts) from
 * the public Supabase address and publishable key; with either missing, everything online is left out
 * and the game is exactly the offline, single-player one.
 *
 * This file is part of the first download, so it must stay tiny and import nothing.
 */

declare const __SUPABASE_URL__: string | undefined;
declare const __SUPABASE_KEY__: string | undefined;

export const SUPABASE_URL: string = typeof __SUPABASE_URL__ === "string" ? __SUPABASE_URL__ : "";
export const SUPABASE_KEY: string = typeof __SUPABASE_KEY__ === "string" ? __SUPABASE_KEY__ : "";

/**
 * Whether the Online sheet offers sign-in by email link. Off for now: Supabase's built-in mail sender
 * allows only a few emails an hour. The code stays; turn this on once a mail service (e.g. Resend on
 * our own domain) is set up as Supabase's SMTP sender. Links already sent still work either way.
 */
export const EMAIL_SIGN_IN = false;

/**
 * Signing in with Google straight from this site, so that Google's page says where you are going by our own address
 * and not Supabase's. The client ID is public (it is in the address of Google's page). Works only from `site`, whose
 * front page must be among the client's authorized redirect URIs in Google Cloud Console, exactly as written here;
 * anywhere else, and while `on` is false, the sign-in goes by way of Supabase as before.
 */
export const GOOGLE = { on: false, site: "https://euchre-room.vercel.app", client: "763868505693-545mlk4vdftk0a0k2ir9ou9r97llcplv.apps.googleusercontent.com" } as const;

/** What a sign-in straight with Google brings back in the address: a token, or why there is none. */
export function googleReturn(hash: string = location.hash): { readonly token: string | null; readonly state: string } | null {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const state = params.get("state");
  if (!state?.startsWith("google.") || !(params.has("id_token") || params.has("error"))) return null;
  return { token: params.get("id_token"), state };
}

/** A link into the online features: a friend's table (#t=CODE), a game to watch (#w=TOKEN) or somebody to have as a friend (#f=CODE). */
export type OnlineLink = { readonly kind: "table"; readonly code: string } | { readonly kind: "watch"; readonly token: string } | { readonly kind: "friend"; readonly code: string };

export function readOnlineLink(hash: string = location.hash): OnlineLink | null {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const table = params.get("t");
  if (table && /^[A-Za-z0-9]{4,12}$/.test(table)) return { kind: "table", code: table.toUpperCase() };
  const friend = params.get("f");
  if (friend && /^[A-Za-z0-9]{8,24}$/.test(friend)) return { kind: "friend", code: friend.toUpperCase() };
  const watch = params.get("w");
  if (watch && /^[A-Za-z0-9_-]{8,64}$/.test(watch)) return { kind: "watch", token: watch };
  return null;
}

/** Whether this page load is the way back from a sign-in (a magic link or Google), which the online part must finish. */
export function returningFromSignIn(): boolean {
  const hash = location.hash;
  return googleReturn(hash) !== null || hash.includes("access_token=") || hash.includes("error_description=") || new URLSearchParams(location.search).has("code");
}

/** Whether someone has signed in on this device before (their session is kept by the Supabase client). */
export function hasStoredSession(): boolean {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i) ?? "";
      if (key.startsWith("sb-") && key.endsWith("-auth-token")) return true;
    }
  } catch {
    // No storage: nobody is signed in.
  }
  return false;
}

/** Whether the online part is wanted soon after the page opens: to sync a signed-in player, or to share this device's games live. */
export function wantsOnlineAtStart(): boolean {
  return hasStoredSession() || sharingLive();
}

/** Whether this device's games are set to be shared live (Online: Share live), read from where that setting is kept. */
export function sharingLive(): boolean {
  try {
    return (JSON.parse(localStorage.getItem("euchre.live") ?? "null") as { on?: unknown } | null)?.on === true;
  } catch {
    return false;
  }
}
