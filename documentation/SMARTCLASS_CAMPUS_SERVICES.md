# NMITD Smart Class: campus services (migration V039)

Five modules added on top of the existing SmartClass academic module (V038). They use the existing React + TypeScript frontend, the ASP.NET Core (.NET 10) API and SQL Server LocalDB. No paid services and no new npm or NuGet packages were added.

| Module | Page | Who uses it |
|---|---|---|
| Attendance | `/academic/attendance` | Faculty mark attendance; HOD and coordinators see reports; students see their own attendance and check in with a code |
| Marks & Results | `/academic/results` | Faculty create assessments and enter marks; students see their report card |
| Visitors & Gate Pass | `/academic/visitors` | Staff invite visitors and approve walk-ins; the Security role runs the gate desk |
| Events & Venues | `/academic/events` | Staff request events; the HOD of the department approves; everyone sees the calendar and gallery |
| Placements | `/academic/placements` | Students apply; the Placement Officer runs drives; HODs see the drives (read-only) |

## 1. Attendance
- Attendance is marked per lecture from the published timetable: Present, Absent, Late or Excused, with a "rest present" shortcut.
- A faculty member can mark only their own lectures, up to 7 days back. Future dates are refused. Saving the sheet also records the lecture as taken.
- **Code check-in:** the faculty member opens a check-in window of 1 to 60 minutes. The screen shows a 6-character code that changes every 30 seconds (HMAC-SHA256 of a random secret). Students in that division type the code on their Attendance page. A student who checks in more than 15 minutes after the start is marked Late. Wrong guesses are limited to 10 per 10 minutes.
  - This is a typed code, not a QR scan. Adding QR scanning would need a new library, so it was left out.
- **Threshold:** 75% by default (`acad.Settings`, key `ATTENDANCE_MIN_PERCENT`).
  - A student marked absent who is below the threshold is notified automatically, at most once in 7 days and only after 4 lectures.
  - The "Below minimum" tab lists defaulters and can send alerts on demand.
- Exports: CSV and Excel.

## 2. Marks & Results
- **Assessment types:** unit test, assignment, practical, internal, mid-term, semester and other. Each has a maximum mark.
- **Marks:** entered per student, from 0 up to the maximum, with up to 2 decimals. A student can be marked absent, which counts as 0.
- **Publishing:**
  - Publishing needs a mark for every student.
  - Students are notified when results are published.
  - A mark changed after publishing is written to the audit log as a privileged action.
- **Result calculation:**
  - Subject percentage = marks obtained ÷ maximum marks over published assessments.
  - Grades: O ≥ 90, A+ ≥ 80, A ≥ 70, B+ ≥ 60, B ≥ 50, C ≥ 45, P ≥ pass mark (40%, setting `PASS_PERCENT`), otherwise F.
  - A subject graded F counts as a backlog.
  - The class rank uses the overall percentage.
- **Report card:** the student's report card can be printed or saved as PDF from the browser. It is a system-generated statement, **not** an official university mark sheet.

## 3. Visitors & Gate Pass
- **Invite:** staff invite a visitor; the pass is approved straight away.
- **Walk-in:** the gate desk registers a walk-in visitor; the host is notified and approves or rejects the visit.
- **Check-in:** the gate desk finds the pass by its code (VP + 6 characters) and checks the visitor in, and the host gets an urgent "has arrived" notification. The desk also checks the visitor out.
- **Rules:**
  - Visits can be booked from today up to 60 days ahead.
  - Students cannot register visitors.
  - Only the last 4 characters of the visitor's ID proof are stored.
- The printable pass is opened from the browser.
- The desk needs the **Security** role (permission `visitors.desk`).

## 4. Events & Venues
- **Request:** staff request an event with venue, date and time, audience (college, department or invited), expected attendance and budget. Capacity and room clashes are checked when the request is made.
- **Approval:** the HOD of the organiser's department, or an administrator, approves the request.
  - Approval books the room through the same double-booking guard as Rooms & Booking, so an event can never clash with a lecture or another booking.
  - Cancelling an approved event releases its booking.
- **Visibility:** approved events appear on the month calendar for their audience. Unapproved events are visible only to the organiser and approvers.
- **After approval:**
  - Checklist tasks can be assigned to staff; the assignee can tick them off.
  - Photos (images up to 8 MB, at most 100 per event) form the gallery.
  - The organiser marks the event completed once its date has passed and can add a short report.

