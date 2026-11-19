// Pedidos de materiales por WhatsApp (Fase B).
// Mismo principio que tareas: el modelo NUNCA escribe. Las tools arman una
// propuesta (contexto.mat_propuesta + estado 'esperando_confirmacion_material')
// y solo el código ejecuta tras un SÍ verificado (esSiMaterial). empresa_id y
// user_id vienen de resolverAcceso (teléfono → whatsapp_users), nunca del
// mensaje ni del modelo. Las solicitudes se referencian por número de la última
// consulta (contexto.mat.mostradas), nunca por un id que escriba el modelo.
// Única escritura sin SÍ: tras 3 intentos fallidos seguidos se deja el mensaje
// "por_revisar" para la Coni (lo pide la spec; lo decide el código, no el modelo).
import Anthropic from "npm:@anthropic-ai/sdk@0.68";
import {
  type ItemPedido, limpiarItems, itemsIncompletos, mensajePropuesta, itemsEnLinea, lineaItem,
  esFechaISO, emparejarFaltantes, diaSemana, sumarDias,
} from "./materiales-logica.ts";

// Configurable solo para pruebas locales (Graph simulado); en producción no se define.
const GRAPH = Deno.env.get("WHATSAPP_GRAPH_URL") || "https://graph.facebook.com/v21.0";
const MAX_FALLOS = 3;

export type Acceso = { whatsappUserId: string; userId: string; empresaId: string; rol: string; nombreUsuario: string };

type Borrador = {
  project_id: string | null;
  obra_nombre: string | null;
  items: ItemPedido[];
  fecha_necesaria: string | null;
  fecha_preguntada: boolean;
  textos: string[];
  fallos: number;
};

export type MatEstado = {
  borrador?: Borrador | null;
  cola?: Record<string, unknown>[];
  mostradas?: { n: number; id: string; obra: string }[];
  ultima?: { id: string; obra: string; project_id: string | null } | null;
};

export type PropuestaMaterial =
  | { accion: "crear_solicitud_material"; project_id: string; obra_nombre: string; items: ItemPedido[]; fecha_necesaria: string | null; texto_original: string; intentos: number }
  | { accion: "marcar_llegada"; solicitud_id: string; obra_nombre: string; project_id: string | null; recibidos: { id: string; cantidad_recibida: number }[] | null }
  | { accion: "adjuntar_factura"; media_id: string; solicitud_id: string; obra_nombre: string; project_id: string | null };

// ── Tools ─────────────────────────────────────────────────────────
export const TOOL_CREAR_SOLICITUD_MATERIAL: Anthropic.Tool = {
  name: "crear_solicitud_material",
  description: "Registra un PEDIDO DE MATERIALES para una obra (lo compra la Coni). Llamala SIEMPRE que el usuario pida materiales, aunque falten datos o no se entienda: pasá lo que tengas y el sistema te dice qué preguntar. NUNCA crea nada directo: el sistema arma la confirmación. Una llamada por obra (si el mensaje trae varias obras, una llamada por cada una).",
  input_schema: {
    type: "object",
    properties: {
      obraNombre: { type: "string", description: "Nombre de la obra tal como lo escribió el usuario (corregí faltas obvias)." },
      items: {
        type: "array",
        description: "Materiales normalizados: material con ortografía corregida (\"sement\"→\"cemento\", \"mayas\"→\"malla\", \"yezo\"→\"yeso\"), cantidad numérica, unidad (sacos, palet, m3, barras, unidades…). Si el usuario no dijo cantidad, dejala vacía: NO la inventes.",
        items: {
          type: "object",
          properties: {
            material: { type: "string" },
            cantidad: { type: "number" },
            unidad: { type: "string" },
          },
          required: ["material"],
        },
      },
      fechaNecesaria: { type: "string", description: "Fecha en que se necesita, YYYY-MM-DD, resuelta con la fecha de hoy en Chile (\"pa mañana\", \"pal lunes\", \"el viernes\"). Omitir si no la dijo." },
      textoOriginal: { type: "string", description: "El mensaje del usuario tal cual, sin corregir." },
      noEntendi: { type: "boolean", description: "true si no podés interpretar qué materiales o qué obra pide (ej. \"lo mismo de la otra vez\"). No adivines." },
    },
    required: ["textoOriginal"],
  },
};

