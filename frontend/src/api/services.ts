import { API_BASE } from '../config'
import { downloadFile, upload } from './academic'
import { http } from './http'
import { query } from './types'

// SmartClass campus services: /api/v1/acad/* (backend Academic/AttendanceResultsEndpoints.cs, VisitorEventEndpoints.cs,
// PlacementEndpoints.cs; migration V039). Dates "yyyy-MM-dd", times "HH:mm", college local time.

export type AttendanceStatus = 'PRESENT' | 'ABSENT' | 'LATE' | 'EXCUSED'
export type AttendanceSheet = {
  date: string; timeSlotId: number; divisionId: number; division: string; subjectId: number; subjectCode: string; slot: string; startTime: string
  isSubstitution: boolean; canEdit: boolean; problem: string | null; checkinOpenUntil: string | null
  students: { studentId: number; rollNo: string; name: string; status: AttendanceStatus | null; source: 'FACULTY' | 'CHECKIN' | null }[]
}
export type CheckinCode = { open: false } | { open: true; code: string; secondsLeft: number; closesUtc: string; checkedIn: number }
export type AttCount = { attended: number; total: number; percent: number }
export type AttendanceSummary = {
  division: string; from: string; to: string; threshold: number; subjects: { subjectId: number; code: string; name: string }[]
  students: { studentId: number; rollNo: string; name: string; attended: number; total: number; percent: number; bySubject: Record<string, AttCount> }[]
}
export type Defaulters = { threshold: number; from: string; to: string; students: { studentId: number; rollNo: string; name: string; divisionId: number; division: string; attended: number; total: number; percent: number }[] }
export type MyAttendance = { student: false } | {
  student: true; threshold: number; from: string; to: string; subjects: { subjectId: number; code: string; name: string }[]
  overall: AttCount | null; bySubject: ({ subjectId: number } & AttCount)[] | null
  recent: { date: string; slot: string; subjectCode: string; subjectName: string; status: AttendanceStatus; source: string }[]
  openCheckins: { subjectCode: string; subjectName: string; slot: string; closesUtc: string; done: boolean }[]
}

export type Teaching = { divisionId: number; division: string; subjectId: number; subjectCode: string; subjectName: string; facultyName: string; mine: boolean }
export type AssessmentKind = 'UNIT_TEST' | 'ASSIGNMENT' | 'PRACTICAL' | 'INTERNAL' | 'MIDTERM' | 'SEMESTER' | 'OTHER'
export type Assessment = {
  id: string; divisionId: number; division: string; subjectId: number; subjectCode: string; subjectName: string; termId: number; name: string; kind: AssessmentKind
  maxMarks: number; date: string | null; status: 'DRAFT' | 'PUBLISHED'; publishedUtc: string | null; entered: number; students: number; average: number | null
}
export type AssessmentInput = { divisionId?: number; subjectId?: number; name: string; kind: AssessmentKind; maxMarks: number; date?: string | null }
export type MarksSheet = { id: string; name: string; status: string; maxMarks: number; canEdit: boolean; students: { studentId: number; rollNo: string; name: string; marks: number | null; absent: boolean; remark: string | null }[] }
export type SubjectResult = { obtained: number; max: number; percent: number; grade: string }
export type ClassResult = {
  division: string; termId: number; passPercent: number; classSize: number; subjects: { subjectId: number; code: string; name: string }[]
  students: { studentId: number; rollNo: string; name: string; subjects: Record<string, SubjectResult>; percent: number | null; grade: string | null; backlogs: number; rank: number | null }[]
}
export type MyResults = { student: false } | {
  student: true; term: string | null; classSize: number
  info: { name: string; rollNo: string; division: string; course: string }
  result: ClassResult | null
  assessments: { subjectId: number; name: string; kind: string; maxMarks: number; date: string | null; marks: number | null; absent: boolean; remark: string | null }[]
}

export type VisitorPass = {
  code: string; visitorName: string; mobile: string; organisation: string | null; purpose: string; peopleCount: number; idProofType: string | null; idProofLast4: string | null
  vehicleNo: string | null; hostId: string; hostName: string; hostDepartment: string | null; visitDate: string; expectedTime: string | null; source: 'INVITE' | 'DESK'
  status: 'REQUESTED' | 'APPROVED' | 'REJECTED' | 'CHECKED_IN' | 'CHECKED_OUT' | 'CANCELLED'; displayStatus: string; decisionComment: string | null; badgeNo: string | null
  checkInUtc: string | null; checkOutUtc: string | null; createdUtc: string
}
export type VisitorInput = {
  visitorName: string; mobile: string; organisation?: string; purpose: string; peopleCount?: number; idProofType?: string; idProofLast4?: string; vehicleNo?: string
  visitDate: string; expectedTime?: string; hostEmployeeId?: string
}