## 5. Placements
- **Set-up:**
  - The Placement Officer adds companies and creates drives as drafts.
  - A drive records the role, full-time or internship, package or stipend, location, apply-by date, rounds and eligibility.
  - Eligibility covers courses and year, minimum % and maximum backlogs.
- **Opening a drive:** every eligible student is notified.
  - Students see why they are not eligible, for example "Needs 60% — you have 30%".
  - The percentage and backlogs come from **published** results (module 2).
- **Applying:**
  - Students need a résumé first: PDF only, up to 5 MB, stored privately.
  - A student can withdraw an application, and can apply again after withdrawing while the drive is open.
- **Selection:**
  - The officer shortlists students, moves them through rounds or rejects them, in bulk.
  - The officer selects students with an offer amount and downloads résumés and the applicant list (CSV or Excel).
- **Offers:** students accept or decline offers. After accepting one full-time offer a student cannot apply to further full-time drives; internships are not affected.
- **Statistics:** students placed, offers, and highest, average and median package, broken down by company and by course. Statistics are for staff only.

## Roles and permissions
V039 adds two roles. Assign them in **Employee Management**.

| Role | Purpose |
|---|---|
| **Security / Gate Desk** (`Security`) | Gate desk for visitors |
| **Training & Placement Officer** (`PlacementOfficer`) | Placements, companies and statistics |

V039 adds 11 permissions (module ACADEMIC). Administrators have all of them.

| Permission | Granted to |
|---|---|
| `attendance.mark` | Faculty, coordinators, HOD |
| `attendance.view.all` | Coordinators, HOD |
| `marks.enter` | Faculty, coordinators, HOD |
| `results.view.all` | Coordinators, HOD |
| `visitors.invite` | All staff |
| `visitors.desk` | Security |
| `events.request` | Staff |
| `events.approve` | HOD |
| `placements.apply` | Students |
| `placements.manage` | Placement Officer |
| `placements.view` | HOD, coordinators |

Menu items now accept "any of" permissions (`a|b`). The frontend `can()` helper treats `|` as "or". No existing permission name contains `|`, so existing checks behave as before.

## Database
- **Migration:** `database/migrations/V039__smartclass_campus_services.sql`. It is additive: it creates 16 new tables in schema `acad`, adds two roles, 11 permissions and their grants, and widens the notification type check with ATTENDANCE, RESULT, VISITOR, EVENT and PLACEMENT. No existing table, row or relationship is changed or removed.
- **Rollback:** `database/rollback/V039__smartclass_campus_services.rollback.sql` drops only the V039 objects and removes their data. Take a backup first with `scripts/backup/backup-smartclass.ps1`.
  - The rollback was tested inside a transaction that was then rolled back: 16 tables were dropped, the V039 migration record and permissions were removed, and the database was unchanged afterwards.
- **Files:** uploaded photos and résumés are stored under the existing `data/academic` folder, which the backup script already includes.

## Code
**Backend** (`backend/src/NMITD.SmartClass.Api/Academic/`):
- `AttendanceResultsEndpoints.cs`
- `VisitorEventEndpoints.cs`
- `PlacementEndpoints.cs`
- Small additions to `AcademicCore.cs`, `ClassOpsEndpoints.cs` (the room-clash check is now shared) and `CampusEndpoints.cs`
- Three lines in `Program.cs`

**Frontend:**
- `src/api/services.ts`
- `src/pages/academic/AttendancePage.tsx`
- `ResultsPage.tsx`
- `VisitorsPage.tsx`
- `EventsPage.tsx`
- `PlacementsPage.tsx`
- Routes in `App.tsx` and menu items in `layouts/navigation.ts`

## Testing done
- **API:** an end-to-end script ran 62 checks against the running API covering all five modules, including permission refusals, clashes, eligibility and file validation. Result: **62/62 passed**.
- **Builds:** the backend Release build has 0 warnings and 0 errors; `tsc -b` and `npm run build` pass.
- **Not done:** the pages have not been tried in a browser. Click through each page once before relying on it.

## Not included
- QR-code scanning (typed rotating code instead)
- Fee or payment collection
- Official university mark sheets
- SMS or WhatsApp alerts (notifications are in-app and browser only)