export const TOOL_CONSULTAR_SOLICITUDES_MATERIAL: Anthropic.Tool = {
  name: "consultar_solicitudes_material",
  description: "Consulta el estado de los pedidos de materiales (solo lectura): por comprar, en camino (comprado), recibido. Devuelve hasta 10, más recientes primero, numerados. Usala para \"¿se compró lo de X?\", \"¿qué pedidos hay?\", y SIEMPRE antes de marcar_llegada para saber el número del pedido.",
  input_schema: {
    type: "object",
    properties: {
      obraNombre: { type: "string", description: "Nombre (o parte) de la obra. Omitir para todas." },
      estado: { type: "string", enum: ["por_comprar", "en_camino", "recibido", "todos"], description: "Filtro opcional. Por defecto todos los no cancelados." },
    },
  },
};

export const TOOL_MARCAR_LLEGADA: Anthropic.Tool = {
  name: "marcar_llegada",
  description: "Propone marcar que llegó un pedido de materiales. Requiere el número del pedido tal como salió en la última consulta_solicitudes_material de esta conversación (si no lo tenés, consultá primero). NUNCA aplica el cambio directo: el sistema pide confirmación.",
  input_schema: {
    type: "object",
    properties: {
      numero: { type: "integer", description: "Número del pedido en la última consulta mostrada." },
      completo: { type: "boolean", description: "true si llegó todo; false si faltó algo." },
      faltantes: {
        type: "array",
        description: "Solo si completo=false: lo que NO llegó (material y cantidad que faltó).",
        items: { type: "object", properties: { material: { type: "string" }, cantidad: { type: "number" } }, required: ["material", "cantidad"] },
      },
    },
    required: ["numero", "completo"],
  },
};

export const TOOLS_MATERIALES = [TOOL_CREAR_SOLICITUD_MATERIAL, TOOL_CONSULTAR_SOLICITUDES_MATERIAL, TOOL_MARCAR_LLEGADA];

// ── Obras activas ──────────────────────────────────────────────────
async function obrasActivas(supabase: any, empresaId: string): Promise<{ id: string; nombre: string }[]> {
  const { data, error } = await supabase.from("projects").select("id, nombre, estado")
    .eq("empresa_id", empresaId).order("nombre");
  if (error) throw error;
  return (data ?? []).filter((p: any) => !["cotizada", "finalizada"].includes(p.estado ?? ""));
}

function normalizar(s: string) {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
}

async function resolverObraActiva(supabase: any, empresaId: string, texto: string) {
  const activas = await obrasActivas(supabase, empresaId);
  const t = normalizar(texto);
  const matches = t ? activas.filter((o) => normalizar(o.nombre).includes(t)) : [];
  return { matches, activas };
}

function listaNumerada(obras: { nombre: string }[]) {
  return obras.map((o, i) => `${i + 1}. ${o.nombre}`).join("\n");
}

function fechaCorta(ts: string) {
  const iso = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Santiago" }).format(new Date(ts));
  const [, m, d] = iso.split("-").map(Number);
  const meses = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
  return `${diaSemana(iso).slice(0, 3)} ${d} ${meses[m - 1]}`;
}

// ── crear_solicitud_material → propuesta ──────────────────────────
export type ResultadoCrear = {
  mensaje: string;              // para el modelo (tool_result)
  forzar?: string;              // si viene, es la respuesta EXACTA al usuario
  propuesta?: PropuestaMaterial;
  mat: MatEstado;
};

