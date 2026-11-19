#!/bin/bash
# Pedidos de materiales — SOLO STAGING (mcqeqwcqkcxehwjpggnr).
#   bash scripts/staging_materiales.sh migrar   → aplica 20261119120000 y la registra en el historial
#   bash scripts/staging_materiales.sh rls      → prueba cruzada de RLS con una 2ª empresa de prueba
# Pide los secretos por teclado (no quedan en el historial ni en el chat).
set -euo pipefail
cd "$(dirname "$0")/.."
REF=mcqeqwcqkcxehwjpggnr
MIG=supabase/migrations/20261119120000_solicitudes_material.sql

if [ "${1:-}" = "migrar" ]; then
  echo "Supabase (cuenta hotmail) → proyecto Vaion Staging → Connect → Session pooler → copia la URI."
  read -r -s -p "Pega la URI (con la contraseña puesta): " DBURL; echo
  [[ "$DBURL" == *"$REF"* ]] || { echo "ESA URI NO ES DE STAGING. No se hizo nada."; exit 1; }
  docker run --rm -i postgres:17-alpine psql "$DBURL" -v ON_ERROR_STOP=1 -q \
    -c "select 'conectado a: ' || current_database()" -f - \
    -c "create schema if not exists supabase_migrations; create table if not exists supabase_migrations.schema_migrations (version text primary key, statements text[], name text); insert into supabase_migrations.schema_migrations (version, name) values ('20261119120000','solicitudes_material') on conflict do nothing;" \
    -c "select 'OK tablas: ' || count(*) from information_schema.tables where table_name in ('solicitudes_material','solicitud_material_items','solicitud_material_adjuntos')" < "$MIG"
  exit 0
fi

