import type { Session } from "@supabase/supabase-js";
import { MAX_NAME, NAME_KEY, cleanName } from "../ui/share";
import { errorText, supabase } from "./client";

/** Who is signed in, and signing in and out. */

export interface Account {
  readonly id: string;
  readonly email: string | null;
  /** A guest: signed in without an email, to sit at a friend's table. Nothing of a guest's is synced. */
  readonly guest: boolean;
  readonly name: string;
}

let account: Account | null = null;
let ready: Promise<void> | null = null;
/** The profile's name on its way. */
let naming: Promise<void> = Promise.resolve();
const listeners = new Set<(account: Account | null) => void>();

/** The name this device's player goes by before they have a profile: the one they share games under, if any. */
export function localName(): string {
  try {
    return cleanName(localStorage.getItem(NAME_KEY)) ?? "Player";
  } catch {
    return "Player";
  }
}

/** Keeps the name this device's player goes by. */
export function rememberName(name: string): void {
  try {
    localStorage.setItem(NAME_KEY, name);
  } catch {
    // Kept for this visit only.
  }
}

async function profileName(id: string): Promise<string | null> {
  const { data } = await supabase.from("profiles").select("display_name").eq("id", id).maybeSingle();
  return cleanName((data as { display_name?: string } | null)?.display_name);
}

async function adopt(session: Session | null): Promise<void> {
  const user = session?.user ?? null;
  // A refreshed token for the same player is no news.
  if ((user?.id ?? null) === (account?.id ?? null)) return;
  if (!user) {
    account = null;
  } else {
    const guest = user.is_anonymous === true;
    account = { id: user.id, email: user.email ?? null, guest, name: (guest ? null : account?.name) ?? localName() };
    // The profile's name arrives a moment later; nothing waits for it but a table about to be joined (accountNamed).
    naming = profileName(user.id).then(
      (name) => {
        if (name && account?.id === user.id && !guest) {
          account = { ...account, name };
          announce();
        }
      },
      () => {},
    );
  }
  announce();
}

function announce(): void {
  for (const listener of listeners) {
    try {
      listener(account);
    } catch (error) {
      console.error(error);
    }
  }
}

/** Reads the kept session (finishing a sign-in that came back in the address) and follows changes to it. */
export function startAuth(): Promise<void> {
  return (ready ??= (async () => {
    // The callback must not await Supabase calls itself (the client holds a lock while it runs).
    supabase.auth.onAuthStateChange((_event, session) => void setTimeout(() => void adopt(session), 0));
    const { data } = await supabase.auth.getSession();
    await adopt(data.session);
    // The sign-in tokens have been read; they shouldn't stay in the address bar.
    if (location.hash.includes("access_token=") || location.hash.includes("error_description=") || location.href.endsWith("#")) history.replaceState(null, "", location.pathname + location.search);
  })());
}

/** Resolves once the signed-in player's own name is known, or can't be had soon. */
export async function accountNamed(): Promise<void> {
  await startAuth();
  await Promise.race([naming, new Promise((resolve) => setTimeout(resolve, 2500))]);
}

export function currentAccount(): Account | null {
  return account;
}

/** Calls back on every change. Returns the function that stops it. */
export function onAccount(listener: (account: Account | null) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Where a sign-in comes back to: this page, without whatever game link is in its address. */
const returnAddress = () => location.origin + location.pathname;

/** Emails a sign-in link. Resolves with null, or the reason it couldn't be sent. */
export async function signInWithEmail(email: string): Promise<string | null> {
  const { error } = await supabase.auth.signInWithOtp({ email: email.trim(), options: { emailRedirectTo: returnAddress() } });
  return error ? errorText(error) : null;
}

/** Leaves for Google's sign-in page. Resolves (with the reason) only if that couldn't start. */
export async function signInWithGoogle(): Promise<string | null> {
  const { error } = await supabase.auth.signInWithOAuth({ provider: "google", options: { redirectTo: returnAddress() } });
  return error ? errorText(error) : null;
}

export async function signOut(): Promise<void> {
  await supabase.auth.signOut({ scope: "local" });
  await adopt(null);
}

/**
 * Someone to sit at a table as: the signed-in player, or else a guest (an anonymous sign-in, which the
 * project must allow). Throws with words fit to show if neither is possible.
 */
export async function ensurePlayer(name: string): Promise<Account> {
  await startAuth();
  if (account) return account;
  const { data, error } = await supabase.auth.signInAnonymously();
  if (error || !data.session) throw new Error(error && /anonymous/i.test(error.message) ? "Sign in to play with friends (guest play is turned off for this site)." : errorText(error ?? "Couldn't sign in"));
  await adopt(data.session);
  account = { ...account!, name: cleanName(name) ?? localName() };
  return account;
}

/** Changes the name others see. Resolves with null, or the reason it couldn't be saved. */
export async function setDisplayName(raw: string): Promise<string | null> {
  const name = cleanName(raw);
  if (!account || !name) return "Type a name first.";
  try {
    localStorage.setItem(NAME_KEY, name);
  } catch {
    // Kept for this visit only.
  }
  const { error } = await supabase.from("profiles").upsert({ id: account.id, display_name: name.slice(0, MAX_NAME) });
  if (error) return errorText(error);
  account = { ...account, name };
  announce();
  return null;
}

/**
 * A signed-in player who has never picked a name takes this one (the name they have just sat down at a
 * table under). The profile is read first, so a name picked on another device is never written over.
 */
export async function nameIfUnnamed(raw: string): Promise<void> {
  const me = account;
  if (!me || me.guest || me.name !== "Player") return;
  try {
    const kept = await profileName(me.id);
    if ((kept === null || kept === "Player") && account?.id === me.id) await setDisplayName(raw);
  } catch {
    // Not now: the name is still used at the table, and can be saved from the Online sheet.
  }
}
