# NMITD Smart Class: implementation report (phases P0–P9)

Date: 20 Dec 2026. Scope: "NMITD_SmartClass_UI_Layouts_Workflow_Phases.pdf" and the "Complete Missing Features Implementation" brief.

The work extends the existing system:

- React 19 + TypeScript frontend.
- ASP.NET Core .NET 10 backend.
- SQL Server LocalDB.
- LiveKit 1.13.11.

No existing table, procedure, route, account, chat feature, Tasks, Notes or My Day was removed. No new framework, language, paid service or new package dependency was added.

## 1. Gap analysis

| Area (PDF phase) | Before | Now |
|---|---|---|
| Roles (P0) | SuperAdmin, Admin, DepartmentHead, Employee | Admin is shown as **College Admin** and DepartmentHead as **HOD**. Added **Dept. Coordinator, Faculty, Student, Maintenance, IT Admin**, 19 new ACADEMIC permissions and the role matrix |
| Master data (P1) | Departments and employees only | Academic years, terms, courses, divisions, subjects (with a required facility), faculty–subject assignments, rooms with facilities, periods and breaks, working days, holidays, faculty unavailability, and a student CSV import with a dry run |
| Timetable (P2) | none | Versioned timetables (draft → submitted → approved/published → superseded), a grid editor with live conflict checks, approval workflow, and class, faculty and room views. **Auto-allocation**: a greedy heuristic that respects faculty and room clashes, breaks, holidays, unavailability, capacity, facilities and daily load, and reports each lecture it could not place with a reason |
| Room booking (P3) | none | Search for free rooms by date, period, capacity and facility. Booking is safe under concurrency (serializable transaction with locks; a race test gave exactly one winner). Special rooms need approval. Cancel and reschedule. "No room free" offers an online class instead |
| Online classes via chat (P4) | Meetings existed | Faculty create an online class for a division. This creates a class meeting with only that class as participants, and posts an **invitation card** in the class group chat. The card carries no code, link or token; its live state comes from the server, with a Join button for enrolled students. The link expires 30 minutes after the class ends and can be revoked. Students of other classes get 404 |
| Class channels (P4) | Group chats existed | One group chat per division ("Class: BMS FY-A") is created automatically and kept in step with the roster: students are members, faculty teaching the class are admins |
| Substitution (P5) | none | Leave → ranked substitutes (subject expertise, free period, workload, department) → accept or decline → HOD approves. Students' timetables show the substitute |
| Lecture tracking (P5) | none | Mark completed, cancelled or rescheduled with a remark. Future lectures cannot be marked completed. Entries lock after 7 days |
| Meetings (P6) | Co-host, waiting room, recording, minutes and whiteboard already present | Reused as they are, with no duplicate built |
| Notifications (P6) | In-app bell plus SignalR | New types (timetable, room change, booking, substitution, lecture, maintenance, notice, class invite, moderation). Per-user preferences and quiet hours, with urgent notifications always delivered. A delivery summary |
| Maintenance (P7) | none | Ticket with an optional photo (file signature checked) → assign → in progress → resolved, with full history. High-priority tickets notify urgently |
| Resources (P7) | none | Folders and files visible to all, a department or a division. Uploads up to 25 MB, extension allow-list plus signature check, soft delete |
| Notice board (P7) | none | Notices to all, a department or a division. Emergency notices are urgent. Archive |
| Exams (P7) | none | Exams with rooms, automatic alternating-class seating, invigilators chosen from free staff, and publishing that blocks the rooms. Students see their own seat |
| Analytics (P8) | Meeting reports | Lecture completion, faculty workload, room utilisation, online classes and substitutions, with CSV and Excel export (CSV guarded against formula injection) |
| Moderation (P8) | Group-chat admin tools | **Report message** in group chats only (never one-to-one chats) and a moderator queue with hide or dismiss. HODs and department admins still cannot read private chats |
| AI assistant (P8) | Meeting AI docs only | Optional and **off by default**. A local Ollama model answers from facts gathered by fixed read-only queries; the model never runs SQL |
| Security, backups (P9) | Existing auth, CSRF, audit and rate limits | Backup script with verification, a restore guide, a tested V038 rollback script, and a free self-hosted services guide |

## 2. Database changes

A single additive migration, `database/migrations/V038__smartclass_academic.sql`, is applied and recorded in `dbo.SchemaMigrations`:

