# VAION — Cambios recientes

## Bug corregido: la Venta no cambiaba al filtrar el Dashboard por mes (2026-09-13)

Reportado: al filtrar el Dashboard por un mes específico, la Venta seguía
mostrando el total de todas las obras (no solo las de ese mes), aunque el
subtítulo ya decía "del mes" — daba una utilidad y un % de utilidad
irreales para ese mes. Corregido: cada obra ahora se cuenta en el mes en
que arrancó, y el selector de mes también muestra los meses donde se
cerró una venta aunque no haya habido otros movimientos ese mes. Probado
en staging antes de subir a producción.

## Nuevas categorías de Gastos Generales: Imposiciones, IVA, Autopistas (2026-09-13)

A pedido del cliente, se agregaron 3 categorías nuevas al selector de
"Subir Egreso" (Gastos Generales): **Imposiciones**, **IVA** y
**Autopistas**. Ya están disponibles en producción (VAION y VRION) y se
cuentan correctamente dentro del desglose de Gastos Generales (GAV) en el
Dashboard y el Estado de Resultados.

## Asistente de WhatsApp: tareas y mejoras de conversación (2026-09-10/11)

Mejoras sobre el piloto de WhatsApp del día anterior, probadas con mensajes reales:

- El bot ya no repite el saludo ni la lista de lo que puede hacer en cada
  respuesta — solo se presenta al empezar una conversación nueva (más de
  2 horas sin hablar) o si lo saludás directo.
- Buscar por obra escribiendo solo el nombre (o parte del nombre, ej.
  "quillayes") ya funciona — antes fallaba en silencio.
- Los resultados (un egreso, un documento) ahora se muestran en varias
  líneas prolijas en vez de todo junto separado por guiones.
- **Nuevo: gestión de tareas de Control y Gestión desde WhatsApp** — se
  puede preguntar qué tareas hay pendientes, crear una tarea nueva en una
  obra, y marcar una tarea como lista (o volver a pendiente). Antes de
  aplicar cualquier cambio real, el bot siempre pide confirmación
  explícita ("¿Confirmás...? Respondé SÍ o NO") — si en vez de confirmar
  se pide corregir algo (ej. "no, mejor en otra obra"), el bot entiende el
  ajuste y vuelve a proponer, sin aplicar nada hasta la confirmación final.
- Sigue siendo un piloto interno solo en staging, con acceso número por
  número.

## Piloto interno: asistente de VAION por WhatsApp (2026-09-10)

Nuevo canal para consultar la información de VAION directo desde WhatsApp,
sin entrar a la plataforma — mismo asistente que ya existe dentro de la app,
ahora también accesible por mensaje. Funciona con las mismas fuentes de
siempre (egresos, documentos, cuentas por pagar/cobrar, ventas adicionales)
y, para el dueño, también resúmenes financieros por obra o de toda la
empresa (Venta, CDO, MOD, GAV, Margen, Utilidad).

Por ahora es un **piloto interno solo en staging**, con acceso habilitado
número por número (no cualquiera puede escribirle al bot — solo usuarios
dados de alta a propósito, con el mismo control de roles que ya existe en
la plataforma: un trabajador no tiene acceso). Probado de punta a punta con
un número real.

## Bug corregido: asignar obra a un trabajador no hacía nada (2026-09-02)

Reportado por Pedro: al agregar una obra a un trabajador en Asistencia →
Trabajadores, no pasaba nada visible. La causa era un control de seguridad
interno que bloqueaba el guardado sin avisar. Corregido para nuevas
asignaciones, y además se revisaron y corrigieron las asignaciones viejas
que habían quedado invisibles por el mismo motivo — ya se ven todas
correctamente. Aplicado en VAION y VRION.

## QA general de la plataforma + corrección de monto cortado en el Dashboard mobile (2026-09-02)

Se revisó la app completa (todas las pantallas, formularios, kiosco de
trabajador y asistente de búsqueda) en el ambiente de pruebas. Se encontró
y corrigió un bug real: en el Dashboard visto desde el celular, el monto
de "Venta" se veía cortado cuando la cifra era grande (ej. mostraba
"$104.000.00" en vez de "$104.000.000") — el número no entraba en la
tarjeta. Ya está arreglado y desplegado en VAION y VRION.

## Bug corregido: el asistente de búsqueda aparecía activado (pero roto) en producción (2026-09-01)

El chat del asistente había quedado visible en `vaion.app` real sin
querer — todavía no tiene su parte de servidor instalada ahí (solo existe
en el ambiente de pruebas), así que cualquier cliente que lo abriera se
encontraba con un error. Corregido: vuelve a estar oculto en producción,
sigue disponible normalmente en el ambiente de pruebas.

## Monitoreo de errores internos (2026-09-01)

Nuevo: cuando algo falla en la app (una pantalla que no carga, un guardado
que no funciona), ahora queda registrado automáticamente — antes, si un
usuario reportaba un bug que no se podía reproducir, no había forma de
investigarlo. Solo lo ve Pedro, en una pantalla nueva `/monitoreo` (no
aparece para nadie más).

- No guarda montos, nombres de clientes, RUT ni datos sensibles — solo el
  tipo de error, en qué pantalla pasó y quién lo sufrió (sin exponer datos
  de negocio).
- No cambia nada de cómo funciona la app para los usuarios — es 100%
  invisible salvo cuando algo realmente falla.
- Probado en staging. **Todavía no está activo en producción** — decisión
  pendiente de Pedro.
- Además, un número rojo al lado de "Monitoreo" en el menú avisa cuántos
  errores nuevos hay desde la última vez que entraste a mirarlo.

## Auditoría de seguridad (2026-08-28)

Auditoría completa de RLS/Storage/RPC en VAION y VRION — ver `docs/AUDITORIA.md` para el detalle completo de los 15 hallazgos.

**Preparado, SQL de RLS aún NO aplicado a producción (Fase 1):**
- Script listo en `supabase/security_fix_2026-08-28.sql` (verificación en `supabase/verify_security_fix_2026-08-28.sql`) para: políticas de `expenses` que anulaban el control de acceso, `providers` con acceso público sin autenticación, y multi-tenancy (`is_dueno()`/`is_administrativo()` no filtran por empresa) vía nuevas funciones `tiene_acceso_empresa()`/`es_dueno_empresa()` en `expenses`, `workers`, `attendance`, `accounts_payable`, `accounts_receivable`, `additional_sales`, `worker_projects`, `documents`, `income`, `projects`, `geolocation_logs`, `clients`, `tasks`, `banos_quimicos*`, `companies`, `users`, `user_companies`.
- **Hallazgo nuevo encontrado durante la preparación:** `delete_obra`, `delete_worker` y `create_user_profile` eran RPC `SECURITY DEFINER` sin ninguna verificación interna — cualquier autenticado podía borrar cualquier obra/trabajador o crearse un perfil con rol `dueno`. El script agrega verificación de `es_dueno_empresa()`/`is_dueno()` dentro de cada función.
- El script también unifica `attendance_auth_rls` entre VAION y VRION (el fix de julio para `administrativo` solo había quedado en VRION), y revoca `EXECUTE` de las RPC legacy `verify_worker_pin`/`get_public_workers` (código muerto).
- **Estado real confirmado 2026-08-30:** al intentar correrlo en el SQL Editor del Dashboard, la verificación en VRION mostró que no se aplicó nada; el resultado en VAION nunca se confirmó. Sigue pendiente — ver `docs/DATABASE.md` sección "Estado real del esquema" para confirmación en vivo de que estos hallazgos siguen abiertos en producción, y `docs/MIGRATIONS.md` para el flujo correcto (migración versionada, no Dashboard) con el que debe aplicarse de ahora en más.
- **Código sí deployado (esto no depende del SQL):** botones "Eliminar obra" (Obras.jsx) y "Eliminar trabajador" (ControlAsistencia.jsx) ahora ocultos para `administrativo` — antes no tenían ningún control, ni en la UI ni en el servidor. Deployado en VAION y VRION.
- Decisión de negocio confirmada: el PIN de trabajadores lo sigue viendo `administrativo` dentro de su propia empresa (uso real en detección de PIN duplicado) — solo se busca cerrar la fuga entre VA/VR.