if [ "${1:-}" = "rls" ]; then
  API=$(grep '^VITE_SUPABASE_URL=' .env.local | cut -d= -f2-)
  ANON=$(grep '^VITE_SUPABASE_ANON_KEY=' .env.local | cut -d= -f2-)
  [[ "$API" == *"$REF"* ]] || { echo ".env.local no apunta a staging. No se hizo nada."; exit 1; }
  echo "Supabase (hotmail) → Vaion Staging → Project Settings → API Keys → service_role (secret)."
  read -r -s -p "Pega la service_role key de STAGING: " SR; echo
  j() { python3 -c "import sys,json; d=json.load(sys.stdin); print($1)"; }
  H=(-H "apikey: $SR" -H "Authorization: Bearer $SR" -H 'Content-Type: application/json')
  EB=bbbbbbbb-bbbb-bbbb-bbbb-0000000000e2; PB=bbbbbbbb-0000-0000-0000-0000000000a1
  EA=$(curl -s "$API/rest/v1/companies?slug=eq.rukan-demo&select=id" "${H[@]}" | j 'd[0]["id"]')
  PA=$(curl -s "$API/rest/v1/projects?empresa_id=eq.$EA&estado=neq.finalizada&select=id&limit=1" "${H[@]}" | j 'd[0]["id"]')
  # 2ª empresa de prueba + dueña (idempotente)
  curl -s -X POST "$API/auth/v1/admin/users" "${H[@]}" -d '{"email":"otra.duena@otra-empresa.test","password":"Demo1234!","email_confirm":true}' >/dev/null || true
  tok() { curl -s -X POST "$API/auth/v1/token?grant_type=password" -H "apikey: $ANON" -H 'Content-Type: application/json' -d "{\"email\":\"$1\",\"password\":\"$2\"}"; }
  RB=$(tok otra.duena@otra-empresa.test 'Demo1234!'); B=$(echo "$RB" | j 'd["access_token"]'); UB=$(echo "$RB" | j 'd["user"]["id"]')
  P=(-H 'Prefer: resolution=merge-duplicates')
  curl -s -X POST "$API/rest/v1/companies" "${H[@]}" "${P[@]}" -d "{\"id\":\"$EB\",\"slug\":\"otra-empresa-prueba\",\"nombre\":\"Otra Empresa (prueba RLS)\"}" >/dev/null
  curl -s -X POST "$API/rest/v1/users" "${H[@]}" "${P[@]}" -d "{\"id\":\"$UB\",\"nombre\":\"Otra Dueña (prueba)\",\"email\":\"otra.duena@otra-empresa.test\",\"rol\":\"dueno\"}" >/dev/null
  curl -s -X POST "$API/rest/v1/user_companies?on_conflict=user_id,empresa_id" "${H[@]}" "${P[@]}" -d "{\"user_id\":\"$UB\",\"empresa_id\":\"$EB\",\"rol\":\"dueno\"}" >/dev/null
  curl -s -X POST "$API/rest/v1/projects" "${H[@]}" "${P[@]}" -d "{\"id\":\"$PB\",\"nombre\":\"OBRA OTRA EMPRESA (prueba)\",\"estado\":\"en_ejecucion\",\"empresa_id\":\"$EB\"}" >/dev/null
  A=$(tok demo.dueno@rukan-demo.test 'Demo1234!' | j 'd["access_token"]')
  rpc() { curl -s -X POST "$API/rest/v1/rpc/$2" -H "apikey: $ANON" -H "Authorization: Bearer $1" -H 'Content-Type: application/json' -d "$3"; }
  get() { curl -s "$API/rest/v1/$2" -H "apikey: $ANON" -H "Authorization: Bearer $1"; }
  ok=0; fail=0
  check() { if echo "$2" | grep -q -- "$3"; then echo "PASA  $1"; ok=$((ok+1)); else echo "FALLA $1 → $2"; fail=$((fail+1)); fi; }
  SB=$(rpc "$B" crear_solicitud_material "{\"p_empresa_id\":\"$EB\",\"p_project_id\":\"$PB\",\"p_items\":[{\"material\":\"Fierro prueba RLS\",\"cantidad\":1}],\"p_nota\":\"PRUEBA RLS\"}" | tr -d '"')
  check "empresa B crea su pedido" "$SB" '-'
  check "VA (rukan) no ve el pedido de B" "$(get "$A" "solicitudes_material?id=eq.$SB&select=id")" '^\[\]$'
  check "VA no ve ítems de B" "$(get "$A" "solicitud_material_items?solicitud_id=eq.$SB&select=id")" '^\[\]$'
  check "VA no puede editar el de B" "$(curl -s -X PATCH "$API/rest/v1/solicitudes_material?id=eq.$SB" -H "apikey: $ANON" -H "Authorization: Bearer $A" -H 'Content-Type: application/json' -H 'Prefer: return=representation' -d '{"estado":"comprado"}')" '^\[\]$'
  check "VA no puede crear en empresa B" "$(rpc "$A" crear_solicitud_material "{\"p_empresa_id\":\"$EB\",\"p_project_id\":\"$PB\",\"p_items\":[{\"material\":\"x\",\"cantidad\":1}]}")" '42501'
  check "VA no puede usar obra de B" "$(rpc "$A" crear_solicitud_material "{\"p_empresa_id\":\"$EA\",\"p_project_id\":\"$PB\",\"p_items\":[{\"material\":\"x\",\"cantidad\":1}]}")" '42501'
  check "VA no puede marcar llegada del de B" "$(rpc "$A" registrar_llegada_material "{\"p_id\":\"$SB\"}")" 'no encontrada'
  check "sin sesión (trabajador/anon) no lee" "$(get "$ANON" "solicitudes_material?select=id")" '42501'
  check "B no ve pedidos de VA" "$(get "$B" "solicitudes_material?empresa_id=eq.$EA&select=id")" '^\[\]$'
  echo "Resultado: $ok pasan, $fail fallan"
  exit 0
fi
echo "Uso: bash scripts/staging_materiales.sh migrar | rls"
