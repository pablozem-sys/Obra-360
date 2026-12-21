import { useState } from 'react'
import { ThumbsUp, ThumbsDown } from 'lucide-react'
import { evaluarConsulta } from '../lib/asistente'

// 👍/👎 de una respuesta del asistente. El 👎 pide qué estuvo mal.
export default function EvaluarRespuesta({ consultaId }) {
  const [voto, setVoto] = useState(null)
  const [comentario, setComentario] = useState('')
  const [estado, setEstado] = useState('') // '' | 'comentando' | 'listo' | 'error'

  if (!consultaId) return null

  const guardar = async (v, texto = null) => {
    setVoto(v)
    try {
      await evaluarConsulta(consultaId, v, texto)
      setEstado(v === -1 && texto === null ? 'comentando' : 'listo')
    } catch {
      setVoto(null)
      setEstado('error')
    }
  }

  const boton = (v, Icono, label) => (
    <button type="button" onClick={() => guardar(v)} aria-label={label} title={label} aria-pressed={voto === v}
      className="p-1.5 rounded-lg" style={{ color: voto === v ? (v === 1 ? 'var(--green)' : 'var(--red)') : 'var(--subtle)' }}>
      <Icono size={13} />
    </button>
  )

  return (
    <div>
      <div className="flex items-center gap-1">
        {boton(1, ThumbsUp, 'Respuesta correcta')}
        {boton(-1, ThumbsDown, 'Respuesta incorrecta')}
        {estado === 'listo' && <span className="text-[11px]" style={{ color: 'var(--muted)' }}>Gracias, quedó anotado</span>}
        {estado === 'error' && <span className="text-[11px]" style={{ color: 'var(--red)' }}>No se pudo guardar</span>}
      </div>
      {estado === 'comentando' && (
        <form className="flex gap-2 mt-1" onSubmit={e => { e.preventDefault(); if (comentario.trim()) guardar(-1, comentario.trim()) }}>
          <input className="input flex-1" value={comentario} onChange={e => setComentario(e.target.value)} maxLength={1000}
            placeholder="¿Cuál era la respuesta correcta?" aria-label="¿Cuál era la respuesta correcta?" />
          <button type="submit" className="btn-ghost text-xs" disabled={!comentario.trim()}>Enviar</button>
        </form>
      )}
    </div>
  )
}
