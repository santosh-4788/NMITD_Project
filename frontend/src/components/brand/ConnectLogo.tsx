import { cn } from '../../lib/cn'

type MarkProps = { size?: number; className?: string; title?: string }

/** NMITD Smart Class product mark: the Deccan Education Society crest on a white rounded tile. */
export function ConnectMark({ size = 36, className, title = 'NMITD Smart Class' }: MarkProps) {
  return (
    <span
      role="img"
      aria-label={title}
      className={cn('inline-flex shrink-0 items-center justify-center overflow-hidden bg-white ring-1 ring-black/10', className)}
      style={{ width: size, height: size, borderRadius: Math.round(size * 0.27), padding: Math.max(2, Math.round(size * 0.08)) }}
    >
      <img
        src={`${import.meta.env.BASE_URL}brand/des-logo.webp`}
        alt=""
        draggable={false}
        className="h-full w-full select-none object-contain"
      />
    </span>
  )
}

type LogoProps = {
  variant?: 'full' | 'mark'
  /** "dark" = for light backgrounds, "light" = for navy backgrounds */
  tone?: 'dark' | 'light'
  size?: number
  showTagline?: boolean
  className?: string
}

export function ConnectLogo({ variant = 'full', tone = 'dark', size = 36, showTagline = false, className }: LogoProps) {
  if (variant === 'mark') return <ConnectMark size={size} className={className} />
  const light = tone === 'light'
  return (
    <span className={cn('inline-flex items-center gap-2.5', className)}>
      <ConnectMark size={size} />
      <span className="flex flex-col leading-none">
        <span className="whitespace-nowrap" style={{ fontSize: size * 0.47 }}>
          <span className={cn('font-semibold tracking-[-0.01em]', light ? 'text-white' : 'text-navy-900')}>NMITD</span>{' '}
          <span className={cn('font-bold tracking-[-0.01em]', light ? 'text-cyan-400' : 'text-gradient-accent')}>Smart Class</span>
        </span>
        {showTagline && (
          <span
            className={cn('mt-1 font-medium tracking-[0.02em]', light ? 'text-white/60' : 'text-ink-secondary')}
            style={{ fontSize: Math.max(11, size * 0.3) }}
          >
            Connect. Collaborate. Grow.
          </span>
        )}
      </span>
    </span>
  )
}
