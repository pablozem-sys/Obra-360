import { describe, it, expect } from "vitest";
import { ejecutarTool, estadoCredito, hoyChile, resolverEmpresaUsuario, vencimientoCredito } from "./asistente-tools";

// Base simulada: como PostgREST, nunca entrega más de `tope` filas por consulta.
function baseFalsa(filas: any[], { tope = 1000, cortarEn = Infinity } = {}) {
  return {
    from: () => {
      let sel = filas, desde = 0, hasta = Infinity;
      const q: any = {
        select: () => q, order: () => q,
        eq: (c: string, v: unknown) => { sel = sel.filter((f) => f[c] === v); return q; },
        in: (c: string, v: unknown[]) => { sel = sel.filter((f) => v.includes(f[c])); return q; },
        gte: (c: string, v: any) => { sel = sel.filter((f) => f[c] >= v); return q; },
        limit: (n: number) => { hasta = n - 1; return q; },
        range: (a: number, b: number) => { desde = a; hasta = b; return q; },
        then: (ok: any) => ok({
          data: sel.slice(0, cortarEn).slice(desde, hasta + 1).slice(0, tope), error: null, count: sel.length,
        }),
      };
      return q;
    },
  };
}
const egresos = (n: number) => Array.from({ length: n }, (_, i) => ({ monto: 10, empresa_id: i % 2 ? "a" : "b", fecha: "2026-12-01" }));

describe("sumar_egresos", () => {
  it("suma todo aunque haya más de 1.000 egresos", async () => {
    expect(await ejecutarTool(baseFalsa(egresos(2133)), "sumar_egresos", {})).toEqual({ count: 2133, total: 21330 });
  });
  it("suma todo aunque el servidor entregue páginas más chicas", async () => {
    expect(await ejecutarTool(baseFalsa(egresos(1133), { tope: 300 }), "sumar_egresos", {})).toEqual({ count: 1133, total: 11330 });
  });
  it("justo 1.000 y cero egresos", async () => {
    expect(await ejecutarTool(baseFalsa(egresos(1000)), "sumar_egresos", {})).toEqual({ count: 1000, total: 10000 });
    expect(await ejecutarTool(baseFalsa([]), "sumar_egresos", {})).toEqual({ count: 0, total: 0 });
  });
  it("respeta empresa y filtros en todas las páginas", async () => {
    expect(await ejecutarTool(baseFalsa(egresos(2400)), "sumar_egresos", {}, { empresaId: "a" })).toEqual({ count: 1200, total: 12000 });
    expect(await ejecutarTool(baseFalsa(egresos(1200)), "sumar_egresos", { fechaDesde: "2026-12-02" })).toEqual({ count: 0, total: 0 });
  });
  it("si no puede leer todo, falla en vez de dar un total incompleto", async () => {
    await expect(ejecutarTool(baseFalsa(egresos(1500), { cortarEn: 1000 }), "sumar_egresos", {})).rejects.toThrow();
  });
});

it("buscar_documentos muestra 50 pero informa cuántos hay en total", async () => {
  const r: any = await ejecutarTool(baseFalsa(egresos(120)), "buscar_documentos", {});
  expect(r.rows).toHaveLength(50);
  expect(r.totalCount).toBe(120);
});

it("hoyChile usa la fecha de Chile, en verano e invierno", () => {
  expect(hoyChile(new Date("2026-12-22T02:30:00Z"))).toBe("2026-12-21"); // 23:30 (UTC-3)
  expect(hoyChile(new Date("2026-12-22T03:30:00Z"))).toBe("2026-12-22");
  expect(hoyChile(new Date("2026-07-02T03:30:00Z"))).toBe("2026-07-01"); // 23:30 (UTC-4)
});

describe("resolverEmpresaUsuario", () => {
  const db = baseFalsa([
    { user_id: "ambas", empresa_id: "a", rol: "dueno" }, { user_id: "ambas", empresa_id: "b", rol: "dueno" },
    { user_id: "una", empresa_id: "a", rol: "administrativo" }, { user_id: "obrero", empresa_id: "a", rol: "trabajador" },
  ]);
  it("usa la empresa pedida solo si el usuario pertenece a ella", async () => {
    expect(await resolverEmpresaUsuario(db, "ambas", "b")).toBe("b");
    expect(await resolverEmpresaUsuario(db, "una", "b")).toBeNull();
  });
  it("sin empresa pedida (app antigua en caché): la única que tiene, o ninguna si hay varias", async () => {
    expect(await resolverEmpresaUsuario(db, "una", null)).toBe("a");
    expect(await resolverEmpresaUsuario(db, "ambas", null)).toBeNull();
  });
  it("otros roles no tienen acceso", async () => {
    expect(await resolverEmpresaUsuario(db, "obrero", "a")).toBeNull();
  });
});

describe("cuentas por pagar = egresos a crédito", () => {
  it("vencimiento: fecha manual, o fecha + plazo en meses, o ninguno", () => {
    expect(vencimientoCredito({ fecha: "2026-11-15", plazo_credito: 2 })).toBe("2027-01-15");
    expect(vencimientoCredito({ fecha: "2026-11-15", plazo_credito: 2, fecha_vencimiento: "2026-12-01" })).toBe("2026-12-01");
    expect(vencimientoCredito({ fecha: "2026-11-15", plazo_credito: null })).toBeNull();
  });
  it("estado según el vencimiento", () => {
    const hoy = "2026-12-21";
    expect(estadoCredito("pendiente", "2026-12-20", hoy)).toBe("vencido");
    expect(estadoCredito("pendiente", hoy, hoy)).toBe("proximo");
    expect(estadoCredito("pendiente", "2026-12-28", hoy)).toBe("proximo");
    expect(estadoCredito("pendiente", "2026-12-29", hoy)).toBe("pendiente");
    expect(estadoCredito("pendiente", null, hoy)).toBe("pendiente");
    expect(estadoCredito("pagado", "2026-12-20", hoy)).toBe("pagado");
  });
  it("sin estado trae todo lo impago, con total; ignora contado y pagado", async () => {
    const c = { medio_pago: "credito", empresa_id: "a", estado: "pendiente" };
    const db = baseFalsa([
      { ...c, monto: 100, fecha_vencimiento: "2099-01-01" }, { ...c, monto: 20, fecha_vencimiento: "2020-01-01" },
      { ...c, monto: 3, fecha: "2026-01-01" }, { ...c, monto: 1000, estado: "pagado" },
      { ...c, monto: 5000, medio_pago: "contado" }, { ...c, monto: 7000, empresa_id: "b" },
    ]);
    const todo: any = await ejecutarTool(db, "buscar_cuentas_por_pagar", {}, { empresaId: "a" });
    expect([todo.totalCount, todo.totalMonto]).toEqual([3, 123]);
    expect(todo.rows[0].estado).toBe("vencido"); // ordenadas por vencimiento, sin fecha al final
    const vencidas: any = await ejecutarTool(db, "buscar_cuentas_por_pagar", { estado: "vencido" }, { empresaId: "a" });
    expect([vencidas.totalCount, vencidas.totalMonto]).toEqual([1, 20]);
  });
});
