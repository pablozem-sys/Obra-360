// Lógica pura de pedidos de materiales por WhatsApp (sin imports: se testea
// con vitest desde el repo — ver materiales-logica.test.ts).

export type ItemPedido = { material: string; cantidad: number; unidad: string | null };

// ── Confirmación SÍ/NO verificada por código (no por el modelo) ──
// Mensaje COMPLETO, sin mayúsculas ni tildes, puntuación final tolerada.
// "si pero cambia X" NO es un sí: es una corrección.
const AFIRMATIVOS = new Set(["si", "ok", "dale", "ya", "listo"]);

export function normalizarRespuesta(texto: string): string {
  return texto
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[\s.!¡,;:👍✅🙌]+$/u, "")
    .replace(/^[\s¡]+/u, "")
    .trim();
}

export function esSiMaterial(texto: string): boolean {
  return AFIRMATIVOS.has(normalizarRespuesta(texto));
}

export function esNoMaterial(texto: string): boolean {
  return normalizarRespuesta(texto) === "no";
}

// ── Ítems ──
export function limpiarItems(raw: unknown): ItemPedido[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((i: any) => ({
      material: typeof i?.material === "string" ? i.material.trim() : "",
      cantidad: Number(String(i?.cantidad ?? "").replace(",", ".")),
      unidad: typeof i?.unidad === "string" && i.unidad.trim() ? i.unidad.trim() : null,
    }))
    .filter((i) => i.material);
}

export function itemsIncompletos(items: ItemPedido[]): string[] {
  return items.filter((i) => !(i.cantidad > 0)).map((i) => i.material);
}

function fmtCant(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100).replace(".", ",");
}

export function lineaItem(i: { material: string; cantidad: number | string; unidad?: string | null }): string {
  const c = Number(i.cantidad);
  return i.unidad ? `${fmtCant(c)} ${i.unidad} de ${i.material}` : `${fmtCant(c)} ${i.material}`;
}

export function itemsEnLinea(items: { material: string; cantidad: number | string; unidad?: string | null }[]): string {
  return items.map(lineaItem).join(", ");
}

// ── Fechas (America/Santiago) ──
const DIAS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

export function esFechaISO(s: unknown): s is string {
  return typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + "T12:00:00Z"));
}

export function diaSemana(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return DIAS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}

export function fechaLarga(iso: string, hoy?: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  const base = `${diaSemana(iso)} ${d} de ${MESES[m - 1]}`;
  if (hoy) {
    if (iso === hoy) return `hoy, ${base}`;
    if (iso === sumarDias(hoy, 1)) return `mañana, ${base}`;
  }
  return base;
}

export function sumarDias(iso: string, n: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

// ── Mensaje de confirmación del pedido (formato de la spec) ──
export function mensajePropuesta(p: {
  obraNombre: string;
  items: ItemPedido[];
  fechaNecesaria: string | null;
  hoy: string;
  abiertas?: { fecha: string; items: string }[];
}): string {
  const partes: string[] = [];
  const ab = p.abiertas ?? [];
  if (ab.length === 1) {
    partes.push(`Ya hay un pedido abierto de ${p.obraNombre} del ${ab[0].fecha}: ${ab[0].items}. ¿Es otro?`, "");
  } else if (ab.length > 1) {
    partes.push(`Ya hay ${ab.length} pedidos abiertos de ${p.obraNombre}:`);
    for (const a of ab) partes.push(`– ${a.fecha}: ${a.items}`);
    partes.push("¿Es otro?", "");
  }
  partes.push("Entendí este pedido:");
  partes.push(`*${p.obraNombre}*`);
  for (const i of p.items) partes.push(`• ${lineaItem(i)}`);
  partes.push(`Para: ${p.fechaNecesaria ? fechaLarga(p.fechaNecesaria, p.hoy) : "sin fecha"}`);
  partes.push("¿Se lo paso a la Coni? Responde SÍ o corrígeme lo que esté mal.");
  return partes.join("\n");
}

// ── "Faltó algo": faltantes por nombre → cantidad_recibida por ítem ──
function norm(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
}

export function emparejarFaltantes(
  items: { id: string; material: string; cantidad: number }[],
  faltantes: { material: string; cantidad: number }[],
): { recibidos: { id: string; cantidad_recibida: number }[]; noEncontrados: string[] } {
  const recibidos = items.map((it) => ({ id: it.id, cantidad_recibida: Number(it.cantidad) }));
  const noEncontrados: string[] = [];
  for (const f of faltantes) {
    const nf = norm(f.material);
    const idx = items.findIndex((it) => norm(it.material).includes(nf) || nf.includes(norm(it.material)));
    if (idx === -1 || !(Number(f.cantidad) > 0)) { noEncontrados.push(f.material); continue; }
    recibidos[idx].cantidad_recibida = Math.max(0, Number(items[idx].cantidad) - Number(f.cantidad));
  }
  return { recibidos, noEncontrados };
}

// Activación gradual: MATERIALES_WHATSAPP_PHONES = "56911111111,56922222222" o "*".
// Sin valor = nadie (seguro por defecto).
export function materialesHabilitado(phone: string, config: string | undefined): boolean {
  if (!config) return false;
  const lista = config.split(",").map((s) => s.trim().replace(/^\+/, "")).filter(Boolean);
  return lista.includes("*") || lista.includes(phone.replace(/^\+/, ""));
}
