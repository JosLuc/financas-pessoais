import { collectUserExport } from "@/lib/export-data";
import { requireUser } from "@/lib/supabase/server";

/**
 * GET /exportar → download de todos os dados do usuário (JSON). Exige sessão (requireUser redireciona
 * para /login). Sem cache: o conteúdo é pessoal e sensível.
 */
export async function GET() {
  const { supabase, user } = await requireUser();
  let result;
  try {
    result = await collectUserExport(supabase, user);
  } catch {
    console.error("[export] falha ao exportar dados");
    return Response.json(
      { type: "about:blank", title: "Falha ao exportar", status: 500, detail: "Não foi possível exportar seus dados agora." },
      { status: 500, headers: { "Content-Type": "application/problem+json", "Cache-Control": "no-store" } },
    );
  }
  return new Response(JSON.stringify(result.document, null, 2), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="${result.filename}"`,
      "Cache-Control": "private, no-store",
    },
  });
}