**Fase 3 — hecha (2026-08-31):**
- Kiosco de asistencia: cerrado el acceso directo de `anon` a `attendance`/`worker_projects`/`projects` — ahora todo pasa por RPC que validan una sesión de kiosco (se abre al validar el PIN, dura 14h). Sin cambios de UX, el trabajador sigue marcando entrada/salida igual que antes.
- Bucket de Storage `documents`: pasó de público a privado. Ver/descargar un documento ahora usa una URL firmada de corta duración, generada al momento del click — funciona igual para documentos nuevos y viejos, no hizo falta migrar nada.
- Aplicado y verificado en VAION, VRION y staging.

---

## Asistente de búsqueda por lenguaje natural (2026-08-31)

Nuevo chat flotante (ícono ✨, abajo a la derecha, en toda la app menos el kiosco) donde se pregunta en español y el asistente busca en Egresos, Documentos, Cuentas por Pagar, Cuentas por Cobrar y Ventas Adicionales — sin navegar filtros a mano. Útil en terreno con el celular.

- Entiende sinónimos de categoría ("sueldos", "materiales", "mano de obra", etc.).
- Si pide un total o conteo, lo calcula de verdad contra la base — nunca lo inventa.
- Si no hay resultados, lo dice explícito en vez de aproximar.
- Si pregunta algo que el buscador todavía no cubre (ej. horas trabajadas), lo aclara sin inventar una respuesta.
- Respeta los mismos permisos de siempre — nadie ve datos de la otra empresa a través del asistente.
- Probado y funcionando en staging. **Todavía no está en producción** — falta reemplazar la API key de prueba por una a nombre del cliente antes de activarlo ahí.

---

## Dashboard principal

- **Fila 1:** Venta · Egresos · Utilidad · % Utilidad (4 cards)
- **Fila 2:** Abonos · Costo Directo (CDO) · Mano de Obra (MOD) · Gastos Empresa (GAV)
- **Selector de mes** — filtra todas las métricas por período
- Se eliminaron el gráfico Flujo de Caja y Egresos por Categoría del dashboard (siguen disponibles en sus páginas propias)

---

## Detalle de cada obra

- "Total Gastos" renombrado a **"Costo Total Obra"**
- Se agregaron 2 cards nuevas: **Costo Directo** y **Mano de Obra**
- El grid pasó de 3 a 5 cards: Costo Total · CDO · MOD · Margen · % Margen

---

## Módulo Egresos

- Card principal muestra **Total Egresos** con desglose en 3 columnas: Costo Directo · Mano de Obra · Gastos Empresa (GAV)
- Sección "Total por obra" renombrada a **"Costo Total por Obra"** con subtítulo: *Costo directo de materiales + mano de obra directa (excluye GAV)*
- Cada obra muestra su total + desglose CDO y MOD por separado

---

## Estado de Resultados

- **Venta** → azul
- **CDO** → rojo
- **MOD** → naranja
- **Margen / % Margen** → verde (rojo si negativo)
- Colores aplicados en KPI cards, tabla P&L, gráfico y tabla por obra

---

## Subir Egreso (NuevoGasto) — 2026-05-28

- Medios de pago: eliminado **Cheque**, quedan solo **Al Contado** y **Crédito**
- **3 tipos de egreso** en Step 1 (antes eran 2):
  - **Costo Directo** → materiales, equipos, áridos, retiro escombros, baño químico, flete, otros
  - **Mano de Obra y Subcontratos** → mano de obra, subcontratos (requiere obra)
  - **Gasto General** → GAV sin obra asignada
- Mano de obra y subcontratos se guardan con `grupo = 'Costo Directo de la Obra'` en DB — los cálculos financieros (CDO, Margen, Utilidad) no cambian
- Estado interno cambiado de `isGAV` (boolean) a `tipoEgreso` (`'cdo'` | `'mod'` | `'gav'`)
- Cuando el medio de pago es **Crédito**, aparecen botones de plazo: **1m · 2m · 3m · 6m · 12m** — se guarda en campo `plazo_credito` que CuentasPagar ya usaba para calcular vencimientos

---

## Técnico

- PWA configurada con `skipWaiting` + `clientsClaim` — los nuevos deploys se aplican automáticamente sin necesidad de limpiar caché

## 2026-06-10 — Control y Gestión
- Nueva página `/gestion` accesible para dueno + administrativo
- Tabla de tareas con columnas: Creada / Completada / Obra / Tarea / Estado
- Orden: pendientes más viejos arriba; finalizados más recientes arriba
- Filtros: Todos / Pendiente / Finalizado con contadores
- Acciones: Finalizar / Reabrir / Eliminar (con confirmación inline)
- Modal nueva tarea: texto libre + obra opcional
- Tabla Supabase: `tasks` (id, empresa_id, tarea, obra_id, status, created_at, completed_at)
- Nuevas funciones en supabase.js: getTareas, createTarea, updateTarea, deleteTarea

---

## 2026-07-02 — Rediseño módulo Control de Asistencia

### Fórmula de costo
- Jornada completa cambia de 9h → **8h**
- `costo_total = horas >= 8 ? valor_hora : round((horas / 8) × valor_hora)`
- Tope máximo: 1 día completo aunque se trabajen más de 8h
- Filas con `horas_trabajadas < 8` se marcan en **rojo** (`var(--red-dim)`) en toda la app

### GPS opcional en kiosco trabajador (Asistencia.jsx)
- GPS ya no bloquea el registro — timeout de 5 segundos
- Si no hay ubicación disponible, registra entrada/salida igual sin coordenadas
- Eliminado mensaje de error GPS y el indicador "Ubicación GPS activa" del footer

### Tab "Quincena" → "Por Fecha" (ControlAsistencia.jsx)
- Nueva vista agrupada: **fecha → obra → trabajadores**
- Columnas: Trabajador · Entrada · Salida · Horas · Valor Día · Costo
- Selector de modo: **Por mes** (mes + año) o **Rango** (fecha desde / hasta)
- Filtro adicional por obra
- **Resumen del período** al final: tabla por trabajador con días, horas, total a pagar + total general

### Actualizaciones generales
- Card "Total días" → **"Total horas"** (muestra horas con 1 decimal)
- Columna "Días" en tabla registros → **"Horas"** (ej: `7.5h`)
- Label "Valor día ($)" en formulario nuevo trabajador
- Costo estimado en formulario manual usa nueva fórmula + alerta rojo si < 8h
- Nueva función `getAttendanceRange({ desde, hasta, projectId })` en supabase.js