export async function prepararCrearSolicitud(
  supabase: any, acceso: Acceso, input: Record<string, unknown>, mat: MatEstado, hoy: string,
): Promise<ResultadoCrear> {
  const b: Borrador = mat.borrador ?? { project_id: null, obra_nombre: null, items: [], fecha_necesaria: null, fecha_preguntada: false, textos: [], fallos: 0 };
  const texto = typeof input.textoOriginal === "string" ? input.textoOriginal.trim() : "";
  const textos = texto && !b.textos.includes(texto) ? [...b.textos, texto] : b.textos;
  const itemsNuevos = limpiarItems(input.items);
  const items = itemsNuevos.length ? itemsNuevos : b.items;
  const fecha = esFechaISO(input.fechaNecesaria) && (input.fechaNecesaria as string) >= hoy ? (input.fechaNecesaria as string) : b.fecha_necesaria;

  let projectId = b.project_id, obraNombre = b.obra_nombre;
  let problemaObra = "";
  const obraTexto = typeof input.obraNombre === "string" ? input.obraNombre.trim() : "";
  if (obraTexto) {
    const { matches, activas } = await resolverObraActiva(supabase, acceso.empresaId, obraTexto);
    if (matches.length === 1) { projectId = matches[0].id; obraNombre = matches[0].nombre; }
    else {
      projectId = null; obraNombre = null;
      const lista = matches.length > 1 ? matches : activas;
      problemaObra = matches.length > 1
        ? `Hay varias obras parecidas a "${obraTexto}". Mostrale esta lista numerada y pedile que elija:\n${listaNumerada(lista)}`
        : `No hay una obra activa parecida a "${obraTexto}". Mostrale las obras activas numeradas y pedile que elija:\n${listaNumerada(lista)}`;
    }
  } else if (!projectId) {
    const activas = await obrasActivas(supabase, acceso.empresaId);
    problemaObra = `Falta la obra. Mostrale las obras activas numeradas y pedile que elija:\n${listaNumerada(activas)}`;
  }

  const sinCantidad = itemsIncompletos(items);
  const faltan: string[] = [];
  if (problemaObra) faltan.push(problemaObra);
  if (items.length === 0) faltan.push("Falta qué materiales necesita.");
  else if (sinCantidad.length) faltan.push(`Falta la cantidad de: ${sinCantidad.join(", ")}.`);

  const borrador: Borrador = { project_id: projectId, obra_nombre: obraNombre, items, fecha_necesaria: fecha, fecha_preguntada: b.fecha_preguntada, textos, fallos: b.fallos };

  if (input.noEntendi === true || faltan.length) {
    borrador.fallos = b.fallos + 1;
    if (borrador.fallos >= MAX_FALLOS) {
      // No inventar: se le deja el mensaje a la Coni para que lo revise.
      const { error } = await supabase.rpc("wa_crear_solicitud_material", {
        p_empresa_id: acceso.empresaId, p_user_id: acceso.userId, p_project_id: projectId,
        p_items: [], p_fecha_necesaria: null, p_texto_original: textos.join("\n") || texto, p_por_revisar: true,
      });
      if (error) {
        console.error("whatsapp-agente: error creando por_revisar", error);
        return { mensaje: "error", forzar: "No logré entenderlo y tampoco pude dejárselo a la Coni. Escríbele directo, por favor.", mat: { ...mat, borrador: null } };
      }
      return { mensaje: "por_revisar", forzar: "No logré entenderlo. Se lo dejé a la Coni con tu mensaje para que lo revise.", mat: { ...mat, borrador: null } };
    }
    const instr = input.noEntendi === true && !faltan.length
      ? "No se entendió el pedido. Pedile que diga qué materiales, cuánto y para qué obra. No adivines ni propongas materiales."
      : `Preguntale SOLO esto, en un mensaje corto:\n${faltan.join("\n")}`;
    return { mensaje: instr, mat: { ...mat, borrador } };
  }

  if (!fecha && !b.fecha_preguntada) {
    borrador.fecha_preguntada = true;
    return { mensaje: "Pedido completo salvo la fecha. Preguntale una sola vez para cuándo lo necesita (ej. hoy, mañana, el lunes). Si responde sin fecha o no sabe, volvé a llamar crear_solicitud_material sin fechaNecesaria.", mat: { ...mat, borrador } };
  }

  // Pedidos abiertos de esa obra en los últimos 7 días.
  const desde = new Date(Date.now() - 7 * 86400000).toISOString();
  const { data: abiertas } = await supabase.from("solicitudes_material")
    .select("created_at, items:solicitud_material_items(material, cantidad, unidad)")
    .eq("empresa_id", acceso.empresaId).eq("project_id", projectId)
    .in("estado", ["solicitado", "comprado", "recibido_parcial"]).gte("created_at", desde)
    .order("created_at", { ascending: false }).limit(3);

  const propuesta: PropuestaMaterial = {
    accion: "crear_solicitud_material", project_id: projectId!, obra_nombre: obraNombre!, items,
    fecha_necesaria: fecha, texto_original: textos.join("\n"), intentos: b.fallos,
  };
  const forzar = mensajePropuesta({
    obraNombre: obraNombre!, items, fechaNecesaria: fecha, hoy,
    abiertas: (abiertas ?? []).map((a: any) => ({ fecha: fechaCorta(a.created_at), items: itemsEnLinea(a.items ?? []) })),
  });
  return { mensaje: "Propuesta armada; el sistema le muestra la confirmación al usuario. No agregues nada.", forzar, propuesta, mat: { ...mat, borrador: null } };
}

