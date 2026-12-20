import { API_BASE } from '../config'
import { http } from './http'
import { ApiError, query } from './types'

// SmartClass academic module: /api/v1/acad/* (backend Academic/*.cs, migration V038).
// Dates are "yyyy-MM-dd" and times "HH:mm", always college local time (Asia/Kolkata).

export type Year = { id: number; code: string; name: string; startDate: string; endDate: string; isCurrent: boolean }
export type Term = Year & { academicYearId: number; yearCode: string }
export type Course = { id: number; departmentCode: string; departmentName: string; code: string; name: string; durationYears: number; isActive: boolean }
export type Division = {
  id: number; publicId: string; courseId: number; courseCode: string; yearOfStudy: number; code: string; label: string
  strength: number; isActive: boolean; studentCount: number; conversationId: string | null
}
export type Subject = { id: number; courseId: number; courseCode: string; yearOfStudy: number; code: string; name: string; weeklyHours: number; requiredFacilityCode: string | null; isActive: boolean }
export type Room = {
  id: number; code: string; name: string; roomType: 'CLASSROOM' | 'LAB' | 'HALL' | 'SEMINAR'; capacity: number; departmentCode: string | null
  requiresApproval: boolean; status: 'ACTIVE' | 'MAINTENANCE' | 'INACTIVE'; floor: string | null; facilities: string[]
}
export type Facility = { code: string; name: string }
export type TimeSlot = { id: number; label: string; startTime: string; endTime: string; sortOrder: number; isBreak: boolean }
export type Holiday = { id: number; date: string; name: string; departmentCode: string | null }
export type AcadMeta = {
  years: Year[]; terms: Term[]; courses: Course[]; divisions: Division[]; subjects: Subject[]; rooms: Room[]
  facilities: Facility[]; timeSlots: TimeSlot[]; workingDays: number[]; holidays: Holiday[]
}
export type Assignment = { id: number; termId: number; divisionId: number; division: string; subjectId: number; subjectCode: string; subjectName: string; weeklyHours: number; employeeId: string; facultyName: string }
export type Student = { id: number; employeeId: string; rollNo: string; name: string; email: string; mobile: string | null; divisionId: number; division: string; isActive: boolean; hasLogin: boolean }
export type ImportResult = { applied: boolean; dryRun: boolean; valid: number; errors: number; rows: { row: number; email: string | null; status: string; errors?: Record<string, string> | null; rollNo?: string; oneTimePassword?: string | null }[] }

export type TimetableSummary = {
  id: number; publicId: string; termId: number; termCode: string; divisionId: number; division: string; version: number
  status: 'DRAFT' | 'SUBMITTED' | 'REJECTED' | 'PUBLISHED' | 'SUPERSEDED'; createdUtc: string; submittedUtc: string | null; reviewedUtc: string | null
  reviewComment: string | null; publishedUtc: string | null; entryCount: number
}
export type TimetableEntry = {
  id: number; timetableId: number; divisionId: number; division: string; dayOfWeek: number; timeSlotId: number; slotLabel: string; startTime: string; endTime: string
  subjectId: number; subjectCode: string; subjectName: string; employeeId: string; facultyName: string; roomId: number | null; roomCode: string | null; isOnline: boolean
}
export type Conflict = { severity: 'HARD' | 'SOFT'; code: string; message: string }
export type TimetableDetail = {
  timetable: { id: number; termId: number; termCode: string; divisionId: number; division: string; strength: number; version: number; status: TimetableSummary['status']; reviewComment: string | null }
  entries: TimetableEntry[]
  conflicts: { entryId: number; conflicts: Conflict[] }[]
}
export type EntryInput = { dayOfWeek: number; timeSlotId: number; subjectId: number; employeeId: string; roomId: number | null; isOnline: boolean; force?: boolean }
export type AllocationResult = {
  runId: number; termId: number; toPlace: number; placed: number; unassignedCount: number; softMisses: number; durationMs: number
  drafts: { timetableId: number; divisionId: number; division: string; version: number; lectures: number }[]
  unassigned: { division: string; subject: string; faculty: string; lecture: number; reason: string; suggestion: string }[]
}