---

## Asignación de obras a trabajadores (2026-07-06)

### Problema resuelto
- El dropdown de obras en ControlAsistencia → Trabajadores aparecía vacío porque el usuario admin no tenía entrada en `user_companies`, lo que bloqueaba el RLS de Supabase al leer `projects`
- **Fix de datos:** insertar al usuario admin en `user_companies` con ambos empresa_ids (VA y VR)

### Panel OBRAS en tab Trabajadores (ControlAsistencia.jsx)
- Botón **"Obras asignadas"** aparece como fila secundaria debajo de cada trabajador (antes estaba en la fila principal y quedaba cortado en pantallas pequeñas)
- Al hacer click se expande un panel que carga obras **frescas en el momento** (no depende del estado global `obrasActivas`)
- Obras ya asignadas se muestran como **chips con X** para quitar
- Obras disponibles aparecen en un **dropdown** con botón "Agregar"
- Eliminada la lógica de clave por obra (era confusa — el trabajador entra con su PIN personal, no por clave de obra)

### Aislamiento multi-empresa
- `getObrasActivas()` filtra por `empresa_id = currentEmpresaId` — cada usuario ve solo las obras de su empresa
- Andres (empresa VA) solo ve obras VA al asignar; no ve obras VR
- Aislamiento en dos capas: filtro JS + RLS de Supabase

### Kiosco trabajador (Asistencia.jsx)
- `getWorkerObras()` retorna solo las obras asignadas al trabajador vía `worker_projects`
- El trabajador ve únicamente las obras que el admin le asignó

---

## Más datos en las cards de Obras (2026-07-08)

Pedido del cliente: ver más información por obra sin entrar al detalle.

- **Venta** ahora se muestra destacada en cada card (incluye ventas adicionales, no solo el presupuesto aprobado)
- Nueva card **Saldo Pendiente** al lado de Venta (Venta − abonos recibidos), en verde si está cobrado, ámbar si falta cobrar
- Nueva fila con **Fecha Inicio**, **Fecha Término** y **N° de Días** en la obra:
  - Obras en ejecución o pausadas: días transcurridos desde el inicio (sigue contando)
  - Obras finalizadas: días totales que duró la obra (fecha término − fecha inicio, ya no cambia)
  - Obras cotizadas o sin fecha de inicio: muestra "—"
- El % Margen de cada card ahora se calcula sobre la Venta total (con adicionales), igual que en el detalle de la obra — antes solo consideraba el presupuesto aprobado

---

## Layout de Obras "a lo largo" (2026-07-08)

- Las obras ahora se muestran una fila debajo de la otra (no en grid de columnas), aprovechando todo el ancho de la pantalla
- Cada fila: nombre/cliente/dirección a la izquierda, todas las métricas (Venta, Saldo Pendiente, CDO, M.O., % Margen, Inicio, Término, N° Días) en el centro, acciones a la derecha
- En mobile se acomoda en 2 columnas de datos, sin perder información

## Trabajadores numerados (2026-07-08)

- En Control de Asistencia → pestaña Trabajadores, cada trabajador ahora tiene un número (1, 2, 3...) para poder contar la nómina de un vistazo

## Fix: subida de documentos (2026-07-08)

- **Causa raíz encontrada:** el bucket de Storage `documents` no tenía política de seguridad (RLS) que permitiera subir archivos a usuarios logueados — por eso toda subida fallaba, en cualquier obra
- Se agregó la política en Supabase (INSERT/SELECT/DELETE para usuarios autenticados)
- Además, en "Subir Egreso" y en "Venta Adicional" (dentro de una obra): si el documento no se puede adjuntar, ahora se muestra una advertencia clara — antes el egreso/venta se guardaba igual pero sin avisar que el archivo se había perdido

## Fix: documentos de Egresos y Venta Adicional no aparecían en Biblioteca (2026-07-08)

- **Causa raíz:** "Subir Egreso" y "Venta Adicional" guardaban el archivo solo en su propio registro, pero nunca lo agregaban a Biblioteca — solo el botón "Subir documento" de la card de Obras lo hacía
- Ahora los 3 lugares donde se puede subir un documento (Obras, Subir Egreso, Venta Adicional) lo dejan visible en Biblioteca
- El documento que ya habías subido hoy ("Programa POLPAICO 2026.jpg") ya aparece en Biblioteca — se corrigió a mano

## Eliminar documentos desde Biblioteca (2026-07-08)

- Cada documento en Biblioteca ahora tiene un botón de eliminar (ícono de basurero al pasar el mouse), con confirmación antes de borrar
- Borra tanto el archivo en Storage como el registro, para no dejar basura

## Nueva categoría "Retiros" en Gastos Generales (2026-07-08)

- Al subir un egreso tipo "Gasto General" (GAV), ahora se puede elegir la categoría "Retiros"

## Aviso de asistencias sin cerrar + fix de sesión (2026-07-08)

- Si un trabajador marca "Llegué" y se olvida de marcar "Me voy", antes ese registro quedaba invisible para el administrador. Ahora Control de Asistencia muestra un aviso permanente con la cantidad de registros pendientes de días anteriores, con un botón para verlos y cerrarlos a mano
- Se corrigió un bug de fondo que a veces cerraba la sesión del usuario sin motivo al recargar la página completa

## Horarios en formato 24h (2026-07-08)

- El registro manual de asistencia y la edición de hora de salida ya no usan AM/PM — ahora es formato 24 horas (ej. "17:30" en vez de "05:30 p. m.")
- Los horarios mostrados en las tablas de asistencia también se actualizaron al mismo formato

## Buscador y edición de nombre en Trabajadores (2026-07-08)

- Se agregó un buscador para encontrar trabajadores por nombre
- Ahora se puede editar el nombre de un trabajador (antes solo el Valor Día y el PIN eran editables) — el avatar con las iniciales se actualiza solo

## Alerta de PIN duplicado en Trabajadores (2026-07-09)

- Si dos trabajadores activos quedan con el mismo PIN, ahora aparece un aviso en Control de Asistencia → Trabajadores indicando cuáles son y por qué cambiarlo (riesgo de que uno marque asistencia a nombre del otro)
- Cada trabajador afectado muestra además una etiqueta "DUPLICADO" junto a su PIN
- Esto se suma a la validación que ya existía al crear o cambiar un PIN (que impide guardar uno repetido) — ahora también se detectan duplicados que ya estaban en la base de datos

## N° de Días de obra: de corridos a hábiles (2026-07-09)

- El "N° de Días" que se muestra en cada card de Obras ahora cuenta solo días hábiles (lunes a viernes) — antes contaba días corridos, incluyendo sábados y domingos
- Aplica tanto a obras en ejecución/pausadas (días transcurridos desde el inicio) como a obras finalizadas (días totales que duró la obra)

## Colores de números unificados en todos los módulos (2026-07-09)

Antes cada pantalla (Dashboard, Obras, Detalle de Obra, Estado de Resultados) coloreaba las mismas cifras de manera distinta y sin criterio común. Se definió un estándar único y se aplicó en las 4 pantallas:

- **Venta** → azul
- **Costo Directo (CDO)** → rojo
- **Mano de Obra (MOD)** → amarillo/ámbar
- **Gastos Generales (GAV)** → violeta (color nuevo)
- **Abonos / plata cobrada** → verde
- **Egresos totales y Costo Total Obra** (sumas que mezclan CDO+MOD+GAV) → rojo fijo
- **Margen / Utilidad / % Margen / % Utilidad** → semáforo: verde si ≥20%, ámbar si está entre 0-20%, rojo si es negativo (mismo corte en las 4 pantallas — antes Dashboard usaba 15% y el resto 20%; Estado de Resultados no tenía ámbar, solo verde/rojo)
- De paso se corrigieron 3 colores que estaban hardcodeados en vez de usar el sistema de diseño (afectaba modo claro/oscuro): el azul y el naranja de Estado de Resultados, y el naranja de "Próximo a vencer" en Cuentas por Pagar

## Fix: no se podían cargar gastos a una obra recién creada (2026-07-09)

**Causa raíz:** toda obra nueva se creaba con estado "Cotizada" por defecto, y la pantalla de "Subir Egreso" excluye a propósito las obras en ese estado (para no cargar gastos reales a una obra que todavía es solo una cotización sin confirmar). Como nunca se cambiaba el estado al crearla, la obra nueva quedaba invisible en el selector de "Subir Egreso".
**Fix:** el estado inicial de una obra nueva ahora es "En ejecución" por defecto — se puede cargar gastos apenas se crea. Si de verdad es solo una cotización sin trabajo real todavía, se puede elegir "Cotizada" manualmente en el mismo formulario de creación.

## Fix: la app no se actualizaba sola tras cada deploy (2026-07-09)

**Causa raíz:** el service worker (lo que permite instalar VAION como app y usarla offline) se actualizaba en segundo plano en cada deploy, pero nunca le avisaba a la pestaña/app ya abierta que había una versión nueva — se quedaba corriendo la versión vieja en memoria indefinidamente. "Limpiar cache" del navegador no soluciona esto porque no fuerza a una app ya abierta a recargarse, solo cerrarla del todo y reabrirla.
**Fix:** ahora la app detecta cuando hay una versión nueva disponible y se recarga sola automáticamente, sin que el usuario tenga que hacer nada. Aplica desde este deploy en adelante — por esta única vez, quien tenga la app ya abierta necesita cerrarla del todo y reabrirla una vez más para recibir este mismo arreglo.

## VR Asociados separado en su propia plataforma: VRION (2026-07-10)

Pedido del cliente: separar VR Asociados de VAION en una plataforma totalmente aparte (login, base de datos y todo independiente de VAION).

- **VRION ya está en producción:** https://vrion.vercel.app
- Es exactamente la misma app que VAION (mismo diseño, mismas funciones) — solo cambia el nombre de marca y que ahora tiene su propia base de datos, separada al 100% de VAION
- Se migró todo lo que ya existía de VR: las 9 obras, los 9 trabajadores, los 77 egresos, asistencia, baños químicos y los 87 proveedores — nada se perdió
- Los 4 usuarios de VR (Felipe Vazquez, Pedro Torres, Pablo Zemelman, Constanza Balbi) tienen cuenta nueva en VRION con contraseña temporal — deben cambiarla la primera vez que entren
- VAION sigue funcionando exactamente igual que antes, sin ningún cambio para sus usuarios
- Pendiente: dominio propio para VRION (por ahora usa uno provisorio gratis de Vercel)

## VAION ya no tiene selector de empresa (2026-07-10)

Pedido del cliente: que en VAION solo se pueda ver y trabajar con VA, sin ninguna posibilidad de cambiarse a otra empresa desde adentro de la app (aunque los datos viejos de VR sigan guardados como respaldo en la base de datos).

- Se eliminó por completo el selector de empresa ("Tus empresas") de la barra lateral — ahora solo se muestra el nombre de la empresa activa, sin botón para cambiar
- Se eliminó la pantalla "Selecciona tu empresa" que aparecía después del login cuando una cuenta tenía acceso a más de una empresa
- Cada plataforma (VAION y VRION) ahora queda fija a su propia empresa por diseño — VAION siempre carga VA Constructora, VRION siempre carga VR Asociados, sin importar qué otras membresías tenga la cuenta en la base de datos
- Los datos de VR siguen guardados en la base de VAION como respaldo (no se borraron), pero ya no son accesibles desde ningún lado de la app

## Editar/eliminar turno y bono por día en Control de Asistencia (2026-07-09)

En la tabla "Registros" de Control de Asistencia, cada turno ahora permite:

- **Editar entrada y salida**: antes solo se podía corregir la hora de salida de un turno abierto; ahora se pueden corregir ambas horas de cualquier turno, esté abierto o cerrado
- **Eliminar el turno**: nuevo botón con confirmación (igual que en Trabajadores/Obras)
- **Agregar un bono**: monto extra opcional en $ que se suma al costo calculado por horas de ese turno específico — aparece como "+ $X bono" debajo del costo en la tabla
- El bono queda incluido automáticamente en todos los totales de Mano de Obra (Dashboard, Estado de Resultados, Egresos) sin necesidad de tocar nada más
- Disponible en ambas plataformas (VAION y VRION)

## Fix: trabajadores de VR aparecían en el kiosco de VAION (2026-07-12)

**Causa raíz:** el kiosco donde el trabajador ingresa su PIN buscaba el PIN en toda la base de datos sin distinguir empresa. Como los datos viejos de VR seguían guardados de respaldo en la base de VAION (ver entrada del 2026-07-10), si el PIN de un trabajador de VA coincidía con el de un trabajador de VR ya inactivo, el kiosco podía mostrar el nombre equivocado.
**Fix:**
- Se borraron de la base de VAION los 9 trabajadores de VR que quedaban de respaldo (ya estaban migrados y a salvo en la base propia de VRION)
- El kiosco ahora valida el PIN solo dentro de la empresa de esa plataforma — VAION nunca puede devolver un trabajador de VR, ni de ninguna otra empresa que se agregue en el futuro
- Aplicado y verificado en ambas plataformas (VAION y VRION)

## Nuevas vistas en Control de Asistencia: Por Obra, Hora Entrada y Hora Salida (2026-07-12)

Pedido del cliente: poder ver la asistencia agrupada por obra y ordenada por hora, para detectar atrasos/salidas tempranas y ver de un vistazo cuánta gente hay en cada obra.

- **Por Obra**: una sección por cada obra activa (incluso las que no tuvieron nadie ese día) con resumen de trabajadores/horas/costo y el detalle de cada turno
- **Hora Entrada**: todos los turnos del día ordenados de más temprano a más tarde
- **Hora Salida**: igual, ordenado por hora de salida — los turnos que todavía no marcaron salida aparecen al final
- Las 3 pestañas comparten un mismo selector de día (por defecto hoy) y permiten editar/eliminar un turno igual que en "Registros"
- Disponible en ambas plataformas (VAION y VRION)

## Reasignar la obra de un turno ya marcado (2026-07-13)

Pedido del cliente: si un trabajador es derivado a una obra distinta a las que tiene asignadas, el trabajador marca su entrada normal en el kiosco (con sus obras de siempre) y el administrador corrige la obra del turno después, desde el panel de edición.

