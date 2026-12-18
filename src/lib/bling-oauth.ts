import "server-only";

import { cookies } from "next/headers";
import { getServerAuth } from "./session";

const authorizeUrl = "https://www.bling.com.br/Api/v3/oauth/authorize";
const tokenUrl = "https://api.bling.com.br/Api/v3/oauth/token";
export const blingApiUrl = "https://api.bling.com.br/Api/v3";

const stateCookie = "maney_bling_state";
const accessCookie = "maney_bling_access";
const refreshCookie = "maney_bling_refresh";
const cookiePath = "/api/bling";
const refreshLifetime = 30 * 24 * 60 * 60;

export const noStore = { "Cache-Control": "private, no-store" };

function credentials() {
  const id = process.env.BLING_CLIENT_ID;
  const secret = process.env.BLING_CLIENT_SECRET;
  return id && secret ? { id, secret } : null;
}

export const blingConfigured = () => credentials() !== null;

/** Supabase user id of the signed-in Maney user, or null. */
export async function currentUserId() {
  const client = await getServerAuth({ writable: true });
  if (!client) return null;
  const { data, error } = await client.auth.getClaims();
  const claims = error ? null : data?.claims;
  return claims?.sub && claims.role === "authenticated" ? claims.sub : null;
}

const cookieOptions = (maxAge: number) => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: cookiePath,
  maxAge,
});

// Tokens are bound to the Maney user that connected them, so another account
// signed in on the same browser never reuses them.
const bound = (userId: string, token: string) => userId + "." + token;
function unbind(userId: string, value: string | undefined) {
  const prefix = userId + ".";
  return value?.startsWith(prefix) ? value.slice(prefix.length) : null;
}

export async function startAuthorization(userId: string) {
  const app = credentials();
  if (!app) throw new Error("Bling não configurado.");
  const state = crypto.randomUUID();
  const store = await cookies();
  store.set(stateCookie, bound(userId, state), cookieOptions(10 * 60));
  const url = new URL(authorizeUrl);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", app.id);
  url.searchParams.set("state", state);
  return url;
}

export async function consumeState(userId: string, state: string | null) {
  const store = await cookies();
  const expected = unbind(userId, store.get(stateCookie)?.value);
  store.set(stateCookie, "", cookieOptions(0));
  return !!state && !!expected && state === expected;
}

type TokenResponse = {
  access_token: string;
  refresh_token: string;
  expires_in: number;
};

async function requestTokens(body: Record<string, string>) {
  const app = credentials();
  if (!app) throw new Error("Bling não configurado.");
  const response = await fetch(tokenUrl, {
    method: "POST",
    cache: "no-store",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "1.0",
      Authorization:
        "Basic " + Buffer.from(app.id + ":" + app.secret).toString("base64"),
      "enable-jwt": "1",
    },
    body: new URLSearchParams(body),
  });
  const json = (await response.json().catch(() => null)) as
    (TokenResponse & { error?: { description?: string } }) | null;
  if (!response.ok || !json?.access_token || !json.refresh_token)
    throw new Error(
      json?.error?.description || "O Bling recusou a autorização.",
    );
  return json;
}

async function saveTokens(userId: string, tokens: TokenResponse) {
  const store = await cookies();
  // Renew a minute early so a request never starts with an expiring token.
  const accessLifetime = Math.max(60, Number(tokens.expires_in) - 60);
  store.set(
    accessCookie,
    bound(userId, tokens.access_token),
    cookieOptions(accessLifetime),
  );
  store.set(
    refreshCookie,
    bound(userId, tokens.refresh_token),
    cookieOptions(refreshLifetime),
  );
  return tokens.access_token;
}

export async function exchangeCode(userId: string, code: string) {
  await saveTokens(
    userId,
    await requestTokens({ grant_type: "authorization_code", code }),
  );
}

export async function hasConnection(userId: string) {
  const store = await cookies();
  return !!unbind(userId, store.get(refreshCookie)?.value);
}

/** Current access token, renewed with the refresh token when needed. */
export async function accessToken(userId: string, forceRefresh = false) {
  const store = await cookies();
  const access = unbind(userId, store.get(accessCookie)?.value);
  if (access && !forceRefresh) return access;
  const refresh = unbind(userId, store.get(refreshCookie)?.value);
  if (!refresh) return null;
  try {
    return await saveTokens(
      userId,
      await requestTokens({
        grant_type: "refresh_token",
        refresh_token: refresh,
      }),
    );
  } catch {
    await disconnect();
    return null;
  }
}

export async function disconnect() {
  const store = await cookies();
  for (const name of [accessCookie, refreshCookie, stateCookie])
    store.set(name, "", cookieOptions(0));
}
