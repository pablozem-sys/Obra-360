import { useState } from 'react'
import { getProviders, upsertProvider } from '../../lib/supabase'

// Select de proveedores (tabla global providers) + "Otro…" para escribir uno nuevo.
// value = provider_id | ''. Si se escribe uno nuevo, resolverProveedor() lo crea y devuelve su id.
export default function ProveedorSelect({ providers, value, onChange, nuevo, onNuevo }) {
  const [modoNuevo, setModoNuevo] = useState(false)
  return (
    <div>
      <label className="label">Proveedor <span className="normal-case font-normal" style={{ color: 'var(--subtle)' }}>(opcional)</span></label>
      {!modoNuevo ? (
        <select className="select" style={{ minHeight: 44 }} value={value}
          onChange={e => {
            if (e.target.value === '__nuevo__') { setModoNuevo(true); onChange('') } else onChange(e.target.value)
          }}>
          <option value="">Sin proveedor</option>
          {providers.map(p => <option key={p.id} value={p.id}>{p.nombre}</option>)}
          <option value="__nuevo__">+ Otro proveedor…</option>
        </select>
      ) : (
        <div className="flex gap-2">
          <input className="input" style={{ minHeight: 44 }} autoFocus placeholder="Nombre del proveedor"
            value={nuevo} onChange={e => onNuevo(e.target.value)} />
          <button type="button" className="btn-secondary" style={{ minHeight: 44 }}
            onClick={() => { setModoNuevo(false); onNuevo('') }}>Lista</button>
        </div>
      )}
    </div>
  )
}

export async function resolverProveedor(providerId, nuevoNombre) {
  const nombre = (nuevoNombre || '').trim()
  if (!nombre) return providerId || null
  await upsertProvider(nombre)
  const lista = await getProviders()
  return lista.find(p => p.nombre.toLowerCase() === nombre.toLowerCase())?.id ?? null
}