// ── consultar_solicitudes_material ────────────────────────────────
const ETIQUETA: Record<string, string> = {
  por_revisar: "por revisar (la Coni lo completa)", solicitado: "por comprar", comprado: "comprado, en camino",
  recibido_parcial: "llegó incompleto", recibido: "recibido",
};

export async function consultarSolicitudes(supabase: any, acceso: Acceso, input: Record<string, unknown>, mat: MatEstado, hoy: string) {
  let q = supabase.from("solicitudes_material")
    .select("id, estado, project_id, created_at, fecha_necesaria, comprado_at, fecha_estimada_llegada, recibido_at, texto_original, obra:projects(nombre), proveedor:providers(nombre), items:solicitud_material_items(material, cantidad, unidad, cantidad_recibida)")
    .eq("empresa_id", acceso.empresaId).neq("estado", "cancelado")
    .order("created_at", { ascending: false }).limit(10);
  const estado = input.estado as string | undefined;
  if (estado === "por_comprar") q = q.in("estado", ["por_revisar", "solicitado", "recibido_parcial"]);
  else if (estado === "en_camino") q = q.eq("estado", "comprado");
  else if (estado === "recibido") q = q.eq("estado", "recibido");
  const obraTexto = typeof input.obraNombre === "string" ? input.obraNombre.trim() : "";
  if (obraTexto) {
    const { matches, activas } = await resolverObraActiva(supabase, acceso.empresaId, obraTexto);
    if (matches.length === 0) {
      // también obras no activas (pedidos viejos)
      const { data: todas } = await supabase.from("projects").select("id, nombre").eq("empresa_id", acceso.empresaId);
      const t = normalizar(obraTexto);
      const m2 = (todas ?? []).filter((o: any) => normalizar(o.nombre).includes(t));
      if (m2.length === 0) return { result: { obraNoEncontrada: obraTexto, obrasActivas: activas.map((o) => o.nombre) }, mat };
      q = q.in("project_id", m2.map((o: any) => o.id));
    } else q = q.in("project_id", matches.map((o) => o.id));
  }
  const { data, error } = await q;
  if (error) throw error;
  const rows = (data ?? []).map((s: any, i: number) => ({
    numero: i + 1,
    obra: s.obra?.nombre ?? "sin obra (por revisar)",
    estado: ETIQUETA[s.estado] ?? s.estado,
    llego: s.estado === "comprado" && s.fecha_estimada_llegada && s.fecha_estimada_llegada < hoy ? "¿llegó? (ya pasó la fecha estimada)" : undefined,
    items: s.estado === "por_revisar" ? `mensaje: "${s.texto_original ?? ""}"` : itemsEnLinea(s.items ?? []),
    falta: s.estado === "recibido_parcial"
      ? itemsEnLinea((s.items ?? []).map((it: any) => ({ ...it, cantidad: Number(it.cantidad) - Number(it.cantidad_recibida) })).filter((it: any) => it.cantidad > 0))
      : undefined,
    pedido: fechaCorta(s.created_at),
    paraCuando: s.fecha_necesaria ?? undefined,
    proveedor: s.proveedor?.nombre ?? undefined,
    comprado: s.comprado_at ? fechaCorta(s.comprado_at) : undefined,
    llegadaEstimada: s.fecha_estimada_llegada ?? undefined,
    recibido: s.recibido_at ? fechaCorta(s.recibido_at) : undefined,
  }));
  const mostradas = (data ?? []).map((s: any, i: number) => ({ n: i + 1, id: s.id, obra: s.obra?.nombre ?? "sin obra" }));
  const ultima = (data ?? []).length === 1
    ? { id: data[0].id, obra: data[0].obra?.nombre ?? "sin obra", project_id: data[0].project_id }
    : mat.ultima ?? null;
  return { result: { rows, total: rows.length }, mat: { ...mat, mostradas, ultima } };
}

