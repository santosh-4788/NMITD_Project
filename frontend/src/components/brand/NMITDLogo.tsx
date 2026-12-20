import { cn } from '../../lib/cn'

/** NMITD text wordmark (replaces the former image logo). */
export function NMITDLogo({ height = 24, className }: { height?: number; className?: string }) {
  return (
    <span
      aria-label="NMITD"
      style={{ fontSize: Math.round(height * 0.8), lineHeight: `${height}px`, letterSpacing: '0.06em' }}
      className={cn('select-none font-bold text-current', className)}
    >
      NMITD
    </span>
  )
}

/** "A NMITD platform" lock-up used on the login panel and sidebar footer. */
export function ParentBrand({ tone = 'light', compact = false }: { tone?: 'light' | 'dark'; compact?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2">
      {!compact && (
        <span className={cn('text-[11px] font-medium', tone === 'light' ? 'text-white/55' : 'text-ink-muted')}>A platform by</span>
      )}
      <NMITDLogo height={compact ? 18 : 22} />
    </span>
  )
}
