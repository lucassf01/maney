import { notFound, redirect } from "next/navigation";
import { Workspace } from "@/components/workspace";
import { requireProfile } from "@/lib/session";
export default async function Page({
  params,
}: {
  params: Promise<{ route?: string[] }>;
}) {
  const { route } = await params;
  const path = route?.join("/") ?? "";
  // These pages became tabs of the settings page; keep old links working.
  if (["contatos", "contas", "categorias"].includes(path))
    redirect(`/configuracoes?aba=${path}`);
  if (
    ![
      "",
      "caixas-e-bancos",
      "pagar",
      "receber",
      "fluxo-de-caixa",
      "dre",
      "configuracoes",
      "perfil",
    ].includes(path)
  )
    notFound();
  const profile = await requireProfile();
  return <Workspace page={path} profile={profile} />;
}
