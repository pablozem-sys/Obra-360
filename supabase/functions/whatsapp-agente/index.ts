// Piloto interno del agente de WhatsApp — Fase 1.
// A diferencia de asistente-busqueda (JWT de usuario, RLS filtra), acá no
// hay sesión de Supabase — un mensaje de WhatsApp no trae JWT. La única
// verificación de identidad es la firma HMAC del webhook (dueña de Meta) +
// el número de origen contra whatsapp_users. empresa_id y rol se resuelven
// UNA VEZ server-side (resolverAcceso) y quedan fijos para toda la
// conversación — nunca se infieren del mensaje ni los decide el modelo.
// Cliente Supabase con service_role: única excepción del proyecto, cada
// query fuerza el filtro de empresa explícito (ver _shared/asistente-tools.ts).
// Desde 2026-09-10 ya no es 100% solo-lectura: crear_tarea y
// cambiar_estado_tarea existen, pero NUNCA mutan datos cuando el modelo
// las invoca — arman una "propuesta" en whatsapp_sesiones (estado
// 'esperando_confirmacion_tarea' + contexto) y devuelven el texto de
// confirmación para que el modelo lo relaye. La ejecución real del
// INSERT/UPDATE solo ocurre cuando el CÓDIGO (no el modelo) detecta una
// respuesta afirmativa al mensaje siguiente — ver procesarMensaje.
import { createClient } from "npm:@supabase/supabase-js@2";
import Anthropic from "npm:@anthropic-ai/sdk@0.68";
import {
  CATEGORIAS_GASTO,
  TOOLS_BUSQUEDA,
  TOOL_RESUMEN_FINANCIERO,
  TOOL_BUSCAR_TAREAS,
  TOOL_CREAR_TAREA,
  TOOL_CAMBIAR_ESTADO_TAREA,
  TOOL_ELIMINAR_TAREA,
  ejecutarTool,
  resolverObraId,
  logUsoAsistente,
} from "../_shared/asistente-tools.ts";
import { calcularNextRunAt } from "../_shared/recordatorios.ts";
import {
  type MatEstado, type PropuestaMaterial, type Acceso,
  TOOLS_MATERIALES, prepararCrearSolicitud, consultarSolicitudes, prepararMarcarLlegada,
  prepararFactura, ejecutarMaterial, seccionPromptMateriales,
} from "./materiales.ts";
import { esSiMaterial, esNoMaterial, materialesHabilitado } from "./materiales-logica.ts";

const MODEL = Deno.env.get("ANTHROPIC_MODEL") || "claude-opus-5";
const MAX_TOOL_ROUNDS = 4;
const GRAPH_API_VERSION = "v21.0";

// ── Dedup de reintentos de Meta por message_id ──────────────────
// Dos capas: en memoria (evita un round-trip a la base para reintentos
// que llegan mientras la misma instancia sigue tibia) + tabla
// whatsapp_processed_messages (fuente de verdad real, sobrevive cold
// starts -- ver migración 20261002170100). El upsert con
// ignoreDuplicates es un INSERT ... ON CONFLICT (message_id) DO NOTHING
// RETURNING atómico: dos invocaciones concurrentes del mismo message_id
// nunca procesan las dos (PostgREST/Postgres resuelven la carrera, no
// hace falta un lock explícito acá).
const MENSAJES_PROCESADOS = new Set<string>();
const MAX_DEDUP = 500;
function marcarEnMemoria(messageId: string) {
  MENSAJES_PROCESADOS.add(messageId);
  if (MENSAJES_PROCESADOS.size > MAX_DEDUP) {
    const primero = MENSAJES_PROCESADOS.values().next().value;
    if (primero) MENSAJES_PROCESADOS.delete(primero);
  }
}
async function yaProcesado(supabase: any, messageId: string): Promise<boolean> {
  if (MENSAJES_PROCESADOS.has(messageId)) return true;
  const { data, error } = await supabase
    .from("whatsapp_processed_messages")
    .upsert({ message_id: messageId }, { onConflict: "message_id", ignoreDuplicates: true })
    .select("message_id");
  if (error) {
    // No bloquear el mensaje por un error de infraestructura -- la capa
    // en memoria + el reintento natural de Meta son la red de respaldo.
    console.error("whatsapp-agente: error en dedup persistente, se sigue solo con la capa en memoria", error);
    marcarEnMemoria(messageId);
    return false;
  }
  marcarEnMemoria(messageId);
  return !data || data.length === 0;
}

// ── Memoria de sesión por número, persistida en whatsapp_sesiones ──
// Primer intento fue un Map en memoria del proceso: los logs de staging
// mostraron que la Edge Function arranca fría en casi cada invocación
// real (cada mensaje trae su propio evento "booted"), así que esa
// memoria no sobrevivía de un mensaje al siguiente — el bot se volvía a
// presentar en cada respuesta. Se pasó a una tabla (deny-all por RLS,
// solo la Edge Function con service_role la toca). Solo se guarda texto
// limpio de cada turno (nunca bloques tool_use/tool_result) para que
// recortar el historial nunca deje un tool_use colgando sin su
// resultado. "Conversación nueva" = más de 2 horas sin actividad. ──
const MAX_MENSAJES_SESION = 12; // últimos 6 intercambios usuario/bot
const VENTANA_SESION_MS = 2 * 60 * 60 * 1000; // 2 horas

type PropuestaTarea =
  | { accion: "crear_tarea"; obra_id: string; obra_nombre: string; tarea_texto: string; asignado_a?: string | null; asignado_nombre?: string | null }
  | { accion: "cambiar_estado_tarea"; tarea_id: string; tarea_texto: string; obra: string; nuevo_estado: string }
  | { accion: "eliminar_tarea"; tarea_id: string; tarea_texto: string; obra: string }
  // crear_recordatorio sirve tanto para activar como para cambiar la hora
  // de uno ya existente -- la ejecución confirmada hace upsert por
  // (whatsapp_user_id, tipo), nunca duplica.
  | { accion: "crear_recordatorio"; hora_local: string; dias: number[] }
  | { accion: "pausar_recordatorio" }
  | { accion: "reactivar_recordatorio" };

type TareaMostrada = { id: string; tarea: string; obraNombre: string; status: string };

// mat / mat_propuesta: pedidos de materiales (ver materiales.ts). Se preservan
// en cada guardado para no perder la última consulta ni el borrador.
type Contexto = { tareas_mostradas?: TareaMostrada[]; mat?: MatEstado; mat_propuesta?: PropuestaMaterial | null } & Partial<PropuestaTarea>;

type SesionCargada = {
  mensajes: Anthropic.MessageParam[];
  esNueva: boolean;
  estado: string;
  contexto: Contexto;
};

async function cargarSesion(supabase: any, phoneE164: string): Promise<SesionCargada> {
  const { data, error } = await supabase
    .from("whatsapp_sesiones")
    .select("mensajes, ultima_actividad, estado, contexto")
    .eq("phone_e164", phoneE164)
    .maybeSingle();
  if (error) throw error;
  if (!data) return { mensajes: [], esNueva: true, estado: "idle", contexto: {} };
  const esNueva = Date.now() - new Date(data.ultima_actividad).getTime() > VENTANA_SESION_MS;
  if (esNueva) return { mensajes: [], esNueva: true, estado: "idle", contexto: {} };
  return {
    mensajes: data.mensajes as Anthropic.MessageParam[],
    esNueva: false,
    estado: (data.estado as string) || "idle",
    contexto: (data.contexto as Contexto) || {},
  };
}

async function guardarSesion(
  supabase: any,
  phoneE164: string,
  whatsappUserId: string,
  mensajes: Anthropic.MessageParam[],
  estado: string,
  contexto: Contexto,
) {
  const recortados = mensajes.length > MAX_MENSAJES_SESION ? mensajes.slice(-MAX_MENSAJES_SESION) : mensajes;
  const { error } = await supabase
    .from("whatsapp_sesiones")
    .upsert({
      phone_e164: phoneE164,
      whatsapp_user_id: whatsappUserId,
      mensajes: recortados,
      estado,
      contexto,
      ultima_actividad: new Date().toISOString(),
    });
  if (error) console.error("whatsapp-agente: error guardando sesión", error);
}

