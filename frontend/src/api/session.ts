import { http } from './http'

/** GET /auth/session: when the portal session ends and the server's clock (see DailyLogout.cs). */
export type SessionInfo = {
  serverNowUtc: string
  idleMinutes: number
  idleExpiresUtc: string | null
  absoluteExpiryUtc: string | null
  /** Next daily security reset (e.g. 23:30 IST); a pending administrator test cutoff when dailyLogoutTest. */
  dailyLogoutUtc: string | null
  dailyLogoutTest: boolean
  dailyLogoutDescription: string
  warningMinutes: number
  /** 25 Nov 2026: sign-out after this many days without activity (0 = off). */
  inactivityDays?: number
  lastActivityUtc?: string | null
}

export const sessionApi = {
  get: () => http<SessionInfo>('/auth/session'),
  /** The user did something: moves the 10-day inactivity deadline (and renews the sign-in cookie). */
  activity: () => http<SessionInfo>('/auth/activity', { method: 'POST' }),
  /** Administrators (admin.ops): end THEIR OWN sessions in N minutes to try the warning and the logout. */
  scheduleTest: (minutes: number) => http<{ testLogoutUtc: string }>('/admin/ops/daily-logout/test', { method: 'POST', body: { minutes } }),
  cancelTest: () => http<{ cancelled: boolean }>('/admin/ops/daily-logout/test', { method: 'DELETE' }),
}
