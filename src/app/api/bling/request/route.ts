import {
  accessToken,
  blingApiUrl,
  currentUserId,
  noStore,
} from "@/lib/bling-oauth";

// Read-only access to the financial resources the importer needs.
const allowed =
  /^(contas\/(pagar|receber)(\/\d+)?|borderos\/\d+|categorias\/receitas-despesas|contas-contabeis|contatos\/\d+|caixas(\/\d+)?)$/;

export async function GET(request: Request) {
  if (request.headers.get("X-Maney-Workspace") !== "1")
    return new Response(null, { status: 403, headers: noStore });
  const userId = await currentUserId();
  if (!userId) return new Response(null, { status: 401, headers: noStore });

  const params = new URL(request.url).searchParams;
  const path = params.get("path") ?? "";
  if (!allowed.test(path))
    return Response.json(
      { error: "Recurso do Bling não permitido." },
      { status: 400, headers: noStore },
    );
  params.delete("path");
  const target = blingApiUrl + "/" + path + (params.size ? "?" + params : "");

  const call = (token: string) =>
    fetch(target, {
      cache: "no-store",
      headers: {
        Accept: "application/json",
        Authorization: "Bearer " + token,
        "enable-jwt": "1",
      },
    });

  let token = await accessToken(userId);
  if (!token)
    return Response.json(
      { error: "Conecte o Bling novamente." },
      { status: 401, headers: noStore },
    );
  let response = await call(token);
  if (response.status === 401) {
    token = await accessToken(userId, true);
    if (!token)
      return Response.json(
        { error: "Conecte o Bling novamente." },
        { status: 401, headers: noStore },
      );
    response = await call(token);
  }
  return new Response(await response.text(), {
    status: response.status,
    headers: {
      ...noStore,
      "Content-Type":
        response.headers.get("Content-Type") ?? "application/json",
    },
  });
}