export type DayLecture = {
  date: string; timeSlotId: number; slotLabel: string; startTime: string; endTime: string; divisionId: number; division: string; subjectId: number; subjectCode: string; subjectName: string
  employeeId: string; facultyName: string; originalFacultyName: string; isSubstitution: boolean; roomId: number | null; roomCode: string | null; isOnline: boolean
  logStatus: 'COMPLETED' | 'CANCELLED' | 'RESCHEDULED' | 'SUBSTITUTED' | null; logRemarks: string | null
}
export type MyDay = {
  date: string; dayOfWeek: number; personType: 'STAFF' | 'STUDENT'; holiday: string | null
  slots: { id: number; label: string; startTime: string; endTime: string; isBreak: boolean }[]
  lectures: DayLecture[]
  stats: { weeklyLectures: number; substitutionRequests: number; pendingBookings: number; completedLast30: number } | null
  upcomingBookings: { id: string; date: string; startTime: string; roomCode: string; purpose: string; status: string }[]
}

export type FreeRoom = { id: number; code: string; name: string; roomType: string; capacity: number; floor: string | null; requiresApproval: boolean; facilities: string[] }
export type Booking = {
  id: string; roomCode: string; roomName: string; date: string; startTime: string; endTime: string; purpose: string; status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED'
  bookedBy: string; division: string | null; subjectCode: string | null; decisionComment: string | null; createdUtc: string; isMine: boolean
}
export type BookingInput = { roomId: number; date: string; startTime: string; endTime: string; purpose: string; divisionId?: number | null; subjectId?: number | null }

export type OnlineClassSummary = {
  id: string; meetingId: string; title: string; meetingStatus: string; startUtc: string; endUtc: string; division: string; subjectName: string | null
  facultyName: string; revokedUtc: string | null; expiresUtc: string
}
export type OnlineClassStatus = {
  id: string; meetingId: string; title: string; subject: string | null; division: string; faculty: string; startUtc: string; endUtc: string; expiresUtc: string
  state: 'SCHEDULED' | 'LIVE' | 'ENDED' | 'CANCELLED'; isHost: boolean; canJoin: boolean
}
/** Body of a chat message of kind INVITE (JSON; carries no meeting code, token or link). */
export type ClassInvite = { type: 'online_class'; onlineClassId: string; meetingId: string; title: string; subject: string | null; faculty: string; division: string; startUtc: string; endUtc: string; expiresUtc: string }

export type Substitution = {
  id: string; code: string; date: string; slotLabel: string; startTime: string; division: string; subjectCode: string; subjectName: string
  originalFaculty: string; substituteFaculty: string | null; reason: string; status: 'REQUESTED' | 'ACCEPTED' | 'DECLINED' | 'APPROVED' | 'REJECTED' | 'CANCELLED'
  score: number | null; decisionComment: string | null; requestedUtc: string; isMeSubstitute: boolean; isMeOriginal: boolean
}
export type Candidate = { employeeId: string; name: string; department: string; score: number; lecturesThatDay: number; breakdown: { expertise: number; availability: number; workload: number; department: number } }

export type LectureLogRow = { date: string; slotLabel: string; division: string; subjectCode: string; facultyName: string; roomCode: string | null; source: string; status: string; remarks: string | null; markedUtc: string }

export type Ticket = {
  code: string; roomCode: string; roomName: string; category: string; priority: 'LOW' | 'MEDIUM' | 'HIGH'; description: string
  status: 'OPEN' | 'ASSIGNED' | 'IN_PROGRESS' | 'RESOLVED' | 'CLOSED'; reportedBy: string; assignedTo: string | null; assignedToId: string | null
  remarks: string | null; hasPhoto: boolean; createdUtc: string; resolvedUtc: string | null
}
export type TicketHistory = { status: string; remarks: string | null; byName: string; utc: string }

