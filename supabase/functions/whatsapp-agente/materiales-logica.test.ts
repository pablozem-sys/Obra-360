import { describe, it, expect } from "vitest";
import {
  esSiMaterial, esNoMaterial, limpiarItems, itemsIncompletos, mensajePropuesta,
  emparejarFaltantes, materialesHabilitado, fechaLarga, esFechaISO,
} from "./materiales-logica";

describe("SÍ / NO verificado por código", () => {
  it("acepta solo las palabras de la lista, sin mayúsculas ni tildes", () => {
    for (const t of ["si", "Sí", "SI", "sí.", "ok", "OK!", "dale", "Ya", "listo", " Listo 👍"]) expect(esSiMaterial(t)).toBe(true);
  });
  it("una corrección no es un sí", () => {
    for (const t of ["si pero son 15", "sí, las de 12 son 15", "okey cambia la fecha", "no se", "yapo cambia", "s", ""]) expect(esSiMaterial(t)).toBe(false);
  });
  it("NO solo cuando es 'no' puro", () => {
    expect(esNoMaterial("No")).toBe(true);
    expect(esNoMaterial("no.")).toBe(true);
    expect(esNoMaterial("no, las de 12 son 15")).toBe(false);
  });
});

describe("ítems", () => {
  it("limpia y detecta cantidades faltantes", () => {
    const items = limpiarItems([{ material: " cemento ", cantidad: "1", unidad: "palet" }, { material: "fierro" }, { material: "" }]);
    expect(items).toEqual([{ material: "cemento", cantidad: 1, unidad: "palet" }, { material: "fierro", cantidad: 0, unidad: null }]);
    expect(itemsIncompletos(items)).toEqual(["fierro"]);
  });
});

describe("mensaje de confirmación", () => {
  it("formato de la spec, con aviso de pedido abierto", () => {
    const m = mensajePropuesta({
      obraNombre: "CANDELARIA 12",
      items: [{ material: "cemento", cantidad: 1, unidad: "palet" }, { material: "malla acma", cantidad: 4, unidad: null }],
      fechaNecesaria: "2026-11-20", hoy: "2026-11-19",
      abiertas: [{ fecha: "lun 17 nov", items: "8 sacos de yeso" }],
    });
    expect(m).toBe([
      "Ya hay un pedido abierto de CANDELARIA 12 del lun 17 nov: 8 sacos de yeso. ¿Es otro?",
      "",
      "Entendí este pedido:",
      "*CANDELARIA 12*",
      "• 1 palet de cemento",
      "• 4 malla acma",
      "Para: mañana, viernes 20 de noviembre",
      "¿Se lo paso a la Coni? Responde SÍ o corrígeme lo que esté mal.",
    ].join("\n"));
  });
  it("sin fecha", () => {
    expect(mensajePropuesta({ obraNombre: "X", items: [{ material: "a", cantidad: 1, unidad: null }], fechaNecesaria: null, hoy: "2026-11-19" }))
      .toContain("Para: sin fecha");
  });
  it("fechas", () => {
    expect(fechaLarga("2026-11-23")).toBe("lunes 23 de noviembre");
    expect(esFechaISO("2026-11-23")).toBe(true);
    expect(esFechaISO("23-11-2026")).toBe(false);
  });
});

describe("faltantes", () => {
  const items = [
    { id: "a", material: "Malla acma", cantidad: 4 },
    { id: "b", material: "Fierro 8mm", cantidad: 20 },
  ];
  it("descuenta lo que faltó del ítem que calza", () => {
    expect(emparejarFaltantes(items, [{ material: "malla", cantidad: 3 }])).toEqual({
      recibidos: [{ id: "a", cantidad_recibida: 1 }, { id: "b", cantidad_recibida: 20 }], noEncontrados: [],
    });
  });
  it("reporta lo que no calza", () => {
    expect(emparejarFaltantes(items, [{ material: "cemento", cantidad: 1 }]).noEncontrados).toEqual(["cemento"]);
  });
});

describe("activación por número", () => {
  it("vacío = nadie, lista o *", () => {
    expect(materialesHabilitado("56935706158", undefined)).toBe(false);
    expect(materialesHabilitado("56935706158", "56935706158")).toBe(true);
    expect(materialesHabilitado("56956988034", "56935706158")).toBe(false);
    expect(materialesHabilitado("56956988034", "*")).toBe(true);
    expect(materialesHabilitado("56935706158", "+56935706158, 569")).toBe(true);
  });
});