- En Control de Asistencia → cualquier vista (Registros, Por Obra, Hora Entrada, Hora Salida), el panel de editar turno ahora incluye un selector de **Obra**, con todas las obras activas de la empresa — no solo las asignadas formalmente al trabajador
- La hora de entrada, salida y el bono del turno no se ven afectados por este cambio
- El costo de mano de obra (MOD) se mueve automáticamente a la obra nueva en todos los reportes (Dashboard, Estado de Resultados, Costo por Obra)
- No modifica las obras asignadas del trabajador — la derivación es puntual para ese turno; si se vuelve algo permanente, se debe agregar la obra al trabajador aparte
- Disponible para dueño y administrativo (antes un administrativo solo podía tocar turnos de sus propias obras; ahora puede reasignar hacia cualquier obra activa)
- Disponible en ambas plataformas (VAION y VRION)

## Filtrar por obra con un click en Control de Asistencia → Registros (2026-07-13)
- En la tabla "Registros", el nombre de la obra de cualquier fila ahora es clickeable (cambia a color ámbar al pasar el mouse)
- Un click filtra al instante toda la tabla a esa obra, mostrando solo los trabajadores que estuvieron ahí — mismo filtro que el selector "Todas las obras" de arriba, que queda sincronizado
- Para volver a ver todas las obras, se usa ese mismo selector
- Disponible en ambas plataformas (VAION y VRION)

## Subir documentos generales desde Biblioteca, sin asociarlos a una obra (2026-07-13)
- Nuevo botón "Subir documento" en Biblioteca — antes la única forma de agregar un documento era desde Egresos o Venta Adicional, siempre ligado a una obra
- El formulario pide nombre, tipo (Factura, Contrato, Permiso, etc.), fecha y archivo — la Obra es opcional, con "Sin obra" por defecto para documentos generales de la empresa (ej. un contrato marco, un seguro)
- Estos documentos quedan visibles para dueño y administrativo, no solo para quien los subió
- Disponible en ambas plataformas (VAION y VRION)

## Desglose por categoría desplegable y filtro en Egresos (2026-07-14)
- "Desglose por categoría" en Egresos ahora es un menú desplegable (colapsado por defecto) en vez de ocupar siempre toda la pantalla
- Al abrirlo, cada categoría es clickeable: un click filtra la tabla "Registros" de abajo a esa categoría (como el filtro por obra de Control de Asistencia); un chip permite quitar el filtro
- "Costo Total por Obra" ya no muestra obras finalizadas — solo obras activas, para no acumular obras viejas en la lista

## Jornada especial de sábado en Control de Asistencia (2026-07-15)
- El sábado ahora tiene jornada base de 6.5h (08:30 a 15:00) en vez de las 8h de lunes a viernes
- Un turno de sábado que cumple las 6.5h completas ya **no se marca en rojo** como "incompleto" — antes cualquier sábado se veía en rojo porque siempre son menos de 8h
- El pago también se corrigió: antes un sábado completo pagaba solo ~81% del valor día (prorrateado sobre 8h); ahora un sábado de 6.5h paga el valor día completo. Si se trabajan menos de 6.5h un sábado, se sigue prorrateando, pero sobre la base de 6.5h
- Aplica en las 3 vistas de Control de Asistencia (Registros, Por Obra, formulario de registro manual) y en el kiosco de trabajador (marcar salida)
- Disponible en ambas plataformas (VAION y VRION)

## Bug: login se quedaba pegado en "AUTENTICANDO..." (2026-07-15)
- Root cause: la función `loadEmpresa()` (agregada el 2026-07-14 junto con la separación VAION/VRION) hacía 2 consultas a Supabase sin ningún timeout. Si esa consulta se colgaba por red lenta o inestable, el login nunca terminaba ni mostraba error — el botón quedaba pegado para siempre
- Fix: se agregó un timeout de 8s a `loadEmpresa()` (mismo patrón ya usado en `fetchUserProfile()`) — si la consulta no responde a tiempo, el login falla de forma visible en vez de colgarse
- Disponible en ambas plataformas (VAION y VRION)

## Bug: "Sin acceso" apareciendo en medio de una sesión válida (2026-07-15)
- Reportado después del fix anterior: el login funcionaba, pero "después de un rato" (sesión ya activa) aparecía "Sin acceso — Tu cuenta no tiene acceso a esta empresa" sin haber cerrado sesión ni cambiado nada
- Se descartó paso a paso con datos reales: la empresa existe, la membresía en `user_companies` es correcta (rol dueno), las políticas RLS están bien configuradas, y el `auth.uid()` coincide exactamente con el `user_id` guardado — el problema no estaba en los datos
- Root cause real: el cliente de Supabase renueva el token de sesión automáticamente cada cierto tiempo (evento `TOKEN_REFRESHED`) mientras la sesión sigue activa. Ese evento volvía a llamar `loadEmpresa()`, y si esa consulta fallaba por algo transitorio (red, timeout), el código pisaba la empresa ya cargada con `null` — expulsando al usuario a "Sin acceso" en medio de una sesión perfectamente válida
- Fix: en `AuthContext.jsx`, tanto la carga inicial como el listener de `TOKEN_REFRESHED`/`SIGNED_IN` ahora solo actualizan la empresa cuando `loadEmpresa()` devuelve un resultado real — nunca pisan un estado ya cargado con `null` por una falla transitoria
- Disponible en ambas plataformas (VAION y VRION)

## Se quitaron las pestañas "Hora Entrada" y "Hora Salida" en Control de Asistencia (2026-07-15)
- Pedido del cliente: no las usan
- Quedan las pestañas: Registros, Por Fecha, Por Obra, Trabajadores
- Disponible en ambas plataformas (VAION y VRION)

## Mano de obra acumulada por obra en Control de Asistencia → Por Fecha (2026-07-15)
- Pedido del cliente: ver la mano de obra acumulada por obra en un período (mes o rango de fechas), no solo del día
- Nueva tarjeta "Resumen por Obra" en la pestaña "Por Fecha", con trabajadores, horas y costo de mano de obra acumulados por obra en el período seleccionado (mismo selector de mes/rango y filtro de obra que ya existía ahí)
- Se muestra junto al resumen por trabajador ya existente, con el mismo total del período
- Disponible en ambas plataformas (VAION y VRION)

## Bug: no se podía crear ni eliminar usuarios en Usuarios (2026-07-24/27)
- Reportado por el cliente: al crear un usuario nuevo aparecía el error "new row violates row-level security policy for table user_companies"
- Root cause: faltaba el permiso de base de datos para vincular un usuario nuevo a la empresa — nunca se había necesitado hasta ahora porque era la primera vez que se agregaba un usuario real desde que existe esta página
- Ya arreglado el permiso, apareció un segundo problema: el usuario se creaba bien pero no aparecía en la lista — faltaba también el permiso para que el dueño pueda *ver* a los demás usuarios de su empresa (antes cada uno solo podía verse a sí mismo)
- Arreglado eso, apareció un tercer problema al intentar eliminar un usuario: la función de borrado nunca se había terminado de conectar en la base de datos — es decir, **nadie había podido borrar un usuario nunca** desde que existe esta página
- Los 3 problemas ya están resueltos y verificados: crear y eliminar usuarios funciona correctamente
- De paso, se agregó un aviso visible en pantalla si el borrado de un usuario falla por cualquier motivo (antes fallaba en silencio, sin avisar nada)
- Disponible en ambas plataformas (VAION y VRION)