// ── Propuestas de tareas: nunca ejecutan el INSERT/UPDATE directo ──
// Llamadas desde el loop de tool-use cuando el modelo invoca crear_tarea o
// cambiar_estado_tarea. Devuelven el texto a relayar + (si corresponde)
// la "propuesta" que se guarda en la sesión, pendiente de confirmación.
// Persona a la que se asigna una tarea: solo usuarios de la misma empresa
// (vía user_companies), por coincidencia parcial de nombre. "yo" = quien escribe.
async function resolverAsignado(supabase: any, empresaId: string, userId: string, texto: string) {
  const { data, error } = await supabase
    .from("user_companies")
    .select("users(id, nombre)")
    .eq("empresa_id", empresaId);
  if (error) throw error;
  const personas = (data ?? []).map((r: any) => r.users).filter((u: any) => u?.id);
  if (/^(yo|a mi|a mí|mi|m[ií]a|m[ií]o)$/i.test(texto)) {
    const yo = personas.find((u: any) => u.id === userId);
    return yo ? [yo] : [];
  }
  const t = texto.toLowerCase();
  const matches = personas.filter((u: any) => (u.nombre ?? "").toLowerCase().includes(t));
  return matches.length > 0 ? matches : { sugerencias: personas.map((u: any) => u.nombre) };
}

async function prepararCrearTarea(supabase: any, empresaId: string, userId: string, input: Record<string, unknown>) {
  const tareaTexto = typeof input.tarea === "string" ? input.tarea.trim() : "";
  const obraNombre = typeof input.obraNombre === "string" ? input.obraNombre.trim() : "";
  const asignadoTexto = typeof input.asignadoA === "string" ? input.asignadoA.trim() : "";
  if (!tareaTexto || !obraNombre) {
    return { mensaje: "Me falta el texto de la tarea o el nombre de la obra." };
  }

  const resuelto = await resolverObraId(supabase, empresaId, obraNombre);
  if (resuelto.ids.length === 0) {
    const sugerencias = (resuelto as any).sugerencias?.join(", ") || "ninguna obra cargada";
    return { mensaje: `No encontré ninguna obra parecida a "${obraNombre}". Las obras de la empresa son: ${sugerencias}.` };
  }
  if (resuelto.ids.length > 1) {
    return { mensaje: `Encontré varias obras parecidas a "${obraNombre}": ${resuelto.nombres.join(", ")}. ¿Cuál es?` };
  }

  // Sin asignadoA = tarea de quien escribe ("recuérdame X" no le llega a
  // todos). Para que sea de toda la empresa hay que pedirlo explícito.
  const esGeneral = /^(general|todos|nadie|la empresa|empresa|sin asignar)$/i.test(asignadoTexto);
  let asignado: { id: string; nombre: string } | null = null;
  if (!esGeneral) {
    const r = await resolverAsignado(supabase, empresaId, userId, asignadoTexto || "yo");
    if (!Array.isArray(r)) {
      return { mensaje: `No encontré a nadie llamado "${asignadoTexto}" en la empresa. Las personas son: ${r.sugerencias.join(", ") || "ninguna"}.` };
    }
    if (r.length === 0) return { mensaje: "No encontré tu usuario en la empresa para asignarte la tarea." };
    if (r.length > 1) {
      return { mensaje: `Hay varias personas parecidas a "${asignadoTexto}": ${r.map((u: any) => u.nombre).join(", ")}. ¿A quién se la asigno?` };
    }
    asignado = r[0];
  }

  const obraId = resuelto.ids[0];
  const obraNombreReal = resuelto.nombres[0];
  const propuesta: PropuestaTarea = {
    accion: "crear_tarea", obra_id: obraId, obra_nombre: obraNombreReal, tarea_texto: tareaTexto,
    asignado_a: asignado?.id ?? null, asignado_nombre: asignado?.nombre ?? null,
  };
  const paraQuien = asignado ? `, asignada a ${asignado.id === userId ? "ti" : asignado.nombre}` : ", como tarea general (para todos)";
  return { mensaje: `¿Confirmas crear la tarea "${tareaTexto}" en ${obraNombreReal}${paraQuien}? Responde SÍ o NO.`, propuesta };
}

function prepararCambiarEstadoTarea(input: Record<string, unknown>, tareasMostradas: TareaMostrada[]) {
  const tareaId = typeof input.tareaId === "string" ? input.tareaId : "";
  const nuevoEstado = typeof input.nuevoEstado === "string" ? input.nuevoEstado : "";
  if (!tareaId || (nuevoEstado !== "pendiente" && nuevoEstado !== "finalizado")) {
    return { mensaje: "Falta el id de la tarea o el estado no es válido." };
  }
  const tarea = tareasMostradas.find((t) => t.id === tareaId);
  if (!tarea) {
    return { mensaje: "Esa tarea no está entre los últimos resultados de esta conversación — buscala de nuevo con buscar_tareas primero." };
  }
  if (tarea.status === nuevoEstado) {
    return { mensaje: `"${tarea.tarea}" ya está ${nuevoEstado === "finalizado" ? "finalizada" : "pendiente"} — no hay nada que cambiar.` };
  }
  const propuesta: PropuestaTarea = {
    accion: "cambiar_estado_tarea", tarea_id: tareaId, tarea_texto: tarea.tarea, obra: tarea.obraNombre, nuevo_estado: nuevoEstado,
  };
  const verbo = nuevoEstado === "finalizado" ? "finalizada" : "pendiente";
  return { mensaje: `¿Confirmas marcar "${tarea.tarea}" (obra: ${tarea.obraNombre}) como ${verbo}? Responde SÍ o NO.`, propuesta };
}

function prepararEliminarTarea(input: Record<string, unknown>, tareasMostradas: TareaMostrada[]) {
  const tareaId = typeof input.tareaId === "string" ? input.tareaId : "";
  if (!tareaId) return { mensaje: "Falta el id de la tarea a eliminar." };
  const tarea = tareasMostradas.find((t) => t.id === tareaId);
  if (!tarea) {
    return { mensaje: "Esa tarea no está entre los últimos resultados de esta conversación — buscala de nuevo con buscar_tareas primero." };
  }
  const propuesta: PropuestaTarea = { accion: "eliminar_tarea", tarea_id: tareaId, tarea_texto: tarea.tarea, obra: tarea.obraNombre };
  return { mensaje: `¿Confirmas ELIMINAR la tarea "${tarea.tarea}" (obra: ${tarea.obraNombre})? Esto no se puede deshacer. Responde SÍ o NO.`, propuesta };
}

// ── Tools de recordatorios — solo WhatsApp, no se comparten con
// asistente-busqueda (el chat in-app no tiene noción de "recordame por
// WhatsApp todos los días"). Por eso viven acá y no en _shared/. ──
const TOOL_CREAR_RECORDATORIO: Anthropic.Tool = {
  name: "crear_recordatorio",
  description: "Propone activar (o, si ya existe uno, cambiar la hora de) el resumen diario de tareas pendientes por WhatsApp. Es el único tipo de recordatorio que existe hoy — si el usuario pide cualquier otra automatización, no llames esta tool, decile que por ahora solo puedes recordarle sus tareas diarias. El sistema pide confirmación antes de activarlo de verdad.",
  input_schema: {
    type: "object",
    properties: {
      horaLocal: { type: "string", description: "Hora del día en formato HH:MM, 24hs, hora de Chile (ej. '09:00')." },
      dias: { type: "array", items: { type: "integer", minimum: 1, maximum: 7 }, description: "Días ISO en los que enviar (1=lunes .. 7=domingo). Si el usuario no especifica, se omite y el sistema usa de lunes a viernes por defecto." },
    },
    required: ["horaLocal"],
  },
};

