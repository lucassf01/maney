import {
  consumeState,
  currentUserId,
  exchangeCode,
  noStore,
} from "@/lib/bling-oauth";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const back = (result: string) =>
    new Response(null, {
      status: 303,
      headers: {
        ...noStore,
        Location: new URL(
          "/configuracoes?aba=dados&bling=" + result,
          request.url,
        ).toString(),
      },
    });

  const userId = await currentUserId();
  if (!userId) return Response.redirect(new URL("/login", request.url), 303);
  if (!(await consumeState(userId, url.searchParams.get("state"))))
    return back("erro");
  const code = url.searchParams.get("code");
  if (!code) return back("negado");
  try {
    await exchangeCode(userId, code);
    return back("conectado");
  } catch {
    return back("erro");
  }
}