## Mejora de velocidad general de la app (2026-07-31)
- Reportado por el cliente: la app se sentía lenta
- La carga inicial de la app ahora pesa mucho menos (de ~1 MB a ~70 KB), porque cada pantalla se carga recién cuando se entra a ella en vez de venir todo junto desde el principio
- Dashboard, Obras, Estado de Resultado, Egresos y Flujo de Caja dejaron de traer todo el historial completo de movimientos para sumarlo en el navegador — ahora el cálculo se hace directamente en la base de datos y solo se trae el resultado
- De paso se corrigió un detalle en Flujo de Caja: un movimiento sin fecha cargada podía desplazar a un mes real fuera de los últimos 8 meses mostrados
- Disponible en ambas plataformas (VAION y VRION)

## Bug: trabajadores no aparecían en Control de Asistencia → Registros (2026-08-05)
- Reportado por Constanza (VR Asociados): Elvis y Pablo Gutiérrez habían marcado asistencia pero no aparecían en la pestaña Registros
- Confirmado en la base que el registro de asistencia sí existía y que los permisos no eran el problema
- Root cause real: la fecha "hoy" que usa por defecto la pestaña Registros se calculaba en horario UTC en vez de horario de Chile. Como Chile va 4 horas atrás, entre las ~20:00 y la medianoche la app buscaba el día siguiente (que todavía no tiene nadie marcado) en vez del día real — la lista se veía vacía justo en el horario en que se suele revisar la asistencia del día
- Fix: se unificó ese cálculo para que use siempre la misma función de hora local que ya usaba el resto del sistema para guardar las marcaciones
- Disponible en ambas plataformas (VAION y VRION)

## Nuevo módulo: Cotizador (2026-08-13)
- Permite armar cotizaciones de obra directamente en VAION en vez de Excel
- Cada cotización nueva llega con la estructura típica ya cargada (piscina, quincho, terraza, etc.) para ajustar en vez de armar desde cero — se puede borrar lo que no aplique a esa obra
- Catálogo de partidas con el precio usado en obras anteriores, para no perder esa referencia al cotizar
- Paquetes comerciales y plan de pago (cuotas) con IVA calculado automáticamente
- PDF con el diseño oficial de VA Constructora, listo para enviar
- Botón para compartir la cotización por WhatsApp directo desde el sistema
- Historial de versiones por cotización, y opción de marcar cuál fue aceptada por el cliente
- Se puede eliminar una cotización completa
- Disponible solo en VAION por ahora (el catálogo de precios cargado es específico de VA Constructora)

## Resumen por ítem en la primera hoja del PDF — en espera (2026-08-13)
- Se armó una versión donde la primera hoja del PDF de cotización muestra un resumen (cada ítem con su costo total) y recién desde la segunda hoja viene el detalle línea por línea
- Ya está lista y probada, pero **todavía no se activó** — queda guardada para aplicarla más adelante si se decide usarla con el cliente

## Workflow de QA automático `/qa` (2026-10-05)
- Nuevo comando `/qa` (solo local, en `.claude/skills/qa/`) que revisa los cambios pendientes antes de deployar: tests, build, chequeo de RLS en migraciones, y revisión con IA de seguridad, lógica y regresiones
- Deja el resultado en `qa-report.md` y guarda su avance para poder retomarlo si se corta

## Tareas asignadas a una persona — en progreso, sin publicar (2026-10-05)
- Problema: si alguien le pide al bot de WhatsApp que le recuerde algo, esa tarea les aparece a todos (Pedro, Felipe, Andrés) en su resumen diario, porque las tareas no tenían dueño
- Se agregó "Asignada a" en Control y Gestión (con botón "Mis tareas"), y el bot y el recordatorio diario ahora muestran a cada uno solo sus tareas más las generales
- Falta: aplicar el cambio en la base, publicarlo, y que cada número de WhatsApp quede vinculado a su propio usuario

## La app ya no tarda en cargar al abrirla (2026-10-06) — EN PRODUCCIÓN (VAION)
- Reclamo: "está lento". Causa: cada vez que se abría la app, se recargaba la página o se abría una pestaña nueva con la sesión iniciada, quedaba ~13 segundos esperando antes de mostrar el Dashboard
- Era un bloqueo interno al recuperar la sesión (no la red ni la base de datos): se corrigió y ahora carga en menos de medio segundo
- Publicado en vaion.app. **Falta VRION** (no se puede publicar ahí sin su archivo de configuración)

## Staging y VRION reactivados + guía del proyecto actualizada (2026-10-06)
- Las bases de datos de staging y VRION estaban pausadas por inactividad; se reactivaron sin pagar extra (cada una queda contando en la cuenta hotmail)
- Se reescribió la guía interna para Claude (`CLAUDE.md`): URL correcta (vaion.app), los 3 entornos con su base de datos, y el comando de publicación que funciona hoy. No cambia nada de la app

## VRION ya no tarda en cargar al abrirla (2026-10-06) — EN PRODUCCIÓN (VRION)
- Se publicó en vrion.vercel.app el mismo arreglo que VAION ya tenía: la app carga en menos de medio segundo en vez de ~13 segundos
- También incluye el arreglo de septiembre: si la sesión se vence, lleva al inicio de sesión en vez de a la página pública

## Tareas asignadas a una persona (2026-10-07) — EN PRODUCCIÓN (VAION)
- Ahora cada tarea puede tener dueño. En el resumen diario por WhatsApp a cada uno le llegan solo sus tareas más las generales ("Todos"); ya no les llega todo a Pedro, Felipe y Andrés
- Por WhatsApp: "recuérdame X" queda asignada a quien escribe; "tarea para Felipe: …" se la asigna a Felipe; "tarea general: …" queda para todos. Siempre pide confirmación SÍ/NO
- En Control y Gestión: columna y selector "Asignada a" (viene con el nombre de quien crea la tarea), y botón "Mis tareas"
- Las tareas antiguas quedaron como generales (le llegan a todos, como antes)
- Simulador sin costo para probar el bot: https://claude.ai/artifact/NVbZouXfLuJQZAcCmgCXNb
- **Falta VRION**: aplicar el cambio en su base antes de su próximo deploy, si no Control y Gestión se rompe ahí

## Copia del código entregada al cliente (2026-10-07) — temporal, hasta 2026-11-04
- Se creó un repositorio privado aparte en GitHub (`vaion-entrega`) con una copia limpia del código de VAION: un solo commit, sin historial, sin notas internas y sin ninguna referencia a VRION
- El cliente tendrá acceso por 4 semanas; el **2026-11-04** se borra el repositorio (recordatorio creado en Google Calendar con aviso el día antes)
- No cambia nada de la app

## Alerta de seguridad de Supabase corregida (2026-10-13) — EN PRODUCCIÓN (VAION)
- Supabase avisó de vulnerabilidades; se corrigieron las 2 reales:
  - Kiosco: los códigos de sesión de los trabajadores se podían leer desde fuera de la app (alguien podía marcar entrada/salida haciéndose pasar por un trabajador). Ahora solo los maneja el propio kiosco
  - Panel /monitoreo: los resúmenes de errores y de uso del asistente se podían leer sin iniciar sesión. Ahora solo los ve el admin