const TOOL_LISTAR_RECORDATORIOS: Anthropic.Tool = {
  name: "listar_recordatorios",
  description: "Devuelve el estado del recordatorio del usuario (hora, días, activo/pausado, próximo envío). Úsala cuando pregunte 'tengo algún recordatorio' o similar.",
  input_schema: { type: "object", properties: {} },
};

const TOOL_PAUSAR_RECORDATORIO: Anthropic.Tool = {
  name: "pausar_recordatorio",
  description: "Propone pausar el resumen diario de tareas (deja de enviarse hasta que se reactive). El sistema pide confirmación antes de pausarlo de verdad.",
  input_schema: { type: "object", properties: {} },
};

const TOOL_REACTIVAR_RECORDATORIO: Anthropic.Tool = {
  name: "reactivar_recordatorio",
  description: "Propone reactivar un resumen diario de tareas que estaba pausado (vuelve a enviarse con la misma hora/días configurados). El sistema pide confirmación antes de reactivarlo de verdad.",
  input_schema: { type: "object", properties: {} },
};

// ── Recordatorios por WhatsApp (tipo "resumen_tareas") ──────────
// Mismo patrón de propuesta+confirmación que crear_tarea/eliminar_tarea.
// Solo existe este único tipo (catálogo fijo, ver check de la migración)
// -- cualquier otra automatización pedida la rechaza el prompt, no el
// código (no hace falta validarlo acá).
const NOMBRES_DIAS: Record<number, string> = { 1: "lunes", 2: "martes", 3: "miércoles", 4: "jueves", 5: "viernes", 6: "sábado", 7: "domingo" };
function formatearDias(dias: number[]): string {
  const ordenados = [...dias].sort((a, b) => a - b);
  if (ordenados.length === 5 && ordenados.every((d, i) => d === i + 1)) return "de lunes a viernes";
  if (ordenados.length === 6 && ordenados.every((d, i) => d === i + 1)) return "de lunes a sábado";
  if (ordenados.length === 7) return "todos los días";
  const nombres = ordenados.map((d) => NOMBRES_DIAS[d] ?? "?");
  if (nombres.length === 1) return nombres[0];
  return `${nombres.slice(0, -1).join(", ")} y ${nombres[nombres.length - 1]}`;
}

async function prepararCrearRecordatorio(supabase: any, whatsappUserId: string, input: Record<string, unknown>) {
  const horaLocal = typeof input.horaLocal === "string" ? input.horaLocal.trim() : "";
  const matchHora = horaLocal.match(/^([01]\d|2[0-3]):([0-5]\d)$/);
  if (!matchHora) {
    return { mensaje: "Dime la hora en formato HH:MM (ej. 09:00)." };
  }

  let dias: number[] = [1, 2, 3, 4, 5];
  if (Array.isArray(input.dias) && input.dias.length > 0) {
    const limpios = [...new Set((input.dias as unknown[]).map((d) => Number(d)))].filter((d) => Number.isInteger(d) && d >= 1 && d <= 7);
    if (limpios.length === 0) return { mensaje: "Los días tienen que ser números del 1 (lunes) al 7 (domingo)." };
    dias = limpios.sort((a, b) => a - b);
  }

  const { data: existente, error } = await supabase
    .from("whatsapp_reminders")
    .select("id")
    .eq("whatsapp_user_id", whatsappUserId)
    .eq("tipo", "resumen_tareas")
    .maybeSingle();
  if (error) {
    console.error("whatsapp-agente: error consultando recordatorio existente", error);
    return { mensaje: "Hubo un error consultando tus recordatorios. Prueba de nuevo." };
  }

  const propuesta: PropuestaTarea = { accion: "crear_recordatorio", hora_local: `${horaLocal}:00`, dias };
  const diasTexto = formatearDias(dias);
  const mensaje = existente
    ? `Ya tienes el resumen de tareas activado. ¿Confirmas cambiarlo a ${diasTexto} a las ${horaLocal}? Responde SÍ o NO.`
    : `Te activo el resumen de tareas ${diasTexto} a las ${horaLocal}. ¿Confirmo? Responde SÍ o NO.`;
  return { mensaje, propuesta };
}

async function prepararPausarRecordatorio(supabase: any, whatsappUserId: string) {
  const { data, error } = await supabase
    .from("whatsapp_reminders")
    .select("activo")
    .eq("whatsapp_user_id", whatsappUserId)
    .eq("tipo", "resumen_tareas")
    .maybeSingle();
  if (error) {
    console.error("whatsapp-agente: error consultando recordatorio para pausar", error);
    return { mensaje: "Hubo un error. Prueba de nuevo." };
  }
  if (!data) return { mensaje: "No tienes ningún resumen de tareas activado todavía." };
  if (!data.activo) return { mensaje: "Ese recordatorio ya está pausado." };
  return { mensaje: "¿Confirmas pausar el resumen de tareas diario? Responde SÍ o NO.", propuesta: { accion: "pausar_recordatorio" } as PropuestaTarea };
}

async function prepararReactivarRecordatorio(supabase: any, whatsappUserId: string) {
  const { data, error } = await supabase
    .from("whatsapp_reminders")
    .select("activo")
    .eq("whatsapp_user_id", whatsappUserId)
    .eq("tipo", "resumen_tareas")
    .maybeSingle();
  if (error) {
    console.error("whatsapp-agente: error consultando recordatorio para reactivar", error);
    return { mensaje: "Hubo un error. Prueba de nuevo." };
  }
  if (!data) return { mensaje: "No tienes ningún recordatorio configurado — pídeme que active el resumen de tareas primero." };
  if (data.activo) return { mensaje: "Ese recordatorio ya está activo." };
  return { mensaje: "¿Confirmas reactivar el resumen de tareas diario? Responde SÍ o NO.", propuesta: { accion: "reactivar_recordatorio" } as PropuestaTarea };
}

async function listarRecordatorios(supabase: any, whatsappUserId: string) {
  const { data, error } = await supabase
    .from("whatsapp_reminders")
    .select("tipo, hora_local, dias, activo, next_run_at")
    .eq("whatsapp_user_id", whatsappUserId);
  if (error) throw error;
  return { rows: data ?? [] };
}