// ── marcar_llegada → propuesta ────────────────────────────────────
export async function prepararMarcarLlegada(supabase: any, acceso: Acceso, input: Record<string, unknown>, mat: MatEstado) {
  const n = Number(input.numero);
  const ref = (mat.mostradas ?? []).find((m) => m.n === n);
  if (!ref) return { mensaje: "Ese número no corresponde a un pedido mostrado en esta conversación. Consultá los pedidos de nuevo (consultar_solicitudes_material) y usá el número que salga." };

  const { data: s, error } = await supabase.from("solicitudes_material")
    .select("id, estado, project_id, obra:projects(nombre), items:solicitud_material_items(id, material, cantidad, unidad, cantidad_recibida)")
    .eq("id", ref.id).eq("empresa_id", acceso.empresaId).maybeSingle();
  if (error) throw error;
  if (!s) return { mensaje: "No encontré ese pedido en tu empresa. Consultá de nuevo." };
  if (!["solicitado", "comprado", "recibido_parcial"].includes(s.estado)) {
    return { mensaje: `Ese pedido está ${ETIQUETA[s.estado] ?? s.estado}; no se puede marcar llegada.` };
  }
  const obra = s.obra?.nombre ?? ref.obra;
  const items = (s.items ?? []) as { id: string; material: string; cantidad: number; unidad: string | null; cantidad_recibida: number }[];

  if (input.completo === true) {
    const propuesta: PropuestaMaterial = { accion: "marcar_llegada", solicitud_id: s.id, obra_nombre: obra, project_id: s.project_id, recibidos: null };
    const forzar = [`¿Confirmas que llegó todo el pedido de *${obra}*?`, ...items.map((i) => `• ${lineaItem(i)}`), "Responde SÍ o NO."].join("\n");
    return { mensaje: "Propuesta armada; el sistema muestra la confirmación.", forzar, propuesta };
  }
  const faltantes = Array.isArray(input.faltantes)
    ? (input.faltantes as any[]).map((f) => ({ material: String(f?.material ?? ""), cantidad: Number(f?.cantidad) }))
    : [];
  if (faltantes.length === 0) return { mensaje: "Preguntale qué faltó y cuánto." };
  const { recibidos, noEncontrados } = emparejarFaltantes(items, faltantes);
  if (noEncontrados.length) {
    return { mensaje: `No calzan con el pedido: ${noEncontrados.join(", ")}. El pedido trae: ${itemsEnLinea(items)}. Preguntale cuál faltó.` };
  }
  const lineasFalta = items
    .map((it) => ({ ...it, falta: Number(it.cantidad) - (recibidos.find((r) => r.id === it.id)?.cantidad_recibida ?? Number(it.cantidad)) }))
    .filter((it) => it.falta > 0)
    .map((it) => `• ${lineaItem({ material: it.material, cantidad: it.falta, unidad: it.unidad })}`);
  const propuesta: PropuestaMaterial = { accion: "marcar_llegada", solicitud_id: s.id, obra_nombre: obra, project_id: s.project_id, recibidos };
  const forzar = [`Llegó el pedido de *${obra}*, pero faltó:`, ...lineasFalta, "Lo que faltó vuelve a la lista de la Coni. ¿Confirmo? Responde SÍ o NO."].join("\n");
  return { mensaje: "Propuesta armada; el sistema muestra la confirmación.", forzar, propuesta };
}