- El resto del aviso son advertencias menores o esperadas (las funciones de borrar obra/usuario/trabajador ya validan que seas dueño)
- Pendiente: activar "Prevent use of leaked passwords" en Supabase (rechaza contraseñas nuevas que aparecen en filtraciones conocidas) y aplicar el mismo arreglo en VRION

## 2026-10-22 — Revisión de calidad y arreglo de seguridad
- Revisión completa de la plataforma en producción (escritorio y móvil, las 12 obras): sin errores
- Seguridad: las cifras financieras (Dashboard, EERR, Flujo de Caja, métricas por obra) se podían consultar desde fuera de la app sin iniciar sesión. Ahora solo las ve quien tiene acceso a la empresa, y el Flujo de Caja solo el dueño
- Cuentas a Pagar: la tarjeta "Próximos" sumaba también los pagos ya vencidos. Ahora muestra solo los que vienen
- Pendiente: llevar el arreglo a VRION; revisar Flujo de Caja (no incluye mano de obra) y detalles visuales de CxP en móvil

## 2026-11-02 — Ficha del trabajador en Asistencia — EN PRODUCCIÓN (VAION)
- En Asistencia → Registros, tocar el nombre de un trabajador abre su ficha del mes de la fecha elegida (en el celular sube desde abajo y se cierra deslizando; en el computador abre a la derecha)
- Asistencia queda solo con las pestañas Registros y Trabajadores (se quitaron Por Fecha y Por Obra, a pedido de quienes la usan)
- Registros ahora se ve agrupado por obra: cada obra con sus trabajadores, cuántos siguen en obra y el costo del día; primero las obras con gente trabajando. Botón «Lista» para ver todo junto como antes
- Muestra días trabajados, total a pagar del período y el detalle por obra (días, total, primera y última fecha). La lista de días va escondida hasta tocar "Ver días"
- Los turnos sin salida aparecen marcados y no se suman hasta que se cierren
- La ficha permite elegir el período: Semana, Mes o últimos 30 días, y sus flechas avanzan o retroceden según el período elegido sin cerrarla (abre en el mes; a comienzos de mes puede salir vacía: usar ◀ o «30 días»)
- Si alguien trabajó en dos obras el mismo día, cuenta como 1 día (y se indica cuántos turnos fueron)
- Arreglado el mismo día: al abrir la ficha desde los últimos trabajadores de la lista, aparecía al fondo de la página y no se podía volver a subir. Ahora siempre abre sobre la pantalla
- Se preparó un PDF para el cliente explicando estos cambios (con imágenes de ejemplo); actualizado a 5 páginas con lo de ubicación y marcaje sin internet

## 2026-11-02 (tarde) — Ubicación de la asistencia y marcaje sin internet — EN PRODUCCIÓN (VAION)
- Registros muestra, bajo la hora de entrada y de salida, si el trabajador marcó en la obra (a menos de 300 m), lejos de ella (con la distancia) o sin ubicación (no activó el GPS). Cada obra resume arriba sus alertas
- Las obras se ubican en el mapa a partir de su dirección: al crearlas o editarlas, y las activas que no tenían ubicación, al abrir Asistencia. En Editar obra hay un botón «Estoy en la obra: usar mi ubicación» para fijarla exacta
- No hubo cambios en la base de datos (las obras ya tenían los campos de coordenadas, vacíos)
- Pantalla de marcaje: sin internet ahora avisa «tu entrada/salida NO quedó registrada» en vez de confirmar. Antes, ME VOY mostraba «Salida registrada» aunque no se hubiera guardado y el turno quedaba abierto
- Si al abrir no se pudo revisar el turno del día, no deja marcar y ofrece Reintentar
- El GPS espera 15 segundos (antes 5) mostrando «Buscando ubicación…»; si queda sin ubicación, se le pide al trabajador activar el permiso
- Pendiente: confirmar que las direcciones reales se ubicaron bien en el mapa (abrir Registros una vez y revisar las obras «sin ubicación»); probar un marcaje real desde un celular; revisar la ficha de un trabajador real contra sus registros del mes; llevar todo esto a VRION (antes hay que aplicar ahí los cambios de base pendientes)

## 2026-11-09 — Ubicar la obra con el link de Google Maps
- El buscador automático (OpenStreetMap) no encuentra muchas direcciones de Chile (p. ej. «Quillayes 19, La Reina») y a veces ubica la obra en otro lugar; por eso salía «Obra sin ubicación en el mapa» aunque la obra tuviera dirección
- En Editar obra hay un campo nuevo «Link de Google Maps»: se pega el link de la obra (o sus coordenadas, -33.45, -70.66) y queda ubicada exacta al guardar. El link corto (maps.app.goo.gl) no sirve: se pide abrirlo y copiar el link completo o las coordenadas
- El aviso «Obra sin ubicación en el mapa» en Asistencia lleva directo a la obra
- La lista de Obras muestra la dirección completa (antes se cortaba)
- Pedro ubicó las obras con Google Maps; confirmado que quedó bien. Mensaje de WhatsApp al cliente explicando el aviso «Obra sin ubicación»
- Consulta del cliente: Horas y Costo vacíos en Asistencia = turnos de hoy aún sin salida (se calculan al marcar ME VOY); todos los días cerrados desde el 26-10 tienen horas y costo. Idea ofrecida, no hecha: mostrar «en curso · X h» en turnos abiertos
- Sin cambios en la base de datos. Pendiente: VRION (antes hay que aplicar ahí los cambios de base pendientes); LO CURRO y LOS BRAVOS 803/807 sin dirección

## 2026-11-10 — Marcar en la obra donde realmente está el trabajador — PUBLICADO 19-11
- Problema: el kiosko solo mostraba las obras asignadas al trabajador; con una sola, la elegía sola y el turno quedaba en esa obra aunque ese día trabajara en otra
- Ahora el kiosko muestra todas las obras en ejecución o pausadas de la empresa: las asignadas arriba y el resto en el botón «Otra obra» (con buscador si son más de 6)
- El GPS del teléfono propone la obra a 300 m o menos («Estás aquí», aviso verde), aunque no esté asignada
- Con una sola obra asignada y sin GPS que lo confirme, aviso amarillo «¿Estás en X?»; si el GPS lo ubica lejos, «Estás a X km de X»
- Al marcar, la base de datos rechaza obras finalizadas, cotizadas no asignadas o de otra empresa (antes no se revisaba)
- Cambio en la base de datos: migración 20261110120000_kiosko_obras_de_la_empresa (probada en una base local, no aplicada en producción)
- Documento explicativo: https://claude.ai/artifact/DuJ4TQ8EQRSB8XfdRGYvzE
- Pendiente: aplicar la migración en producción y publicar (`supabase db push --linked --yes && git push origin main`); probar un marcaje real; VRION (antes hay que aplicar ahí los cambios de base pendientes)