export type Folder = { id: number; parentFolderId: number | null; name: string; subjectCode: string | null; departmentCode: string | null; fileCount: number }
export type ResourceFile = { id: string; folderId: number; fileName: string; contentType: string; sizeBytes: number; visibility: 'ALL' | 'DEPARTMENT' | 'DIVISION'; departmentCode: string | null; division: string | null; uploadedUtc: string; isMine: boolean }

export type Notice = {
  id: string; category: 'COLLEGE' | 'DEPARTMENT' | 'EXAM' | 'TIMETABLE' | 'EMERGENCY' | 'EVENT'; title: string; body: string; departmentCode: string | null; departmentName: string | null
  publishedUtc: string; expiresUtc: string | null; archivedUtc: string | null; publishedBy: string; isMine: boolean
}
export type NoticeInput = { category: string; title: string; body: string; departmentCode?: string | null; expiresDate?: string | null }

export type Exam = { id: number; publicId: string; name: string; kind: string; date: string; startTime: string; endTime: string; status: 'DRAFT' | 'PUBLISHED' | 'CANCELLED'; roomCount: number; seated: number; students: number }
export type ExamDetail = {
  exam: { id: number; name: string; kind: string; date: string; startTime: string; endTime: string; status: Exam['status'] }
  divisions: { id: number; label: string; students: number }[]
  rooms: { id: number; roomCode: string; capacity: number; seatsUsed: number; invigilator: string | null }[]
  seats: { examRoomId: number; rowNo: number; colNo: number; rollNo: string; name: string; division: string }[]
}
export type MyExam = { name: string; kind: string; date: string; startTime: string; endTime: string; roomCode: string; rowNo: number | null; colNo: number | null; isInvigilation: boolean }

export type Analytics = {
  from: string; to: string; planned: number; completed: number; cancelled: number; rescheduled: number; notMarked: number; completionRate: number; roomUtilisation: number
  onlineClasses: number; maintenanceOpen: number; maintenanceResolved: number; avgResolutionHours: number | null
  workload: { faculty: string; department: string; weeklyLectures: number; completed: number; substitutionsTaken: number }[]
  rooms: { room: string; weeklyUsed: number; utilisation: number; bookings: number }[]
  substitutions: { status: string; count: number }[]
  bookings: { status: string; count: number }[]
  daily: { date: string; planned: number; completed: number; cancelled: number }[]
}
export type NotificationPrefs = { timetableOn: boolean; meetingsOn: boolean; chatGroupsOn: boolean; approvalsOn: boolean; maintenanceOn: boolean; quietEnabled: boolean; quietStart: string; quietEnd: string }
export type ModerationReport = {
  id: number; reason: string; status: 'OPEN' | 'HIDDEN' | 'DISMISSED'; createdUtc: string; conversationName: string | null; body: string | null; kind: string
  messageUtc: string; deletedUtc: string | null; senderName: string | null; reportedBy: string | null; reportCount: number
}

function xsrf() {
  const v = document.cookie.split('; ').find((c) => c.startsWith('XSRF-TOKEN='))?.split('=')[1]
  return v ? decodeURIComponent(v) : ''
}

/** Multipart POST (file uploads) with the antiforgery header; errors become ApiError like http(). */
export async function upload<T>(path: string, form: FormData): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, { method: 'POST', body: form, credentials: 'same-origin', headers: { 'X-XSRF-TOKEN': xsrf(), Accept: 'application/json' } })
  const data = await res.json().catch(() => null)
  if (!res.ok) throw new ApiError(res.status, data?.code ?? 'SERVER', data?.detail ?? data?.title ?? 'The upload failed.', data ?? {})
  return data as T
}