export type CampusEvent = {
  id: string; title: string; description: string | null; category: string; departmentCode: string; department: string; organiserId: string; organiser: string
  roomId: number | null; roomCode: string | null; roomName: string | null; venue: string | null; date: string; startTime: string; endTime: string
  expectedAttendees: number | null; budget: number | null; audience: 'COLLEGE' | 'DEPARTMENT' | 'INVITED'; status: 'REQUESTED' | 'APPROVED' | 'REJECTED' | 'CANCELLED' | 'COMPLETED'
  decisionComment: string | null; actualAttendees: number | null; actualSpend: number | null; reportSummary: string | null; createdUtc: string; tasks: number; tasksDone: number; photos: number
}
export type EventInput = {
  title: string; description?: string; category: string; roomId?: number | null; venue?: string; date: string; startTime: string; endTime: string
  expectedAttendees?: number | null; budget?: number | null; audience: string
}
export type EventDetail = {
  e: CampusEvent; canEdit: boolean; canApprove: boolean
  tasks: { id: number; title: string; assigneeId: string | null; assignee: string | null; dueDate: string | null; done: boolean }[]
  photos: { id: string; caption: string | null; fileName: string }[]
}

export type Company = { id: number; name: string; industry: string | null; website: string | null; contactName: string | null; contactEmail: string | null; contactPhone: string | null; drives: number }
export type ApplicationStatus = 'APPLIED' | 'SHORTLISTED' | 'IN_PROCESS' | 'SELECTED' | 'REJECTED' | 'WITHDRAWN' | 'OFFER_ACCEPTED' | 'OFFER_DECLINED'
export type Drive = {
  id: string; companyId: number; company: string; roleTitle: string; description: string | null; jobType: 'FULL_TIME' | 'INTERNSHIP'; ctcLpa: number | null; stipendPm: number | null
  location: string | null; minPercent: number | null; maxBacklogs: number | null; applyByDate: string; driveDate: string | null
  status: 'DRAFT' | 'OPEN' | 'CLOSED' | 'COMPLETED' | 'CANCELLED'; applicants: number; selected: number; courses: string | null
  student: { eligible: boolean; reasons: string[]; myStatus: ApplicationStatus | null } | null
}
export type DriveInput = {
  companyId: number; roleTitle: string; description?: string; jobType: string; ctcLpa?: number | null; stipendPm?: number | null; location?: string
  minPercent?: number | null; maxBacklogs?: number | null; applyByDate: string; driveDate?: string | null
  courses: { courseId: number; yearOfStudy: number | null }[]; rounds: { name: string; date?: string | null }[]
}
export type Applicant = {
  id: string; rollNo: string; name: string; division: string; email: string | null; status: ApplicationStatus; roundSeq: number | null; offerCtcLpa: number | null
  remarks: string | null; appliedUtc: string; hasResume: boolean; studentId: number; percent: number | null; backlogs: number
}
export type DriveDetail = {
  drive: Drive; courses: { courseId: number; courseCode: string; yearOfStudy: number | null }[]; rounds: { seq: number; name: string; date: string | null }[]
  applications?: Applicant[]; canManage?: boolean
  eligible?: boolean; reasons?: string[]
  application?: { id: string; status: ApplicationStatus; roundSeq: number | null; offerCtcLpa: number | null; remarks: string | null; appliedUtc: string } | null
}
export type MyPlacements = { student: false } | {
  student: true; percent: number | null; backlogs: number
  profile: { skills: string | null; linkedinUrl: string | null; resumeFileName: string | null; resumeUploadedUtc: string | null } | null
  applications: { id: string; driveId: string; company: string; roleTitle: string; jobType: string; status: ApplicationStatus; roundSeq: number | null; roundName: string | null
    offerCtcLpa: number | null; remarks: string | null; appliedUtc: string; updatedUtc: string }[]
}
export type PlacementStats = {
  totals: { drives: number; openDrives: number; companies: number; studentsApplied: number; applications: number; studentsPlaced: number; offers: number; highestLpa: number | null; averageLpa: number | null }
  medianLpa: number | null
  byCompany: { company: string; applications: number; selected: number; highestLpa: number | null }[]
  byCourse: { course: string; students: number; placed: number }[]
}

