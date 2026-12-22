import {
  blingConfigured,
  currentUserId,
  noStore,
  startAuthorization,
} from "@/lib/bling-oauth";

export async function GET(request: Request) {
  const userId = await currentUserId();
  if (!userId) return Response.redirect(new URL("/login", request.url), 303);
  if (!blingConfigured())
    return Response.redirect(
      new URL("/configuracoes?aba=dados&bling=nao-configurado", request.url),
      303,
    );
  const url = await startAuthorization(userId);
  return new Response(null, {
    status: 303,
    headers: { ...noStore, Location: url.toString() },
  });
}