/** Downloads a file the API serves (CSV, Excel, resource files) and saves it with the server's name. */
export async function downloadFile(path: string, fallbackName: string) {
  const res = await fetch(`${API_BASE}${path}`, { credentials: 'same-origin' })
  if (!res.ok) {
    const data = await res.json().catch(() => null)
    throw new ApiError(res.status, data?.code ?? 'SERVER', data?.detail ?? 'The download failed.')
  }
  const name = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(res.headers.get('content-disposition') ?? '')?.[1]
  const url = URL.createObjectURL(await res.blob())
  const a = document.createElement('a')
  a.href = url
  a.download = name ? decodeURIComponent(name) : fallbackName
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}

const enc = encodeURIComponent

export const acadApi = {
  meta: () => http<AcadMeta>('/acad/meta'),
  saveYear: (id: number | null, b: Partial<Year>) => http<{ id: number }>(id ? `/acad/years/${id}` : '/acad/years', { method: id ? 'PUT' : 'POST', body: b }),
  saveTerm: (id: number | null, b: Partial<Term>) => http<{ id: number }>(id ? `/acad/terms/${id}` : '/acad/terms', { method: id ? 'PUT' : 'POST', body: b }),
  saveCourse: (id: number | null, b: Partial<Course>) => http<{ id: number }>(id ? `/acad/courses/${id}` : '/acad/courses', { method: id ? 'PUT' : 'POST', body: b }),
  saveDivision: (id: number | null, b: Partial<Division>) => http<{ id: number }>(id ? `/acad/divisions/${id}` : '/acad/divisions', { method: id ? 'PUT' : 'POST', body: b }),
  saveSubject: (id: number | null, b: Partial<Subject>) => http<{ id: number }>(id ? `/acad/subjects/${id}` : '/acad/subjects', { method: id ? 'PUT' : 'POST', body: b }),
  saveRoom: (id: number | null, b: Partial<Room>) => http<{ id: number }>(id ? `/acad/rooms/${id}` : '/acad/rooms', { method: id ? 'PUT' : 'POST', body: b }),
  saveSlot: (id: number | null, b: Partial<TimeSlot>) => http<{ id: number }>(id ? `/acad/timeslots/${id}` : '/acad/timeslots', { method: id ? 'PUT' : 'POST', body: b }),
  setWorkingDays: (days: number[]) => http<void>('/acad/working-days', { method: 'PUT', body: { days } }),
  addHoliday: (b: { date: string; name: string; departmentCode?: string | null }) => http<{ id: number }>('/acad/holidays', { method: 'POST', body: b }),
  deleteHoliday: (id: number) => http<void>(`/acad/holidays/${id}`, { method: 'DELETE' }),
  assignments: (termId?: number, divisionId?: number) => http<Assignment[]>(`/acad/assignments${query({ termId, divisionId })}`),
  assign: (b: { termId: number; divisionId: number; subjectId: number; employeeId: string }) => http<void>('/acad/assignments', { method: 'POST', body: b }),
  unassign: (id: number) => http<void>(`/acad/assignments/${id}`, { method: 'DELETE' }),
  students: (divisionId?: number, search?: string) => http<Student[]>(`/acad/students${query({ divisionId, search })}`),
  studentTemplate: () => http<string>('/acad/students/import/template', { text: true }),
  importStudents: (csv: string, dryRun: boolean) => http<ImportResult>('/acad/students/import', { method: 'POST', body: { csv, dryRun } }),
  syncChannel: (divisionId: number) => http<{ conversationId: string; added: number; removed: number }>(`/acad/divisions/${divisionId}/channel`, { method: 'POST' }),

  timetables: (termId?: number, divisionId?: number) => http<TimetableSummary[]>(`/acad/timetables${query({ termId, divisionId })}`),
  newTimetable: (termId: number, divisionId: number) => http<{ id: number }>('/acad/timetables', { method: 'POST', body: { termId, divisionId } }),
  timetable: (id: number) => http<TimetableDetail>(`/acad/timetables/${id}`),
  saveEntry: (id: number, b: EntryInput) => http<{ conflicts: Conflict[] }>(`/acad/timetables/${id}/entries`, { method: 'PUT', body: b }),
  checkEntry: (id: number, b: EntryInput) => http<{ conflicts: Conflict[] }>(`/acad/timetables/${id}/check`, { method: 'POST', body: b }),
  deleteEntry: (id: number, entryId: number) => http<void>(`/acad/timetables/${id}/entries/${entryId}`, { method: 'DELETE' }),
  transition: (id: number, action: 'submit' | 'approve' | 'reject', comment?: string) => http<void>(`/acad/timetables/${id}/${action}`, { method: 'POST', body: { comment } }),
  allocate: (termId: number, divisionIds?: number[]) => http<AllocationResult>('/acad/allocate', { method: 'POST', body: { termId, divisionIds } }),
  view: (q: { divisionId?: number; employeeId?: string; roomId?: number; termId?: number }) => http<{ termId: number | null; entries: TimetableEntry[] }>(`/acad/timetable/view${query(q)}`),
  myDay: (date?: string) => http<MyDay>(`/acad/my/day${query({ date })}`),

  searchRooms: (q: { date: string; start: string; end: string; capacity?: number; facility?: string; roomType?: string }) =>
    http<{ holiday: string | null; rooms: FreeRoom[] }>(`/acad/rooms/search${query(q)}`),
  book: (b: BookingInput) => http<{ id: string; status: string }>('/acad/bookings', { method: 'POST', body: b }),
  bookings: (scope?: 'all', status?: string) => http<Booking[]>(`/acad/bookings${query({ scope, status })}`),
  decideBooking: (id: string, action: 'approve' | 'reject', comment?: string) => http<void>(`/acad/bookings/${enc(id)}/${action}`, { method: 'POST', body: { comment } }),
  cancelBooking: (id: string) => http<void>(`/acad/bookings/${enc(id)}/cancel`, { method: 'POST' }),

  createOnlineClass: (b: { divisionId: number; subjectId?: number | null; date: string; startTime: string; endTime: string; title?: string }) =>
    http<{ id: string; meetingId: string; conversationId: string; messageId: string | null; invited: number }>('/acad/online-classes', { method: 'POST', body: b }),
  onlineClasses: () => http<OnlineClassSummary[]>('/acad/online-classes'),
  onlineClass: (id: string) => http<OnlineClassStatus>(`/acad/online-classes/${enc(id)}`),
  revokeOnlineClass: (id: string) => http<void>(`/acad/online-classes/${enc(id)}/revoke`, { method: 'POST' }),

  candidates: (date: string, timeSlotId: number, divisionId: number) =>
    http<{ lecture: DayLecture; candidates: Candidate[] }>(`/acad/substitutions/candidates${query({ date, timeSlotId, divisionId })}`),
  substitutions: (scope?: 'all') => http<Substitution[]>(`/acad/substitutions${query({ scope })}`),
  requestSubstitution: (b: { date: string; timeSlotId: number; divisionId: number; substituteEmployeeId: string; reason: string }) =>
    http<{ id: string; code: string }>('/acad/substitutions', { method: 'POST', body: b }),
  substitutionAction: (id: string, action: 'accept' | 'decline' | 'approve' | 'reject' | 'cancel', comment?: string) =>
    http<void>(`/acad/substitutions/${enc(id)}/${action}`, { method: 'POST', body: { comment } }),

  markLecture: (b: { date: string; timeSlotId: number; divisionId: number; status: 'COMPLETED' | 'CANCELLED' | 'RESCHEDULED'; remarks?: string }) =>
    http<void>('/acad/lectures/mark', { method: 'POST', body: b }),
  lectures: (q: { from?: string; to?: string; divisionId?: number }) => http<LectureLogRow[]>(`/acad/lectures${query(q)}`),

  createTicket: (form: FormData) => upload<{ code: string }>('/acad/maintenance', form),
  tickets: (scope: 'mine' | 'assigned' | 'all', status?: string) => http<Ticket[]>(`/acad/maintenance${query({ scope, status })}`),
  ticketHistory: (code: string) => http<TicketHistory[]>(`/acad/maintenance/${enc(code)}/history`),
  ticketPhotoUrl: (code: string) => `${API_BASE}/acad/maintenance/${enc(code)}/photo`,
  assignTicket: (code: string, employeeId: string) => http<void>(`/acad/maintenance/${enc(code)}/assign`, { method: 'POST', body: { employeeId } }),
  ticketStatus: (code: string, status: string, remarks?: string) => http<void>(`/acad/maintenance/${enc(code)}/status`, { method: 'POST', body: { status, remarks } }),

  folders: () => http<Folder[]>('/acad/resources/folders'),
  createFolder: (b: { name: string; subjectId?: number | null; departmentCode?: string | null }) => http<{ id: number }>('/acad/resources/folders', { method: 'POST', body: b }),
  files: (folderId?: number) => http<ResourceFile[]>(`/acad/resources/files${query({ folderId })}`),
  uploadFile: (form: FormData) => upload<{ id: string }>('/acad/resources/files', form),
  deleteFile: (id: string) => http<void>(`/acad/resources/files/${enc(id)}`, { method: 'DELETE' }),
  downloadResource: (f: ResourceFile) => downloadFile(`/acad/resources/files/${enc(f.id)}/download`, f.fileName),

  notices: (category?: string, includeArchived?: boolean) => http<Notice[]>(`/acad/notices${query({ category, includeArchived: includeArchived || undefined })}`),
  saveNotice: (id: string | null, b: NoticeInput) => http<{ id: string }>(id ? `/acad/notices/${enc(id)}` : '/acad/notices', { method: id ? 'PUT' : 'POST', body: b }),
  archiveNotice: (id: string) => http<void>(`/acad/notices/${enc(id)}/archive`, { method: 'POST' }),

  exams: () => http<Exam[]>('/acad/exams'),
  createExam: (b: { name: string; kind: string; date: string; startTime: string; endTime: string; divisionIds: number[]; roomIds: number[] }) =>
    http<{ id: number }>('/acad/exams', { method: 'POST', body: b }),
  exam: (id: number) => http<ExamDetail>(`/acad/exams/${id}`),
  seatExam: (id: number) => http<{ seated: number; roomsUsed: number; roomsWithoutInvigilator: number }>(`/acad/exams/${id}/seating`, { method: 'POST' }),
  examAction: (id: number, action: 'publish' | 'cancel') => http<void>(`/acad/exams/${id}/${action}`, { method: 'POST' }),
  myExams: () => http<MyExam[]>('/acad/my/exams'),

  analytics: (from?: string, to?: string) => http<Analytics>(`/acad/analytics${query({ from, to })}`),
  exportAnalytics: (format: 'csv' | 'xlsx', from?: string, to?: string) => downloadFile(`/acad/analytics/export${query({ format, from, to })}`, `smartclass-analytics.${format}`),

  prefs: () => http<NotificationPrefs>('/acad/notification-preferences'),
  savePrefs: (b: NotificationPrefs) => http<void>('/acad/notification-preferences', { method: 'PUT', body: b }),

  reportMessage: (messageId: string, reason: string) => http<void>(`/acad/chat/messages/${enc(messageId)}/report`, { method: 'POST', body: { reason } }),
  reports: (status?: string) => http<ModerationReport[]>(`/acad/moderation/reports${query({ status })}`),
  moderate: (id: number, action: 'hide' | 'dismiss') => http<void>(`/acad/moderation/reports/${id}/${action}`, { method: 'POST' }),

  assistantStatus: () => http<{ enabled: boolean; reason?: string; model?: string }>('/acad/assistant/status'),
  ask: (question: string) => http<{ answer: string }>('/acad/assistant/ask', { method: 'POST', body: { question } }),
}

export const DAY_NAMES = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

/** Today in college time (Asia/Kolkata) as yyyy-MM-dd. */
export function todayYmd() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
}