const enc = encodeURIComponent
type Lecture = { date: string; timeSlotId: number; divisionId: number }

export const svcApi = {
  sheet: (l: Lecture) => http<AttendanceSheet>(`/acad/attendance/sheet${query(l)}`),
  saveSheet: (l: Lecture, entries: { studentId: number; status: AttendanceStatus }[]) => http<{ saved: number; alerted: number }>('/acad/attendance/sheet', { method: 'PUT', body: { ...l, entries } }),
  openCheckin: (l: Lecture, minutes: number) => http<{ closesUtc: string }>('/acad/attendance/checkin/open', { method: 'POST', body: { ...l, minutes } }),
  closeCheckin: (l: Lecture) => http<void>('/acad/attendance/checkin/close', { method: 'POST', body: l }),
  checkinCode: (l: Lecture) => http<CheckinCode>(`/acad/attendance/checkin/code${query(l)}`),
  checkIn: (code: string) => http<{ subject: string; status: string }>('/acad/attendance/checkin', { method: 'POST', body: { code } }),
  attendanceSummary: (divisionId: number, from?: string, to?: string) => http<AttendanceSummary>(`/acad/attendance/summary${query({ divisionId, from, to })}`),
  defaulters: () => http<Defaulters>('/acad/attendance/defaulters'),
  sendAlerts: (divisionId: number) => http<{ sent: number }>('/acad/attendance/alerts', { method: 'POST', body: { divisionId } }),
  exportAttendance: (divisionId: number, format: 'csv' | 'xlsx', from?: string, to?: string) => downloadFile(`/acad/attendance/export${query({ divisionId, format, from, to })}`, `attendance.${format}`),
  myAttendance: () => http<MyAttendance>('/acad/my/attendance'),
  myTeaching: () => http<Teaching[]>('/acad/my/teaching'),

  assessments: (q: { divisionId?: number; subjectId?: number }) => http<Assessment[]>(`/acad/assessments${query(q)}`),
  saveAssessment: (id: string | null, b: AssessmentInput) => http<{ id: string }>(id ? `/acad/assessments/${enc(id)}` : '/acad/assessments', { method: id ? 'PUT' : 'POST', body: b }),
  deleteAssessment: (id: string) => http<void>(`/acad/assessments/${enc(id)}`, { method: 'DELETE' }),
  marks: (id: string) => http<MarksSheet>(`/acad/assessments/${enc(id)}/marks`),
  saveMarks: (id: string, entries: { studentId: number; marks: number | null; absent: boolean; remark?: string | null }[]) =>
    http<{ saved: number }>(`/acad/assessments/${enc(id)}/marks`, { method: 'PUT', body: { entries } }),
  publishAssessment: (id: string) => http<void>(`/acad/assessments/${enc(id)}/publish`, { method: 'POST' }),
  results: (divisionId: number, includeDraft?: boolean) => http<ClassResult>(`/acad/results${query({ divisionId, includeDraft: includeDraft || undefined })}`),
  exportResults: (divisionId: number, format: 'csv' | 'xlsx') => downloadFile(`/acad/results/export${query({ divisionId, format })}`, `results.${format}`),
  myResults: () => http<MyResults>('/acad/my/results'),

  visitors: (scope: 'mine' | 'desk', date?: string) => http<VisitorPass[]>(`/acad/visitors${query({ scope, date })}`),
  visitor: (code: string) => http<VisitorPass>(`/acad/visitors/${enc(code)}`),
  createVisitor: (b: VisitorInput) => http<{ code: string; status: string }>('/acad/visitors', { method: 'POST', body: b }),
  visitorAction: (code: string, action: 'approve' | 'reject' | 'checkout' | 'cancel', comment?: string) => http<void>(`/acad/visitors/${enc(code)}/${action}`, { method: 'POST', body: { comment } }),
  visitorCheckin: (code: string, badgeNo?: string) => http<void>(`/acad/visitors/${enc(code)}/checkin`, { method: 'POST', body: { badgeNo } }),

  events: (scope: 'calendar' | 'mine' | 'pending', from?: string, to?: string) => http<CampusEvent[]>(`/acad/events${query({ scope, from, to })}`),
  event: (id: string) => http<EventDetail>(`/acad/events/${enc(id)}`),
  saveEvent: (id: string | null, b: EventInput) => http<{ id: string }>(id ? `/acad/events/${enc(id)}` : '/acad/events', { method: id ? 'PUT' : 'POST', body: b }),
  eventAction: (id: string, action: 'approve' | 'reject' | 'cancel', comment?: string) => http<void>(`/acad/events/${enc(id)}/${action}`, { method: 'POST', body: { comment } }),
  completeEvent: (id: string, b: { actualAttendees?: number | null; actualSpend?: number | null; reportSummary?: string }) => http<void>(`/acad/events/${enc(id)}/complete`, { method: 'POST', body: b }),
  addEventTask: (id: string, b: { title: string; assigneeEmployeeId?: string | null; dueDate?: string | null }) => http<{ id: number }>(`/acad/events/${enc(id)}/tasks`, { method: 'POST', body: b }),
  toggleEventTask: (taskId: number) => http<void>(`/acad/events/tasks/${taskId}/toggle`, { method: 'POST' }),
  deleteEventTask: (taskId: number) => http<void>(`/acad/events/tasks/${taskId}`, { method: 'DELETE' }),
  uploadEventPhoto: (id: string, form: FormData) => upload<{ id: string }>(`/acad/events/${enc(id)}/photos`, form),
  deleteEventPhoto: (photoId: string) => http<void>(`/acad/events/photos/${enc(photoId)}`, { method: 'DELETE' }),
  eventPhotoUrl: (photoId: string) => `${API_BASE}/acad/events/photos/${enc(photoId)}`,
  gallery: () => http<{ id: string; title: string; date: string; category: string; photos: number; coverId: string | null }[]>('/acad/events/gallery'),

  companies: () => http<Company[]>('/acad/placements/companies'),
  saveCompany: (id: number | null, b: Omit<Company, 'id' | 'drives'>) => http<{ id: number }>(id ? `/acad/placements/companies/${id}` : '/acad/placements/companies', { method: id ? 'PUT' : 'POST', body: b }),
  drives: () => http<Drive[]>('/acad/placements/drives'),
  drive: (id: string) => http<DriveDetail>(`/acad/placements/drives/${enc(id)}`),
  saveDrive: (id: string | null, b: DriveInput) => http<{ id: string }>(id ? `/acad/placements/drives/${enc(id)}` : '/acad/placements/drives', { method: id ? 'PUT' : 'POST', body: b }),
  driveStatus: (id: string, status: 'OPEN' | 'CLOSED' | 'COMPLETED' | 'CANCELLED') => http<{ notified: number }>(`/acad/placements/drives/${enc(id)}/status`, { method: 'POST', body: { status } }),
  exportApplicants: (id: string, format: 'csv' | 'xlsx') => downloadFile(`/acad/placements/drives/${enc(id)}/export${query({ format })}`, `applicants.${format}`),
  apply: (id: string) => http<{ id: string }>(`/acad/placements/drives/${enc(id)}/apply`, { method: 'POST' }),
  withdraw: (id: string) => http<void>(`/acad/placements/drives/${enc(id)}/withdraw`, { method: 'POST' }),
  applicationStatus: (id: string, b: { status: string; roundSeq?: number | null; remarks?: string; offerCtcLpa?: number | null }) =>
    http<{ updated: number }>(`/acad/placements/applications/${enc(id)}/status`, { method: 'POST', body: b }),
  bulkStatus: (ids: string[], status: string, roundSeq?: number | null) => http<{ updated: number }>('/acad/placements/applications/bulk-status', { method: 'POST', body: { applicationIds: ids, status, roundSeq } }),
  respondOffer: (id: string, accept: boolean) => http<void>(`/acad/placements/applications/${enc(id)}/respond`, { method: 'POST', body: { accept } }),
  downloadResume: (applicationId: string, name: string) => downloadFile(`/acad/placements/applications/${enc(applicationId)}/resume`, name),
  myPlacements: () => http<MyPlacements>('/acad/placements/my'),
  saveProfile: (b: { skills?: string; linkedinUrl?: string }) => http<void>('/acad/placements/profile', { method: 'PUT', body: b }),
  uploadResume: (form: FormData) => upload<null>('/acad/placements/profile/resume', form),
  downloadMyResume: () => downloadFile('/acad/placements/profile/resume', 'resume.pdf'),
  placementStats: () => http<PlacementStats>('/acad/placements/stats'),
}