## 2026-11-19 — Pedidos de materiales: lista «Por comprar» (Fase A) — PUBLICADO 19-11
- Página nueva «Por comprar» (menú lateral y botón de carrito arriba en el celular), solo dueño y administrativo: pedidos de todas las obras ordenados por urgencia (atrasados en rojo, hoy, por fecha, sin fecha al final)
- Se marcan varios pedidos como comprados de una vez (proveedor sugerido según la última compra del mismo material; fecha estimada de llegada opcional). Pestañas En camino y Recibidos (30 días). Botón «Pedido por fuera» para lo que se compró sin pedido
- Formulario «Pedir materiales» (obra, materiales, ¿para cuándo?, nota) que avisa si la obra ya tiene pedidos abiertos de los últimos 7 días
- En el detalle de cada obra, sección Materiales: Marcar llegó (todo o «faltó algo»: lo faltante vuelve a Por comprar), Adjuntar factura (foto/PDF), Registrar como egreso (abre el egreso con obra y proveedor; el monto lo pone el usuario), Cancelar
- La IA/WhatsApp todavía no (Fase B). Nada crea egresos ni montos solo
- Cambio en la base de datos: migración 20261119120000_solicitudes_material (3 tablas nuevas, columna expenses.solicitud_id, RLS por empresa); rollback en supabase/rollback/20261119120000_down.sql. Probado en base local (RLS cruzado entre empresas, flujo completo en ancho de celular); staging no se pudo usar
- Pendiente: publicar junto con el kiosko del 10-11; VRION (antes hay que aplicar ahí los cambios de base pendientes)

## 2026-11-19 — Pedidos de materiales por WhatsApp (Fase B) — PUBLICADO 19-11
- La Fase A (lista «Por comprar» en la app) quedó publicada hoy en producción junto con el kiosko del 10-11
- El asistente de WhatsApp entiende pedidos con faltas («pa candelaria 1 palet de sement, 4 mayas y 8 sacos de yezo pa mañana»), muestra el pedido corregido y SOLO lo guarda si la persona responde SÍ (si, sí, ok, dale, ya, listo). NO = no se guarda; cualquier otro texto = corrección y vuelve a mostrarlo
- Si falta algo pregunta solo eso; la fecha la pregunta una vez. Si la obra no calza, muestra las obras activas numeradas. Avisa si la obra ya tiene pedidos abiertos de los últimos 7 días. Varias obras en un mensaje = un pedido por obra, confirmados de a uno
- Si en 3 intentos no entiende, no inventa: deja el mensaje «por revisar» en la lista de la Coni
- «¿Se compró lo de X?» responde el estado. «Llegó todo / faltó X» marca la llegada (con confirmación). Una foto después de un pedido se guarda como factura de ese pedido (con confirmación). Nunca crea egresos ni montos
- Solo dueño y administrativo; al principio solo para el número de Pedro (variable MATERIALES_WHATSAPP_PHONES)
- Cambio en la base de datos: migración 20261119150000_whatsapp_materiales (estado nuevo de la sesión + 2 funciones solo para el bot); rollback en supabase/rollback/20261119150000_down.sql
- Probado de punta a punta en una base local con el bot simulado (sin Meta ni IA real). Pendiente: probar con WhatsApp real (Pedro); abrirlo para Felipe y Andrés; VRION

## 2026-11-19/20 — Publicación de materiales + llave de la IA
- Publicado en producción: kiosko «marcar en la obra donde está» (migración 20261110), Por comprar (20261119120000) y WhatsApp de materiales (20261119150000 + función whatsapp-agente). VRION no
- El bot respondía «El asistente no pudo responder» para todos: la llave de Anthropic guardada en VAION ya no era válida (error 401, no relacionado con este cambio). Pedro creó una nueva y quedó guardada (verificada contra Anthropic antes de guardarla). También afectaba al asistente de búsqueda de la app
- Pedidos de materiales por WhatsApp abiertos para todos los dueños/administrativos con número registrado (MATERIALES_WHATSAPP_PHONES=*)
- Costo estimado del bot: ~US$0,025–0,03 por mensaje (Claude Sonnet 5, ~11 mil tokens de entrada por mensaje); las respuestas no las cobra Meta, solo las plantillas (resumen diario). Se le comunicó al cliente que está incluido, sin costo extra. Idea no hecha: caché de instrucciones para bajar el costo a ~la mitad
- Pendiente: confirmar una conversación completa de materiales en producción con la llave nueva; la Coni no tiene número registrado en el bot (falta número + correo y agregarla en Meta, van 3 de 5 números de prueba); Pedro no veía «Por comprar» (versión guardada en el teléfono: cerrar y reabrir la app); el resumen diario de tareas rechaza su aviso automático cada 5 min (el secreto en Vault no calza con CRON_SHARED_SECRET) → probablemente no se están enviando; VRION

## 2026-12-01 — Resumen diario de tareas: revisión
- El diagnóstico del 19/20-11 estaba equivocado: el secreto del aviso automático SÍ calza (Vault y CRON_SHARED_SECRET tienen el mismo hash) y las llamadas cada 5 min responden 200
- El motivo por el que no llega ningún resumen: nadie lo ha activado (la tabla whatsapp_reminders está vacía). Se activa escribiéndole al bot, p. ej. «recuérdame mis tareas todos los días a las 08:00», y respondiendo SÍ
- Sin cambios de código ni de base. Pendiente: activarlo en un número real y confirmar que llega (si no llega, revisar que la plantilla «resumen_tareas_diario» esté aprobada en Meta)

## 2026-12-21 — Arreglos de QA, llave de la IA y asistente sin errores de totales — EN PRODUCCIÓN (VAION)
- Publicados los arreglos de QA del 1-2/12 (ISSUE-001 a 007): montos cortados en celular, Saldo período del Flujo de Caja, alerta de caja negativa, negativos como «-$1.234», columna Editar de CxP, el botón del asistente ya no tapa montos, botones con nombre para lectores de pantalla
- El asistente no respondía: Anthropic rechazaba la llave (401). Pedro creó una nueva y quedó guardada en Supabase. Pendiente: borrar en Anthropic la llave que quedó escrita en el chat y revisar por qué venció la anterior (segunda vez en un mes)
- Asistente: los totales salían incompletos con más de 1.000 egresos (la base corta en 1.000 sin avisar); «hoy» era la fecha UTC (de noche ya era mañana); mezclaba VA CONSTRUCTORA con VR ASOCIADOS para quien está en las dos empresas; cuentas por pagar miraba una tabla vacía (decía que no se debía nada; eran 13 por $8.357.626); los conteos con tope 50 se informaban como total. Todo corregido, también en el bot de WhatsApp
- Nueva página «Probar asistente» (solo Pedro): probar viendo de dónde saca cada respuesta, examen de ~30 preguntas con respuesta calculada aparte (US$0,75 por vez) y lista de respuestas marcadas 👎. Primer examen: 30 de 30 correctas, verificadas además contra la base
- 👍/👎 en las respuestas del asistente de la app. Las preguntas y respuestas ahora quedan guardadas (cada uno ve las suyas, Pedro todas): avisar a los usuarios. Migración 20261221210000_asistente_consultas; rollback en supabase/rollback/20261221210000_down.sql
- Egresos sin filtro de mes mostraba solo los últimos 1.000 egresos y 1.000 asistencias (≈$23 millones menos); ahora se leen completos, igual que todas las lecturas de egresos y asistencia de la app (CxP, detalle de obra, Control de Asistencia). El mes inicial de Egresos ya no salta al mes siguiente de noche
- El asistente y el bot ahora tratan de «tú» (antes «vos»)
- Pendiente: VRION (sin nada de esto, y con arreglos de seguridad atrasados); lectura de facturas (faltan 5-10 facturas reales de ejemplo); borrar repo vaion-entrega (debía ser el 04-11)
