import { Outlet, NavLink } from 'react-router-dom'
import Sidebar from './Sidebar'
import BottomNav from './BottomNav'
import AsistenteChat from '../AsistenteChat'
import { Building2, ShoppingCart } from 'lucide-react'
import { BRAND_NAME, ASISTENTE_HABILITADO } from '../../lib/helpers'

export default function AppLayout() {
  return (
    <div className="min-h-screen" style={{ background: 'var(--bg-base)' }}>
      <Sidebar />

      {/* Mobile top bar */}
      <header
        className="lg:hidden sticky z-20 px-4 py-1.5 flex items-center justify-between"
        style={{
          top: 'var(--env-banner-h)',
          background: 'var(--bg-header)',
          backdropFilter: 'blur(16px)',
          borderBottom: '1px solid var(--border)',
        }}
      >
        <div className="flex items-center gap-2.5">
          <div
            className="w-7 h-7 rounded-lg flex items-center justify-center"
            style={{ background: 'var(--amber)', boxShadow: '0 0 12px var(--amber-glow)' }}
          >
            <Building2 size={14} color="#000" strokeWidth={2.5} />
          </div>
          <div className="font-display text-[13px] font-bold" style={{ letterSpacing: '-0.03em', fontFamily: 'Unbounded, sans-serif' }}>
            <span style={{ color: 'var(--amber)' }}>{BRAND_NAME}</span>
          </div>
        </div>
        <NavLink to="/por-comprar" aria-label="Por comprar"
          className="flex items-center justify-center rounded-xl"
          style={({ isActive }) => ({ width: 44, height: 44, color: isActive ? 'var(--amber)' : 'var(--muted)' })}>
          <ShoppingCart size={20} />
        </NavLink>
      </header>

      {/* Main */}
      <main className="lg:ml-60">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 pb-40 lg:pb-24 page-enter">
          <Outlet />
        </div>
      </main>

      <BottomNav />
      {ASISTENTE_HABILITADO && <AsistenteChat />}
    </div>
  )
}