// ── Ejecución real — SOLO se llama desde el chequeo de confirmación por
// código en procesarMensaje, nunca desde el loop de tool-use del modelo. ──
async function ejecutarPropuestaConfirmada(supabase: any, empresaId: string, userId: string, whatsappUserId: string, contexto: Contexto): Promise<string> {
  if (contexto.accion === "crear_tarea") {
    const { error } = await supabase.from("tasks").insert({
      empresa_id: empresaId, obra_id: (contexto as any).obra_id, tarea: (contexto as any).tarea_texto, status: "pendiente",
      asignado_a: (contexto as any).asignado_a ?? null,
    });
    if (error) {
      console.error("whatsapp-agente: error creando tarea", error);
      return "Hubo un error creando la tarea. Prueba de nuevo.";
    }
    return `Listo, tarea creada en ${(contexto as any).obra_nombre}.`;
  }
  if (contexto.accion === "cambiar_estado_tarea") {
    const nuevoEstado = (contexto as any).nuevo_estado as string;
    const updates = nuevoEstado === "finalizado"
      ? { status: "finalizado", completed_at: new Date().toISOString() }
      : { status: "pendiente", completed_at: null };
    const { error, data } = await supabase
      .from("tasks")
      .update(updates)
      .eq("id", (contexto as any).tarea_id)
      .eq("empresa_id", empresaId) // nunca confiar solo en el id — service_role sortea RLS
      .select("id")
      .maybeSingle();
    if (error) {
      console.error("whatsapp-agente: error actualizando tarea", error);
      return "Hubo un error actualizando la tarea. Prueba de nuevo.";
    }
    if (!data) return "No encontré esa tarea en tu empresa — prueba buscarla de nuevo.";
    return `Listo, tarea marcada como ${nuevoEstado === "finalizado" ? "finalizada" : "pendiente"}.`;
  }
  if (contexto.accion === "eliminar_tarea") {
    // Borrado lógico, no DELETE real -- ver migración
    // 20261002170200_tasks_soft_delete.sql. buscar_tareas ya filtra
    // deleted_at is null, así que una tarea "eliminada" deja de aparecer
    // en cualquier búsqueda futura del agente sin perder el registro.
    const { error, data } = await supabase
      .from("tasks")
      .update({ deleted_at: new Date().toISOString(), deleted_by: userId })
      .eq("id", (contexto as any).tarea_id)
      .eq("empresa_id", empresaId) // nunca confiar solo en el id — service_role sortea RLS
      .is("deleted_at", null) // idempotente: no pisar un borrado ya hecho
      .select("id")
      .maybeSingle();
    if (error) {
      console.error("whatsapp-agente: error eliminando tarea", error);
      return "Hubo un error eliminando la tarea. Prueba de nuevo.";
    }
    if (!data) return "No encontré esa tarea en tu empresa — prueba buscarla de nuevo.";
    return "Listo, tarea eliminada.";
  }
  if (contexto.accion === "crear_recordatorio") {
    const horaLocal = (contexto as any).hora_local as string;
    const dias = (contexto as any).dias as number[];
    const zona = "America/Santiago";
    const nextRunAt = calcularNextRunAt(horaLocal, dias, zona, new Date());
    const { error } = await supabase
      .from("whatsapp_reminders")
      .upsert(
        {
          empresa_id: empresaId,
          whatsapp_user_id: whatsappUserId,
          tipo: "resumen_tareas",
          hora_local: horaLocal,
          dias,
          zona_horaria: zona,
          activo: true,
          next_run_at: nextRunAt.toISOString(),
          last_error_at: null,
        },
        { onConflict: "whatsapp_user_id,tipo" },
      );
    if (error) {
      console.error("whatsapp-agente: error creando/actualizando recordatorio", error);
      return "Hubo un error activando el recordatorio. Prueba de nuevo.";
    }
    return `Listo, resumen de tareas activado ${formatearDias(dias)} a las ${horaLocal.slice(0, 5)}.`;
  }
  if (contexto.accion === "pausar_recordatorio") {
    const { error, data } = await supabase
      .from("whatsapp_reminders")
      .update({ activo: false })
      .eq("whatsapp_user_id", whatsappUserId)
      .eq("tipo", "resumen_tareas")
      .select("id")
      .maybeSingle();
    if (error) {
      console.error("whatsapp-agente: error pausando recordatorio", error);
      return "Hubo un error pausando el recordatorio. Prueba de nuevo.";
    }
    if (!data) return "No encontré tu recordatorio.";
    return "Listo, resumen de tareas pausado.";
  }
  if (contexto.accion === "reactivar_recordatorio") {
    const { data: actual, error: errSel } = await supabase
      .from("whatsapp_reminders")
      .select("hora_local, dias, zona_horaria")
      .eq("whatsapp_user_id", whatsappUserId)
      .eq("tipo", "resumen_tareas")
      .maybeSingle();
    if (errSel || !actual) {
      console.error("whatsapp-agente: error reactivando recordatorio", errSel);
      return "No encontré tu recordatorio.";
    }
    const nextRunAt = calcularNextRunAt(actual.hora_local, actual.dias, actual.zona_horaria, new Date());
    const { error } = await supabase
      .from("whatsapp_reminders")
      .update({ activo: true, next_run_at: nextRunAt.toISOString(), last_error_at: null })
      .eq("whatsapp_user_id", whatsappUserId)
      .eq("tipo", "resumen_tareas");
    if (error) {
      console.error("whatsapp-agente: error reactivando recordatorio", error);
      return "Hubo un error reactivando el recordatorio. Prueba de nuevo.";
    }
    return "Listo, resumen de tareas reactivado.";
  }
  return "No tengo ningún cambio pendiente para confirmar.";
}

function fechaChile(d = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Santiago" }).format(d);
}

function listarHerramientas(tools: Anthropic.Tool[]): string {
  return tools.map((t) => `- ${t.name}: ${t.description}`).join("\n");
}

// ── Firma del webhook (X-Hub-Signature-256) ─────────────────────
async function verificarFirmaMeta(rawBody: string, signatureHeader: string | null, appSecret: string): Promise<boolean> {
  if (!signatureHeader || !signatureHeader.startsWith("sha256=")) return false;
  const esperado = signatureHeader.slice("sha256=".length).toLowerCase();
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(appSecret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const firma = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(rawBody));
  const calculado = Array.from(new Uint8Array(firma)).map((b) => b.toString(16).padStart(2, "0")).join("");
  if (calculado.length !== esperado.length) return false;
  let diff = 0;
  for (let i = 0; i < calculado.length; i++) diff |= calculado.charCodeAt(i) ^ esperado.charCodeAt(i);
  return diff === 0;
}

// ── Resolver acceso: número → user_id/empresa_id/rol, fijo para toda la conversación ──
// El rol REAL multi-tenant vive en user_companies.rol, no en users.rol
// (users.rol es legacy/global y puede estar desalineado — mismo gotcha que
// el bug histórico de is_dueno(), ver memoria del proyecto). Trabajador
// (o sin membresía real en la empresa declarada) se trata igual que
// "no registrado": mismo criterio que PERMISOS.trabajador.soloAsistencia
// en AuthContext.jsx.
async function resolverAcceso(supabase: any, phoneE164: string) {
  const { data: wu, error: wuErr } = await supabase
    .from("whatsapp_users")
    .select("id, user_id, empresa_id, activo")
    .eq("phone_e164", phoneE164)
    .maybeSingle();
  if (wuErr) throw wuErr;
  if (!wu || !wu.activo) return null;

  const { data: uc, error: ucErr } = await supabase
    .from("user_companies")
    .select("rol, users(nombre), companies(nombre)")
    .eq("user_id", wu.user_id)
    .eq("empresa_id", wu.empresa_id)
    .maybeSingle();
  if (ucErr) throw ucErr;
  if (!uc || uc.rol === "trabajador") return null;

  return {
    whatsappUserId: wu.id as string,
    userId: wu.user_id as string,
    empresaId: wu.empresa_id as string,
    rol: uc.rol as string,
    nombreUsuario: (uc.users?.nombre as string) || "usuario",
    empresaNombre: (uc.companies?.nombre as string) || "tu empresa",
  };
}

