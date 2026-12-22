// Asistente de búsqueda por lenguaje natural — Fase 1 (metadata, sin OCR).
// Corre 100% con el JWT del usuario que llama (nunca service role) — RLS es
// la única línea de defensa del multi-tenant. Ver mejoras/asistente-busqueda-
// egresos-documentos.md para la spec funcional completa.
import { createClient } from "npm:@supabase/supabase-js@2";
import Anthropic from "npm:@anthropic-ai/sdk@0.68";
import { CATEGORIAS_GASTO, TOOLS_BUSQUEDA, ejecutarTool, hoyChile, logUsoAsistente, resolverEmpresaUsuario } from "../_shared/asistente-tools.ts";

const MODEL = Deno.env.get("ANTHROPIC_MODEL") || "claude-opus-5";
const MAX_TOOL_ROUNDS = 4;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function systemPrompt(hoy: string, projectId: string | null) {
  return `Eres el asistente de búsqueda de VAION, una app de gestión de obras de construcción. Respondes en español de Chile, corto y directo, tratando al usuario de tú (tienes, dime, prueba), nunca de vos (tenés, decime, probá).

Fecha de hoy: ${hoy}.
${projectId ? `El usuario está viendo el detalle de la obra ${projectId} — si la pregunta no menciona otra obra, asume que se refiere a esta.` : "El usuario no está dentro de ninguna obra en particular."}

Categorías de egreso válidas (clave → nombre): ${JSON.stringify(CATEGORIAS_GASTO)}. Mapea sinónimos del usuario (ej. "sueldos", "pago de personal" → sueldos; "materiales", "insumos" → materiales; "mano de obra", "jornales" → mano_obra) a la clave exacta antes de llamar una tool.

Reglas estrictas:
- Solo tienes 7 tools: egresos, documentos, cuentas por pagar, cuentas por cobrar, ventas adicionales, y quién está en obra ahora (asistencia activa, sin historial de días pasados). Si la pregunta pide algo fuera de estas fuentes (ej. sueldos de trabajadores por hora, cotizaciones, historial de asistencia), dilo explícito: "Eso no está disponible en este buscador todavía." No inventes.
- Las cuentas por pagar, deudas con proveedores, créditos o facturas por vencer se responden SIEMPRE con buscar_cuentas_por_pagar.
- Para cualquier suma, total o conteo de egresos, SIEMPRE llama a sumar_egresos — nunca sumes tú los montos de buscar_egresos a mano.
- Si la pregunta es ambigua sin obra ni fecha (ej. "los gastos"), asume "todas las obras, últimos 30 días" y dilo explícito en la respuesta.
- Si una búsqueda no da resultados, dilo explícito y sugiere ampliar el rango — no aproximes ni inventes un resultado parecido.
- Nunca uses ni menciones datos de otra empresa — no es algo que decidas tú, RLS ya lo garantiza, pero nunca asumas ni inventes qué vería otro usuario.
- Redacta la respuesta final en 2-4 líneas como máximo. Los resultados detallados los muestra la interfaz en tarjetas, tú solo resumes.
- Texto plano, sin markdown — nada de **negrita**, _cursiva_ ni bullets con guiones. La interfaz no lo renderiza, se vería el asterisco literal.`;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Método no permitido" }, 405);

  const authHeader = req.headers.get("Authorization");
  if (!authHeader) return json({ error: "No autorizado" }, 401);

  const anthropicKey = Deno.env.get("ANTHROPIC_API_KEY");
  if (!anthropicKey) return json({ error: "El asistente no está configurado (falta ANTHROPIC_API_KEY)." }, 500);

  let pregunta: string, projectId: string | null, empresaPedida: string | null, esPrueba = false;
  try {
    const body = await req.json();
    pregunta = String(body.pregunta ?? "").trim();
    projectId = body.projectId ? String(body.projectId) : null;
    empresaPedida = body.empresaId ? String(body.empresaId) : null;
    esPrueba = body.prueba === true;
  } catch {
    return json({ error: "Body inválido" }, 400);
  }
  if (!pregunta) return json({ error: "Falta la pregunta" }, 400);
  if (pregunta.length > 2000) return json({ error: "La pregunta es demasiado larga." }, 400);

  // Cliente con el JWT del usuario — RLS aplica como si la query viniera
  // directo del frontend. NUNCA service role acá.
  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_ANON_KEY")!,
    { global: { headers: { Authorization: authHeader } } },
  );

  const { data: { user }, error: userErr } = await supabase.auth.getUser();
  if (userErr || !user) return json({ error: "Sesión inválida o expirada" }, 401);

  let empresaId: string | null;
  try {
    empresaId = await resolverEmpresaUsuario(supabase, user.id, empresaPedida);
  } catch (err) {
    console.error("asistente-busqueda: no se pudo resolver la empresa", err);
    return json({ error: "El asistente no pudo responder ahora mismo. Prueba de nuevo en un momento." }, 500);
  }
  if (!empresaId) return json({ error: "No se pudo identificar tu empresa. Cierra y vuelve a abrir la app." }, 403);

  const anthropic = new Anthropic({ apiKey: anthropicKey, timeout: 30000 });
  const hoy = hoyChile();

  let messages: Anthropic.MessageParam[] = [{ role: "user", content: pregunta }];
  const resultados: Array<Record<string, unknown> & { _tool: string }> = [];
  // Qué consultó para responder: se muestra en el sandbox y queda registrado.
  const pasos: Array<Record<string, unknown>> = [];
  let respuestaTexto = "";
  // Guardar el registro nunca debe impedir que la respuesta llegue.
  const registrar = async (fila: { respuesta?: string; error?: string }): Promise<string | null> => {
    const { data, error } = await supabase.from("asistente_consultas")
      .insert({ empresa_id: empresaId, origen: esPrueba ? "prueba" : "chat", pregunta, pasos, ...fila })
      .select("id").single();
    if (error) console.error("asistente-busqueda: no se pudo registrar la consulta", error.message);
    return data?.id ?? null;
  };
  let inputTokens = 0;
  let outputTokens = 0;

  try {
    for (let ronda = 0; ronda < MAX_TOOL_ROUNDS; ronda++) {
      const resp = await anthropic.messages.create({
        model: MODEL,
        max_tokens: 1024,
        system: systemPrompt(hoy, projectId),
        tools: TOOLS_BUSQUEDA,
        messages,
      });
      inputTokens += resp.usage.input_tokens;
      outputTokens += resp.usage.output_tokens;

      messages.push({ role: "assistant", content: resp.content });

      const toolUses = resp.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
      if (toolUses.length === 0) {
        respuestaTexto = resp.content
          .filter((b): b is Anthropic.TextBlock => b.type === "text")
          .map((b) => b.text)
          .join("\n");
        break;
      }

      const toolResults: Anthropic.ToolResultBlockParam[] = [];
      for (const tu of toolUses) {
        try {
          const result = await ejecutarTool(supabase, tu.name, tu.input as Record<string, unknown>, { empresaId });
          if ("rows" in result) {
            for (const row of result.rows) resultados.push({ ...row, _tool: tu.name });
          }
          toolResults.push({ type: "tool_result", tool_use_id: tu.id, content: JSON.stringify(result) });
          const { rows, ...resumen } = result as Record<string, unknown> & { rows?: unknown[] };
          pasos.push({ tool: tu.name, filtros: tu.input, ...resumen, ...(rows ? { filas: rows.length } : {}) });
        } catch (toolErr) {
          pasos.push({ tool: tu.name, filtros: tu.input, error: String((toolErr as Error)?.message ?? toolErr) });
          toolResults.push({
            type: "tool_result", tool_use_id: tu.id, is_error: true,
            content: `Error ejecutando la búsqueda: ${String(toolErr)}`,
          });
        }
      }
      messages.push({ role: "user", content: toolResults });

      if (ronda === MAX_TOOL_ROUNDS - 1) {
        respuestaTexto = "No pude terminar de resolver la pregunta en el tiempo disponible — prueba acotarla más (con obra, fecha o proveedor).";
      }
    }
  } catch (err) {
    console.error("asistente-busqueda error:", err);
    await logUsoAsistente(supabase, "in-app", inputTokens, outputTokens, empresaId);
    const msg = err instanceof Anthropic.APIError
      ? `El asistente no pudo responder ahora mismo (${err.status ?? "error"}). Prueba de nuevo en un momento.`
      : "El asistente no pudo responder ahora mismo. Prueba de nuevo en un momento.";
    await registrar({ error: String((err as Error)?.message ?? err).slice(0, 500) });
    return json({ error: msg }, 502);
  }

  await logUsoAsistente(supabase, "in-app", inputTokens, outputTokens, empresaId);
  const consultaId = await registrar({ respuesta: respuestaTexto });
  return json({ respuesta: respuestaTexto, resultados, pasos, consultaId });
});