- New schema `acad` with 31 tables.
- New table `chat.TRN_ChatMessageReport`.
- New column `org.Employees.PersonType` (`STAFF` default for every existing row, or `STUDENT`).
- Five new roles and 19 permissions; two role display names changed.
- The chat message Kind CHECK is widened to add `INVITE`. The notification Type CHECK is widened with 9 types. All existing values are kept.

Rollback: `database/rollback/V038__smartclass_academic.rollback.sql`. It was dry-run inside a rolled-back transaction and ran with no errors.

## 3. Files

**New, backend:** `Academic/AcademicCore.cs`, `AcademicMasterEndpoints.cs`, `TimetableEndpoints.cs`, `ClassOpsEndpoints.cs`, `CampusEndpoints.cs`.

**Modified, backend:**

- `Program.cs`: maps the 4 endpoint groups.
- `Employees/EmployeeEndpoints.cs`: optional `?staff=true` on `/employees/lookup`; backward compatible.

**New, frontend:**

- `api/academic.ts`
- `pages/academic/`: `shared.tsx`, `MyTimetablePage.tsx`, `TimetableBuilderPage.tsx`, `RoomsPage.tsx`, `OnlineClassDialog.tsx`, `OpsPages.tsx`, `CampusPages.tsx`, `AcademicSetupPage.tsx`

**Modified, frontend:**

- `App.tsx`: 12 routes.
- `layouts/navigation.ts`: Academics and Campus sections, shown by permission.
- `api/chat.ts`: `INVITE` message kind.
- `pages/chat/ConversationView.tsx`: invitation card and Report action.
- `pages/chat/chatUtils.ts`, `pages/chat/MessageAlerts.tsx`: invitation previews.

**New, other:**

- `database/migrations/V038__smartclass_academic.sql`
- `database/rollback/V038__smartclass_academic.rollback.sql`
- `scripts/backup/backup-smartclass.ps1`
- `documentation/SMARTCLASS_BACKUP_AND_RESTORE.md`
- `documentation/SMARTCLASS_FREE_SERVICES.md`
- this report

## 4. Dependencies

None added. The Excel export is written by a small built-in writer. coturn (BSD-3), Ollama (MIT) and ntfy (Apache-2.0) are optional self-hosted services, documented but not required.

## 5. Build and test results (20 Dec 2026)

- Backend `dotnet build -c Release`: 0 warnings, 0 errors.
- Frontend `tsc -b`: clean. `npm run build`: succeeds.
- End-to-end API test against the running server: **44 of 44 checks passed**. Covered: master data, student import, class channel, auto-allocation (20 of 20 lectures placed, no conflicts), approval, conflict blocking, student day and week views, booking race and approval, holiday refusal, online class invite / join / outsider 404 / revoke, substitution flow, lecture marking rules, maintenance lifecycle and fake-photo refusal, division-only resources, notices, exam seating, preferences, analytics plus CSV and Excel export, student 403s, assistant off, notification delivery.
- Backup script: database backed up and verified with `RESTORE VERIFYONLY`, and files zipped.
- Rollback script: dry run passed.

## 6. Known limits and remaining work

- **No click-through browser test** of the new pages has been done yet. Types and builds pass, and every API behind the pages is tested.
- Enrolled students join online classes directly; the waiting room is not used for the class roster. Anyone not enrolled cannot join.
- Phone push through ntfy is not integrated. Notifications are in-app and live, and the existing browser and Android chat notifications are unchanged.
- Academic uploads get extension and file-signature checks, but no antivirus scan. ClamAV is not installed; the existing Windows Defender scan covers chat files only.
- "Notification delivery" is a summary built from the notifications table, not a per-channel delivery log.
- Chat is not end-to-end encrypted and makes no such claim.
- Auto-allocation is a fast greedy heuristic, not an optimal solver. Lectures it cannot place are listed with suggestions.

## 7. Start

```powershell
cd D:\NMITD_PROJECT
.\start-smartclass.ps1        # LocalDB, LiveKit, API (https://localhost:7180) and the web app (http://localhost:5173)
```

The College Admin signs in with `admin@nmitd.com`. Open **Academics → Academic setup** and enter, in order:

1. Terms
2. Classes
3. Subjects
4. Assignments
5. Rooms
6. Periods
7. Holidays
8. Import students

Then build or auto-allocate the timetable, submit it, and approve it as HOD.