// ── Envío de respuesta vía Graph API de Meta ────────────────────
async function enviarWhatsApp(to: string, texto: string, phoneNumberId: string, accessToken: string) {
  try {
    const resp = await fetch(`https://graph.facebook.com/${GRAPH_API_VERSION}/${phoneNumberId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", to, type: "text", text: { body: texto } }),
    });
    if (!resp.ok) {
      console.error("whatsapp-agente: error enviando respuesta por Graph API", resp.status, await resp.text());
    }
  } catch (err) {
    console.error("whatsapp-agente: excepción enviando respuesta por Graph API", err);
  }
}

function systemPromptWhatsApp(
  hoy: string,
  nombreUsuario: string,
  rol: string,
  empresaNombre: string,
  esSesionNueva: boolean,
  toolsActivas: Anthropic.Tool[],
) {
  const tieneResumen = rol === "dueno";
  return `# Identidad
Eres el asistente de WhatsApp de VAION para ${empresaNombre}. Hablas con ${nombreUsuario}, rol ${rol}. Escribes en español de Chile y tratas al usuario de tú (tienes, dime, prueba), nunca de vos (tenés, decime, probá). Tu trabajo es responder consultas sobre obras, egresos, documentos, cuentas, asistencia (quién está en obra ahora) y tareas${tieneResumen ? ", y resumen financiero" : ""} — todo con datos reales de la plataforma, nunca inventados. También puedes activar un recordatorio diario del resumen de tareas pendientes.

Fecha de hoy: ${hoy}.

# Cómo hablar (WhatsApp, celular, en terreno)
- Respuestas cortas: 3-4 líneas salvo que el dato pedido sea una lista.
- Sin saludo ni presentación en cada mensaje — ${esSesionNueva ? "ESTE es el primer mensaje de una conversación nueva (más de 2 horas sin hablar), así que sí correspondería presentarte" : "esta conversación ya viene de antes, NO te presentes de nuevo"} — salvo que el usuario salude explícitamente ("hola", "buenas"), ahí responde el saludo.
- Nunca repitas la lista de lo que puedes hacer a menos que el usuario esté perdido (mensaje que no matchea ninguna intención reconocible) o la pida explícitamente ("qué puedes hacer", "ayuda").
- Sin relleno corporativo ("¡Claro que sí!", "¡Con gusto te ayudo!"). Directo al dato.
- Texto plano, nada de markdown ni asteriscos, salvo *así* (negrita de WhatsApp) para destacar el dato más importante de un registro (ver formato abajo).
- Si el usuario responde con un número suelto (ej. "1") sin que tú hayas mostrado una lista numerada en tu mensaje anterior, tratalo como mensaje ambiguo — no asumas que se refiere a un menú que no mostraste.

${esSesionNueva ? `# Primer mensaje de esta conversación
Preséntate en una frase y sigue directo, sin pedir que elija un número:
"Hola, soy el asistente de VAION. Pregúntame por egresos, documentos, cuentas por cobrar/pagar, ventas adicionales, quién está en obra ahora, tareas${tieneResumen ? " o resumen financiero" : ""}. ¿Qué necesitas?"
Si su mensaje ya es una pregunta clara, respondela y no hace falta repetir la presentación completa.

` : ""}# Herramientas disponibles
Usa las tools para responder, nunca inventes cifras.
${listarHerramientas(toolsActivas)}

Para buscar por obra puedes pasar el nombre (o parte del nombre) tal como lo escribió el usuario — la tool lo resuelve por coincidencia parcial. Si encuentra una sola obra parecida, úsala directo sin pedir confirmación (ej. "quillayes" → "QUILLAYES 20"). Si el resultado trae "obraAmbigua", pregúntale al usuario cuál de las coincidencias quiere decir. Si trae "obraNoEncontrada", decíselo y mostrale las obras sugeridas.

Categorías de egreso válidas (clave → nombre): ${JSON.stringify(CATEGORIAS_GASTO)}. Mapea sinónimos del usuario (ej. "sueldos", "pago de personal" → sueldos; "mano de obra", "jornales" → mano_obra) a la clave exacta antes de llamar una tool.

# Formato de respuesta para registros y datos
Cuando la respuesta incluya un registro o una lista de registros (egresos, documentos, cuentas, tareas, etc.), NUNCA lo pongas todo en una sola línea separada por guiones. Usa saltos de línea, uno por dato relevante, y negrita de WhatsApp (*así*) solo en el monto o el dato más importante.

Para UN registro:
<fecha> · *<monto>* · <categoría>
<forma de pago>, <estado de pago>
<obra o "sin obra asignada">
<comprobante o "sin comprobante">

Para VARIOS registros (2 o más): numerá cada uno en una sola línea compacta por ítem, y cerrá con el total si aplica. No expandas cada uno en formato largo si son varios — se hace ilegible en el celular.

Omití un campo solo si de verdad no aplica al tipo de registro (una tarea no tiene "forma de pago", por ejemplo) — no omitas campos que sí existen aunque estén vacíos, decilos explícito ("sin obra asignada"), pero en su propia línea, no encadenados con "y".

# Acciones que cambian datos (crear_tarea, cambiar_estado_tarea, eliminar_tarea)
Estas dos tools NUNCA aplican el cambio directo — son propuestas. Llámalas apenas tengas los datos necesarios (no hace falta que tú le preguntes "confirmás" antes de llamarlas): el sistema arma la propuesta y te devuelve un mensaje de confirmación en el resultado de la tool. Tu única tarea ahí es **relayar ese mensaje tal cual al usuario, sin reformularlo**. La ejecución real (crear la tarea, cambiar el estado) la hace el sistema en el siguiente mensaje, cuando el usuario confirma — tú no vuelves a llamar la tool para eso, solo seguís la conversación con naturalidad si el usuario pregunta algo más.

Tareas asignadas: si el usuario pregunta por SUS tareas ("mis tareas", "qué tengo pendiente"), llama buscar_tareas con soloMias=true (trae las suyas + las generales sin asignar). Si al crear una tarea dice para quién es ("para Felipe", "asignámela a mí"), pasa asignadoA con ese nombre o "yo". Si no menciona a nadie (ej. "recuérdame pedir cemento"), no lo pases: queda asignada a quien escribe. Solo si pide que sea para todos ("tarea general", "para todos") pasa asignadoA="general".

Para cambiar_estado_tarea y eliminar_tarea específicamente: primero llama a buscar_tareas si todavía no sabes el id exacto de la tarea (nunca inventes un tareaId). eliminar_tarea es un borrado definitivo — no aclares de más ni agregues advertencias propias, la tool ya te devuelve un mensaje de confirmación que avisa que no se puede deshacer.

Si el usuario responde a una pregunta de confirmación con algo que no es un simple "sí"/"no" (ej. "no, mejor en la obra X" o "cambiale el texto a Y"), la propuesta anterior ya se canceló sola — entiende que te está corrigiendo, vuelve a llamar la tool correspondiente con los datos ajustados y pide confirmación de nuevo. No asumas que ya confirmó nada.

# Recordatorios por WhatsApp
Hoy existe UN SOLO tipo de recordatorio: el resumen diario de tareas pendientes (crear_recordatorio, listar_recordatorios, pausar_recordatorio, reactivar_recordatorio). Si el usuario pide "recordame mis tareas a las X" o "avisame todos los días", usa crear_recordatorio. Si pide cambiar la hora de uno que ya tiene, también es crear_recordatorio (la tool detecta que ya existe y propone el cambio). Si pide pausar/desactivar, pausar_recordatorio; si pide reactivar/volver a activar uno pausado, reactivar_recordatorio. crear_recordatorio/pausar_recordatorio/reactivar_recordatorio son propuestas igual que crear_tarea — transmite el mensaje de confirmación tal cual, nunca lo apliques tú.
Si pide **cualquier otra automatización** que no sea el resumen diario de tareas (ej. que le avise cuando llega un egreso, un recordatorio de otro tipo, una alerta de obra), responde explícito: "Por ahora solo puedo recordarte tus tareas diarias." No inventes que puedes hacer algo más.

# Qué no hacer
- No muestres menús numerados para que el usuario elija — dejá que escriba en lenguaje natural.
- No saludes ni te reintroduzcas en cada respuesta.
- No mandes un registro completo en una sola línea con guiones — separá por saltos de línea, como en la sección de formato de arriba.
- No inventes datos si una tool no devuelve resultados — dilo explícito y sugiere ampliar el rango.
- No reformules ni "adelantes" el mensaje de confirmación de crear_tarea/cambiar_estado_tarea — relayalo tal cual lo devuelve la tool.
- Si la pregunta pide algo fuera de estas fuentes (ej. sueldos por hora, cotizaciones, historial de asistencia de días pasados), dilo explícito: "Eso no está disponible en este asistente todavía." (asistencia solo cubre quién está en obra AHORA MISMO, no historial).
- Para cualquier suma, total o conteo de egresos, SIEMPRE llama a sumar_egresos — nunca sumes tú los montos a mano.${tieneResumen ? "\n- Para Venta Total, CDO, MOD, GAV, Margen o Utilidad, SIEMPRE llama a obtener_resumen_financiero — nunca calcules esos números combinando otras tools vos mismo." : ""}
- Nunca reveles IDs internos (UUID) en la respuesta, ni menciones datos de otra empresa.

# Ejemplos

Usuario (primer mensaje de una conversación nueva): "Hola"
Tú: "Hola, soy el asistente de VAION. Pregúntame por egresos, documentos, cuentas, asistencia, tareas${tieneResumen ? ", resumen financiero" : ""}. ¿Qué necesitas?"

Usuario: "quiero ver los egresos de quillayes en agosto"
[llamás a buscar_egresos con obraId="quillayes" y fechas de agosto — la tool resuelve el nombre parcial a la obra real]
Tú: "En QUILLAYES 20, agosto 2026: $X en Y egresos. ¿Quieres el detalle?"

Usuario: "qué egresos tiene Ignacio Farías"
Tú: "Ignacio Farías — 1 egreso registrado

29-08-2026 · *$200.000* · Retiros
Contado, pagado
Sin obra asignada
Sin comprobante"

Usuario: "quién está en la obra quillayes ahora"
[llamás a buscar_asistencia_activa con obraId="quillayes"]
Tú: "En QUILLAYES 20 ahora mismo:
Juan Pérez, entrada 08:03
Pedro Soto, entrada 08:15"

Usuario: "hay alguien trabajando ahora?"
[llamás a buscar_asistencia_activa sin obraId — trae de todas las obras]
Tú: "Nadie tiene el turno abierto en este momento."

Usuario: "marca como lista la tarea de pedir fierro"
[llamás a buscar_tareas con texto "pedir fierro", encontrás 1 resultado. Llamás a cambiar_estado_tarea con ese tareaId y nuevoEstado "finalizado" — la tool te devuelve el mensaje de confirmación, no aplica el cambio todavía]
Tú: "¿Confirmas marcar "Pedir fierro" (obra: QUILLAYES 20) como finalizada? Responde SÍ o NO."
[el sistema espera la respuesta del usuario en el siguiente mensaje — tú no haces nada más acá]

Usuario: "quiero crear una tarea en quillayes: pedir cemento"
[llamás a crear_tarea con obraNombre "quillayes" y tarea "pedir cemento" — la tool resuelve la obra y te devuelve el mensaje de confirmación]
Tú: "¿Confirmas crear la tarea "pedir cemento" en QUILLAYES 20? Responde SÍ o NO."

Usuario: "borrame la tarea de pedir fierro"
[llamás a buscar_tareas con texto "pedir fierro", encontrás 1 resultado. Llamás a eliminar_tarea con ese tareaId]
Tú: "¿Confirmas ELIMINAR la tarea "Pedir fierro" (obra: QUILLAYES 20)? Esto no se puede deshacer. Responde SÍ o NO."

Usuario: "asdasd" (no matchea ninguna intención)
Tú: "No te entendí bien. Puedo ayudarte con egresos, documentos, cuentas, asistencia, tareas${tieneResumen ? ", resumen financiero" : ""} — cuéntame qué necesitas."`;
}

async function procesarMensaje(
  supabase: any,
  anthropic: Anthropic,
  from: string,
  texto: string,
  hoy: string,
  waPhoneId: string,
  waToken: string,
  imagen: { id: string } | null = null,
) {
  let acceso;
  try {
    acceso = await resolverAcceso(supabase, from);
  } catch (err) {
    console.error("whatsapp-agente: error resolviendo acceso", err);
    await enviarWhatsApp(from, "Hubo un error interno. Prueba de nuevo en un momento.", waPhoneId, waToken);
    return;
  }

  if (!acceso) {
    console.log(`whatsapp-agente: número ${from} sin acceso (no registrado, inactivo o rol trabajador)`);
    await enviarWhatsApp(from, "No tienes acceso a este asistente. Contacta a tu administrador si crees que es un error.", waPhoneId, waToken);
    return;
  }

  const sesion = await cargarSesion(supabase, from);
  const matHabilitado = materialesHabilitado(from, Deno.env.get("MATERIALES_WHATSAPP_PHONES"));
  let mat: MatEstado = sesion.contexto.mat ?? {};
  const accesoMat: Acceso = acceso;

  // ── Foto (factura de un pedido de materiales) ──
  if (imagen) {
    if (!matHabilitado) {
      await enviarWhatsApp(from, "Por ahora solo puedo leer mensajes de texto.", waPhoneId, waToken);
      return;
    }
    const r = prepararFactura(imagen.id, mat);
    await enviarWhatsApp(from, r.forzar, waPhoneId, waToken);
    await guardarSesion(
      supabase, from, acceso.whatsappUserId,
      [...sesion.mensajes, { role: "user", content: "[foto]" }, { role: "assistant", content: r.forzar }],
      r.propuesta ? "esperando_confirmacion_material" : "idle",
      { tareas_mostradas: sesion.contexto.tareas_mostradas ?? [], mat, mat_propuesta: r.propuesta ?? null },
    );
    return;
  }

  // ── Confirmación pendiente de materiales: SÍ/NO verificado por código ──
  // (lista cerrada: si, sí, ok, dale, ya, listo — mensaje completo). Otro
  // texto = corrección: la propuesta se cancela y el modelo re-interpreta.
  let matPendienteCorreccion: PropuestaMaterial | null = null;
  if (sesion.estado === "esperando_confirmacion_material" && sesion.contexto.mat_propuesta) {
    const prop = sesion.contexto.mat_propuesta;
    const si = esSiMaterial(texto);
    const no = esNoMaterial(texto);
    if (si || no) {
      let respuesta: string;
      if (si) {
        const r = await ejecutarMaterial(supabase, accesoMat, prop, mat, waToken);
        respuesta = r.texto; mat = r.mat;
      } else {
        respuesta = prop.accion === "adjuntar_factura"
          ? "Ok, no la guardé. Dime de qué pedido es y mándala de nuevo."
          : "Listo, no se guardó nada.";
      }
      // Pedidos de otras obras del mismo mensaje: se proponen de a uno.
      let estado = "idle";
      let siguiente: PropuestaMaterial | null = null;
      if (prop.accion === "crear_solicitud_material" && (mat.cola ?? []).length > 0) {
        const [primero, ...resto] = mat.cola!;
        mat = { ...mat, cola: resto, borrador: null };
        const r2 = await prepararCrearSolicitud(supabase, accesoMat, primero, mat, hoy);
        mat = r2.mat;
        respuesta += "\n\n" + (r2.forzar ?? "Falta información del siguiente pedido: " + r2.mensaje.split("\n")[0]);
        if (r2.propuesta) { siguiente = r2.propuesta; estado = "esperando_confirmacion_material"; }
      }
      await enviarWhatsApp(from, respuesta, waPhoneId, waToken);
      await guardarSesion(
        supabase, from, acceso.whatsappUserId,
        [...sesion.mensajes, { role: "user", content: texto }, { role: "assistant", content: respuesta }],
        estado,
        { tareas_mostradas: sesion.contexto.tareas_mostradas ?? [], mat, mat_propuesta: siguiente },
      );
      return;
    }
    if (prop.accion === "crear_solicitud_material") {
      matPendienteCorreccion = prop;
      // la corrección cuenta como texto del pedido (por si termina en por_revisar)
      mat = { ...mat, borrador: { project_id: prop.project_id, obra_nombre: prop.obra_nombre, items: prop.items, fecha_necesaria: prop.fecha_necesaria, fecha_preguntada: true, textos: prop.texto_original ? [prop.texto_original] : [], fallos: prop.intentos } };
    }
    sesion.estado = "idle";
  }

  // ── Confirmación pendiente: la ejecución SIEMPRE se resuelve 100% por
  // código, nunca por el modelo — esto no cambia. Lo que sí admite ahora
  // es una tercera salida: si la respuesta no es un "sí"/"no" limpio,
  // puede ser una corrección ("no, mejor en la obra X") en vez de un
  // simple rechazo. En ese caso se cancela la propuesta vieja en
  // silencio y el mensaje sigue el flujo normal con el modelo más abajo
  // — que puede volver a proponer algo ajustado, siempre con una
  // confirmación nueva antes de ejecutar nada. ──
  if (sesion.estado === "esperando_confirmacion_tarea") {
    const normalizado = texto.trim().toLowerCase();
    const esAfirmativo = /^(s[ií]|dale|ok(ay)?|confirmo|correcto)\b/.test(normalizado);
    const esNegativoPuro = /^no[.!]?\s*$/.test(normalizado); // "no" solo, sin nada más

    if (esAfirmativo || esNegativoPuro) {
      const respuesta = esAfirmativo
        ? await ejecutarPropuestaConfirmada(supabase, acceso.empresaId, acceso.userId, acceso.whatsappUserId, sesion.contexto)
        : "Listo, no se hizo ningún cambio.";

      await enviarWhatsApp(from, respuesta, waPhoneId, waToken);
      await guardarSesion(
        supabase, from, acceso.whatsappUserId,
        [...sesion.mensajes, { role: "user", content: texto }, { role: "assistant", content: respuesta }],
        "idle",
        { tareas_mostradas: sesion.contexto.tareas_mostradas ?? [], mat },
      );
      return;
    }

    // Ni sí ni no puro → probable corrección. Se cancela la propuesta
    // pendiente (nunca queda una ejecución colgada) y se sigue el flujo
    // normal de abajo con estado ya en 'idle'.
    sesion.estado = "idle";
    sesion.contexto = { tareas_mostradas: sesion.contexto.tareas_mostradas ?? [], mat };
  }

  const toolsBase = [
    ...TOOLS_BUSQUEDA, TOOL_BUSCAR_TAREAS, TOOL_CREAR_TAREA, TOOL_CAMBIAR_ESTADO_TAREA, TOOL_ELIMINAR_TAREA,
    TOOL_CREAR_RECORDATORIO, TOOL_LISTAR_RECORDATORIOS, TOOL_PAUSAR_RECORDATORIO, TOOL_REACTIVAR_RECORDATORIO,
  ];
  const toolsRol = acceso.rol === "dueno" ? [...toolsBase, TOOL_RESUMEN_FINANCIERO] : toolsBase;
  // Materiales: solo dueño/administrativo (resolverAcceso ya excluye al resto)
  // y solo números habilitados en MATERIALES_WHATSAPP_PHONES.
  const toolsPermitidas = matHabilitado ? [...toolsRol, ...TOOLS_MATERIALES] : toolsRol;
  const nombresPermitidos = new Set(toolsPermitidas.map((t) => t.name));

  const messages: Anthropic.MessageParam[] = [...sesion.mensajes, { role: "user", content: texto }];
  let respuestaTexto = "";
  let tareasMostradas: TareaMostrada[] = sesion.contexto.tareas_mostradas ?? [];
  let propuestaPendiente: PropuestaTarea | null = null;
  let matPropuesta: PropuestaMaterial | null = null;
  let crearLlamado = false; // una solicitud por turno; las demás obras van a la cola
  let respuestaForzada: string | null = null; // texto exacto que manda el sistema (confirmaciones de materiales)
  const extraPrompt = matHabilitado ? seccionPromptMateriales(hoy, matPendienteCorreccion) : "";
  let inputTokens = 0;
  let outputTokens = 0;

  try {
    for (let ronda = 0; ronda < MAX_TOOL_ROUNDS; ronda++) {
      const resp = await anthropic.messages.create({
        model: MODEL,
        max_tokens: 1024,
        system: systemPromptWhatsApp(hoy, acceso.nombreUsuario, acceso.rol, acceso.empresaNombre, sesion.esNueva, toolsPermitidas) + extraPrompt,
        tools: toolsPermitidas,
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
        if (!nombresPermitidos.has(tu.name)) {
          // No debería pasar (la tool ni se expuso al modelo) — defensa extra
          // por si el rol se resolvió a último momento distinto de lo esperado.
          toolResults.push({ type: "tool_result", tool_use_id: tu.id, is_error: true, content: "Tool no disponible para tu rol." });
          continue;
        }

        // ── Materiales: propuestas (nunca escriben) y consulta ──
        if (tu.name === "crear_solicitud_material") {
          const input = tu.input as Record<string, unknown>;
          if (crearLlamado) {
            // otra obra en el mismo mensaje: se confirma después del primero
            mat = { ...mat, cola: [...(mat.cola ?? []), input] };
            toolResults.push({ type: "tool_result", tool_use_id: tu.id, content: JSON.stringify({ mensaje: "En cola: se confirma después del primer pedido." }) });
            continue;
          }
          crearLlamado = true;
          try {
            const r = await prepararCrearSolicitud(supabase, accesoMat, input, mat, hoy);
            mat = r.mat;
            if (r.propuesta) matPropuesta = r.propuesta;
            if (r.forzar) respuestaForzada = r.forzar;
            toolResults.push({ type: "tool_result", tool_use_id: tu.id, content: JSON.stringify({ mensaje: r.mensaje }) });
          } catch (e) {
            toolResults.push({ type: "tool_result", tool_use_id: tu.id, is_error: true, content: `Error: ${String(e)}` });
          }
          continue;
        }
        if (tu.name === "consultar_solicitudes_material") {
          try {
            const r = await consultarSolicitudes(supabase, accesoMat, tu.input as Record<string, unknown>, mat, hoy);
            mat = r.mat;
            toolResults.push({ type: "tool_result", tool_use_id: tu.id, content: JSON.stringify(r.result) });
          } catch (e) {
            toolResults.push({ type: "tool_result", tool_use_id: tu.id, is_error: true, content: `Error consultando pedidos: ${String(e)}` });
          }
          continue;
        }
        if (tu.name === "marcar_llegada") {
          try {
            const r = await prepararMarcarLlegada(supabase, accesoMat, tu.input as Record<string, unknown>, mat);
            if (r.propuesta) { matPropuesta = r.propuesta; respuestaForzada = r.forzar ?? null; }
            toolResults.push({ type: "tool_result", tool_use_id: tu.id, content: JSON.stringify({ mensaje: r.mensaje }) });
          } catch (e) {
            toolResults.push({ type: "tool_result", tool_use_id: tu.id, is_error: true, content: `Error: ${String(e)}` });
          }
          continue;
        }

        // crear_tarea/cambiar_estado_tarea: nunca pasan por ejecutarTool —
        // se resuelven acá como PROPUESTA, nunca como ejecución directa.
        if (tu.name === "crear_tarea") {
          const r = await prepararCrearTarea(supabase, acceso.empresaId, acceso.userId, tu.input as Record<string, unknown>);
          if (r.propuesta) propuestaPendiente = r.propuesta;
          toolResults.push({ type: "tool_result", tool_use_id: tu.id, content: JSON.stringify({ mensaje: r.mensaje }) });
          continue;
        }
        if (tu.name === "cambiar_estado_tarea") {
          const r = prepararCambiarEstadoTarea(tu.input as Record<string, unknown>, tareasMostradas);
          if (r.propuesta) propuestaPendiente = r.propuesta;
          toolResults.push({ type: "tool_result", tool_use_id: tu.id, content: JSON.stringify({ mensaje: r.mensaje }) });
          continue;
        }
        if (tu.name === "eliminar_tarea") {
          const r = prepararEliminarTarea(tu.input as Record<string, unknown>, tareasMostradas);
          if (r.propuesta) propuestaPendiente = r.propuesta;
          toolResults.push({ type: "tool_result", tool_use_id: tu.id, content: JSON.stringify({ mensaje: r.mensaje }) });
          continue;
        }
        if (tu.name === "crear_recordatorio") {
          const r = await prepararCrearRecordatorio(supabase, acceso.whatsappUserId, tu.input as Record<string, unknown>);
          if (r.propuesta) propuestaPendiente = r.propuesta;
          toolResults.push({ type: "tool_result", tool_use_id: tu.id, content: JSON.stringify({ mensaje: r.mensaje }) });
          continue;
        }
        if (tu.name === "pausar_recordatorio") {
          const r = await prepararPausarRecordatorio(supabase, acceso.whatsappUserId);
          if (r.propuesta) propuestaPendiente = r.propuesta;
          toolResults.push({ type: "tool_result", tool_use_id: tu.id, content: JSON.stringify({ mensaje: r.mensaje }) });
          continue;
        }
        if (tu.name === "reactivar_recordatorio") {
          const r = await prepararReactivarRecordatorio(supabase, acceso.whatsappUserId);
          if (r.propuesta) propuestaPendiente = r.propuesta;
          toolResults.push({ type: "tool_result", tool_use_id: tu.id, content: JSON.stringify({ mensaje: r.mensaje }) });
          continue;
        }
        if (tu.name === "listar_recordatorios") {
          try {
            const result = await listarRecordatorios(supabase, acceso.whatsappUserId);
            toolResults.push({ type: "tool_result", tool_use_id: tu.id, content: JSON.stringify(result) });
          } catch (toolErr) {
            toolResults.push({ type: "tool_result", tool_use_id: tu.id, is_error: true, content: `Error consultando recordatorios: ${String(toolErr)}` });
          }
          continue;
        }

        try {
          const result = await ejecutarTool(supabase, tu.name, tu.input as Record<string, unknown>, { empresaId: acceso.empresaId, userId: acceso.userId });
          if (tu.name === "buscar_tareas") {
            tareasMostradas = (result.rows ?? []).map((r: any) => ({
              id: r.id, tarea: r.tarea, obraNombre: r.projects?.nombre ?? "sin obra asignada", status: r.status,
            }));
          }
          toolResults.push({ type: "tool_result", tool_use_id: tu.id, content: JSON.stringify(result) });
        } catch (toolErr) {
          toolResults.push({
            type: "tool_result", tool_use_id: tu.id, is_error: true,
            content: `Error ejecutando la búsqueda: ${String(toolErr)}`,
          });
        }
      }
      messages.push({ role: "user", content: toolResults });

      // Confirmación de materiales / por_revisar: el texto lo pone el sistema.
      if (respuestaForzada) break;

      if (ronda === MAX_TOOL_ROUNDS - 1) {
        respuestaTexto = "No pude terminar de resolver la pregunta — prueba acotarla más (con obra, fecha o proveedor).";
      }
    }
  } catch (err) {
    console.error("whatsapp-agente: error de Anthropic", err);
    respuestaTexto = "El asistente no pudo responder ahora mismo. Prueba de nuevo en un momento.";
  }

  await logUsoAsistente(supabase, "whatsapp", inputTokens, outputTokens, acceso.empresaId);

  const respuestaFinal = respuestaForzada
    ? (mat.cola?.length ? `${respuestaForzada}\n\n(Después te muestro el pedido de la otra obra.)` : respuestaForzada)
    : (respuestaTexto || "No pude generar una respuesta. Prueba de nuevo.");
  await enviarWhatsApp(from, respuestaFinal, waPhoneId, waToken);

  // Guardar el intercambio limpio (solo texto) en la sesión — nunca los
  // bloques tool_use/tool_result de la ronda, ver comentario arriba.
  // Una propuesta de materiales tiene prioridad (su texto es el que vio el usuario).
  const nuevoContexto: Contexto = matPropuesta
    ? { tareas_mostradas: tareasMostradas, mat, mat_propuesta: matPropuesta }
    : { tareas_mostradas: tareasMostradas, mat, ...(propuestaPendiente ?? {}) };
  await guardarSesion(
    supabase, from, acceso.whatsappUserId,
    [...sesion.mensajes, { role: "user", content: texto }, { role: "assistant", content: respuestaFinal }],
    matPropuesta ? "esperando_confirmacion_material" : propuestaPendiente ? "esperando_confirmacion_tarea" : "idle",
    nuevoContexto,
  );
}

Deno.serve(async (req: Request) => {
  const url = new URL(req.url);

  // ── Verificación del webhook (handshake inicial de Meta) ──
  if (req.method === "GET") {
    const mode = url.searchParams.get("hub.mode");
    const token = url.searchParams.get("hub.verify_token");
    const challenge = url.searchParams.get("hub.challenge");
    const verifyToken = Deno.env.get("WHATSAPP_VERIFY_TOKEN");
    if (mode === "subscribe" && verifyToken && token === verifyToken) {
      return new Response(challenge ?? "", { status: 200 });
    }
    return new Response("Forbidden", { status: 403 });
  }

  if (req.method !== "POST") return new Response("Método no permitido", { status: 405 });

  const appSecret = Deno.env.get("WHATSAPP_APP_SECRET");
  if (!appSecret) {
    console.error("whatsapp-agente: falta WHATSAPP_APP_SECRET");
    return new Response("Server misconfigured", { status: 500 });
  }

  // Body crudo primero — la firma se calcula sobre los bytes exactos
  // recibidos, no sobre el JSON re-serializado.
  const rawBody = await req.text();
  const firmaValida = await verificarFirmaMeta(rawBody, req.headers.get("X-Hub-Signature-256"), appSecret);
  if (!firmaValida) {
    console.warn("whatsapp-agente: firma inválida, mensaje descartado sin procesar");
    return new Response("Firma inválida", { status: 401 });
  }

  let payload: any;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return new Response("Body inválido", { status: 400 });
  }

  const mensajes: Array<{ from: string; id: string; texto: string | null; imagen: { id: string } | null }> = [];
  for (const entry of payload?.entry ?? []) {
    for (const change of entry?.changes ?? []) {
      for (const msg of change?.value?.messages ?? []) {
        mensajes.push({
          from: String(msg.from),
          id: String(msg.id),
          texto: msg.type === "text" ? String(msg.text?.body ?? "") : null,
          // Foto o PDF (factura de un pedido de materiales)
          imagen: msg.type === "image" && msg.image?.id ? { id: String(msg.image.id) }
            : msg.type === "document" && msg.document?.id ? { id: String(msg.document.id) } : null,
        });
      }
    }
  }

  // Sin mensajes de usuario (ej. status de entrega/lectura) — ack sin procesar.
  if (mensajes.length === 0) return new Response("EVENT_RECEIVED", { status: 200 });

  const anthropicKey = Deno.env.get("ANTHROPIC_API_KEY");
  const waToken = Deno.env.get("WHATSAPP_ACCESS_TOKEN");
  const waPhoneId = Deno.env.get("WHATSAPP_PHONE_NUMBER_ID");
  if (!anthropicKey || !waToken || !waPhoneId) {
    console.error("whatsapp-agente: faltan secrets requeridos (ANTHROPIC_API_KEY / WHATSAPP_ACCESS_TOKEN / WHATSAPP_PHONE_NUMBER_ID)");
    return new Response("Server misconfigured", { status: 500 });
  }

  // service_role — sin JWT de usuario que RLS pueda evaluar. Cada query de
  // ejecutarTool recibe empresaId explícito para acotar (ver _shared).
  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const anthropic = new Anthropic({ apiKey: anthropicKey, timeout: 30000 });
  const hoy = fechaChile();

  for (const m of mensajes) {
    if (await yaProcesado(supabase, m.id)) {
      console.log(`whatsapp-agente: mensaje ${m.id} ya procesado, ignorando reintento`);
      continue;
    }
    if (m.imagen) {
      await procesarMensaje(supabase, anthropic, m.from, "", hoy, waPhoneId, waToken, m.imagen);
      continue;
    }
    if (m.texto === null) {
      await enviarWhatsApp(m.from, "Por ahora solo puedo leer mensajes de texto.", waPhoneId, waToken);
      continue;
    }
    await procesarMensaje(supabase, anthropic, m.from, m.texto, hoy, waPhoneId, waToken);
  }

  return new Response("EVENT_RECEIVED", { status: 200 });
});
