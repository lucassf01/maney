import {
  blingConfigured,
  currentUserId,
  disconnect,
  hasConnection,
  noStore,
} from "@/lib/bling-oauth";

const sameOrigin = (request: Request) =>
  request.headers.get("X-Maney-Workspace") === "1";

export async function GET(request: Request) {
  if (!sameOrigin(request))
    return new Response(null, { status: 403, headers: noStore });
  const userId = await currentUserId();
  if (!userId) return new Response(null, { status: 401, headers: noStore });
  return Response.json(
    {
      configured: blingConfigured(),
      connected: await hasConnection(userId),
    },
    { headers: noStore },
  );
}

export async function DELETE(request: Request) {
  if (!sameOrigin(request))
    return new Response(null, { status: 403, headers: noStore });
  const userId = await currentUserId();
  if (!userId) return new Response(null, { status: 401, headers: noStore });
  await disconnect();
  return new Response(null, { status: 204, headers: noStore });
}