// ── Foto: ¿es la factura de...? ───────────────────────────────────
export function prepararFactura(mediaId: string, mat: MatEstado) {
  const u = mat.ultima;
  if (!u) {
    return { forzar: "¿De qué pedido es esta foto? Pregúntame por el pedido (ej. «¿qué pedidos tiene Candelaria?») y vuelve a mandarla." };
  }
  const propuesta: PropuestaMaterial = { accion: "adjuntar_factura", media_id: mediaId, solicitud_id: u.id, obra_nombre: u.obra, project_id: u.project_id };
  return { forzar: `¿Es la factura del pedido de *${u.obra}*? Responde SÍ o NO.`, propuesta };
}

async function descargarMedia(mediaId: string, token: string): Promise<{ bytes: Uint8Array; mime: string }> {
  const meta = await fetch(`${GRAPH}/${mediaId}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!meta.ok) throw new Error(`media meta ${meta.status}`);
  const info = await meta.json();
  if (Number(info.file_size) > 15 * 1024 * 1024) throw new Error("archivo muy grande");
  const bin = await fetch(info.url, { headers: { Authorization: `Bearer ${token}` } });
  if (!bin.ok) throw new Error(`media download ${bin.status}`);
  return { bytes: new Uint8Array(await bin.arrayBuffer()), mime: String(info.mime_type || "image/jpeg") };
}

// ── Ejecución real: SOLO tras un SÍ verificado por código ─────────
export async function ejecutarMaterial(
  supabase: any, acceso: Acceso, p: PropuestaMaterial, mat: MatEstado, waToken: string,
): Promise<{ texto: string; mat: MatEstado }> {
  if (p.accion === "crear_solicitud_material") {
    const { data, error } = await supabase.rpc("wa_crear_solicitud_material", {
      p_empresa_id: acceso.empresaId, p_user_id: acceso.userId, p_project_id: p.project_id,
      p_items: p.items, p_fecha_necesaria: p.fecha_necesaria, p_texto_original: p.texto_original, p_por_revisar: false,
    });
    if (error) {
      console.error("whatsapp-agente: error creando solicitud", error);
      return { texto: "Hubo un error guardando el pedido. Prueba de nuevo.", mat };
    }
    return { texto: "Listo ✅ Quedó en la lista de la Coni.", mat: { ...mat, ultima: { id: data as string, obra: p.obra_nombre, project_id: p.project_id } } };
  }
  if (p.accion === "marcar_llegada") {
    const { data, error } = await supabase.rpc("wa_registrar_llegada_material", {
      p_empresa_id: acceso.empresaId, p_user_id: acceso.userId, p_id: p.solicitud_id, p_recibidos: p.recibidos,
    });
    if (error) {
      console.error("whatsapp-agente: error marcando llegada", error);
      return { texto: "No pude marcar la llegada (puede que ya estuviera marcada). Consulta el pedido de nuevo.", mat };
    }
    const nota = data === "recibido_parcial" ? " Lo que faltó quedó de nuevo en la lista de la Coni." : "";
    return { texto: `Listo ✅${nota} Si tienes la factura, mándame una foto y la dejo en la obra.`, mat: { ...mat, ultima: { id: p.solicitud_id, obra: p.obra_nombre, project_id: p.project_id } } };
  }
  if (p.accion === "adjuntar_factura") {
    try {
      const { data: s } = await supabase.from("solicitudes_material").select("id")
        .eq("id", p.solicitud_id).eq("empresa_id", acceso.empresaId).maybeSingle();
      if (!s) return { texto: "No encontré ese pedido en tu empresa.", mat };
      const { bytes, mime } = await descargarMedia(p.media_id, waToken);
      const ext = mime.includes("png") ? "png" : mime.includes("pdf") ? "pdf" : mime.includes("webp") ? "webp" : "jpg";
      const path = `${p.project_id ?? "sin-obra"}/${Date.now()}_factura_whatsapp.${ext}`;
      const { error: upErr } = await supabase.storage.from("documents").upload(path, bytes, { contentType: mime });
      if (upErr) throw upErr;
      // Mismo formato que la app (uploadDocumento): URL "pública" del bucket privado; se ve con URL firmada.
      const { data: { publicUrl } } = supabase.storage.from("documents").getPublicUrl(path);
      const { error } = await supabase.from("solicitud_material_adjuntos").insert({
        solicitud_id: p.solicitud_id, empresa_id: acceso.empresaId, archivo_url: publicUrl, subido_por: acceso.userId,
      });
      if (error) throw error;
      return { texto: `Listo ✅ Dejé la factura en el pedido de ${p.obra_nombre}.`, mat };
    } catch (err) {
      console.error("whatsapp-agente: error guardando factura", err);
      return { texto: "No pude guardar la foto. Mándamela de nuevo en un rato.", mat };
    }
  }
  return { texto: "No tengo ningún cambio pendiente.", mat };
}

// ── Prompt ────────────────────────────────────────────────────────
export function seccionPromptMateriales(hoy: string, pendiente: PropuestaMaterial | null): string {
  const pend = pendiente && pendiente.accion === "crear_solicitud_material"
    ? `\nPEDIDO PENDIENTE QUE EL USUARIO ESTÁ CORRIGIENDO: obra "${pendiente.obra_nombre}", ítems ${JSON.stringify(pendiente.items)}, fecha ${pendiente.fecha_necesaria ?? "sin fecha"}. Aplicá la corrección del último mensaje y volvé a llamar crear_solicitud_material con el pedido COMPLETO corregido (obra + todos los ítems + fecha).\n`
    : "";
  return `

# Pedidos de materiales (crear_solicitud_material, consultar_solicitudes_material, marcar_llegada)
Hoy es ${diaSemana(hoy)} ${hoy} (Chile). Mañana es ${sumarDias(hoy, 1)}.
- Cuando pidan materiales ("manda", "necesito", "pide", "pa la obra X…"), llamá crear_solicitud_material SIEMPRE, aunque falten datos o no se entienda: el sistema decide qué preguntar. Corregí ortografía del material y pasá la cantidad como número; NUNCA inventes cantidades, materiales ni obras.
- Si un mensaje trae pedidos para varias obras, una llamada por obra en el mismo turno.
- La confirmación del pedido la muestra el sistema: no la escribas vos ni la adelantes.
- Si el resultado de la tool te dice qué preguntar, preguntá SOLO eso, corto.
- La IA no compra, no toca montos, no registra egresos. Si preguntan por precios o facturas a pagar, eso lo ve la Coni en la app.
- "¿se compró lo de X?", "¿llegó lo de X?": consultar_solicitudes_material con la obra. Respondé en líneas: obra, estado, ítems, proveedor y fechas si hay. Si una fila trae "llego", mencioná "¿llegó?".
- "Llegó todo / llegó lo de X / faltó Y": primero consultar_solicitudes_material (si no lo hiciste en esta conversación) y luego marcar_llegada con el número del pedido. Si hay más de un pedido posible, preguntá cuál.
- Si mandan una foto, el sistema pregunta de qué pedido es; vos no hacés nada.
${pend}
Ejemplos:
Usuario: "pa candelaria 1 palet de sement, 4 mayas y 8 sacos de yezo pa mañana"
[llamás crear_solicitud_material con obraNombre "candelaria", items [{material:"cemento",cantidad:1,unidad:"palet"},{material:"malla",cantidad:4},{material:"yeso",cantidad:8,unidad:"sacos"}], fechaNecesaria ${sumarDias(hoy, 1)}, textoOriginal el mensaje tal cual — el sistema muestra la confirmación]

Usuario: "manda fierro pa quillayes"
[llamás crear_solicitud_material con obraNombre "quillayes", items [{material:"fierro"}] sin cantidad — el resultado te dice que falta la cantidad]
Vos: "¿Cuánto fierro y de qué medida?"

Usuario: "lo mismo de la otra vez"
[llamás crear_solicitud_material con noEntendi=true y textoOriginal el mensaje — no adivines qué fue "la otra vez"]
Vos: "No te entendí: ¿qué materiales, cuánto y para qué obra?"`;
}
