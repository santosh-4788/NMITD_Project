-- V039 (20 Dec 2026): NMITD SmartClass campus services (additive only; no existing table or row is removed).
--   Attendance: per-student, per-lecture records (faculty sheet or code check-in), check-in sessions with a rotating code.
--   Marks and results: assessments per class and subject, marks per student (results and grades are computed).
--   Visitor gate pass: staff invitations and gate-desk requests, host approval, check-in / check-out.
--   Events: requests with room, budget and audience, HOD approval (books the room), checklist, photos, post-event report.
--   Placements: companies, drives with eligibility and rounds, student applications with history, offers, career profiles.
--   Settings: acad.Settings (key/value), seeded with the attendance threshold (75 %).
--   Roles: Security (gate desk) and PlacementOfficer (training and placement officer). New permissions per role.
SET XACT_ABORT ON;
BEGIN TRANSACTION;

CREATE TABLE acad.Settings (
    SettingKey VARCHAR(50)   NOT NULL PRIMARY KEY,
    Value      NVARCHAR(200) NOT NULL);
INSERT acad.Settings (SettingKey, Value) VALUES ('ATTENDANCE_MIN_PERCENT', N'75'), ('PASS_PERCENT', N'40'), ('CHECKIN_LATE_MINUTES', N'15');

-- ---- Attendance ----------------------------------------------------------------------------------------------------
CREATE TABLE acad.AttendanceRecords (
    AttendanceId   BIGINT IDENTITY PRIMARY KEY,
    LectureDate    DATE         NOT NULL,
    TimeSlotId     INT          NOT NULL REFERENCES acad.TimeSlots (TimeSlotId),
    DivisionId     INT          NOT NULL REFERENCES acad.Divisions (DivisionId),
    SubjectId      INT          NOT NULL REFERENCES acad.Subjects (SubjectId),
    StudentId      INT          NOT NULL REFERENCES acad.Students (StudentId),
    Status         VARCHAR(8)   NOT NULL CHECK (Status IN ('PRESENT', 'ABSENT', 'LATE', 'EXCUSED')),
    Source         VARCHAR(8)   NOT NULL DEFAULT ('FACULTY') CHECK (Source IN ('FACULTY', 'CHECKIN')),
    MarkedByUserId BIGINT       NOT NULL,
    MarkedUtc      DATETIME2(3) NOT NULL DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT UQ_AttendanceRecords UNIQUE (LectureDate, TimeSlotId, StudentId));
CREATE INDEX IX_AttendanceRecords_Division ON acad.AttendanceRecords (DivisionId, LectureDate) INCLUDE (SubjectId, StudentId, Status);
CREATE INDEX IX_AttendanceRecords_Student ON acad.AttendanceRecords (StudentId, LectureDate) INCLUDE (SubjectId, Status);

-- The code shown in class is derived from Secret and the current 30-second window; the secret never leaves the server.
CREATE TABLE acad.AttendanceCheckins (
    CheckinId          INT IDENTITY PRIMARY KEY,
    LectureDate        DATE           NOT NULL,
    TimeSlotId         INT            NOT NULL REFERENCES acad.TimeSlots (TimeSlotId),
    DivisionId         INT            NOT NULL REFERENCES acad.Divisions (DivisionId),
    SubjectId          INT            NOT NULL REFERENCES acad.Subjects (SubjectId),
    OpenedByEmployeeId BIGINT         NOT NULL REFERENCES org.Employees (EmployeeId),
    Secret             VARBINARY(32)  NOT NULL,
    OpenedUtc          DATETIME2(3)   NOT NULL DEFAULT (SYSUTCDATETIME()),
    ClosesUtc          DATETIME2(3)   NOT NULL,
    CONSTRAINT UQ_AttendanceCheckins UNIQUE (LectureDate, TimeSlotId, DivisionId));

-- ---- Marks and results ---------------------------------------------------------------------------------------------
CREATE TABLE acad.Assessments (
    AssessmentId    INT IDENTITY PRIMARY KEY,
    PublicId        UNIQUEIDENTIFIER NOT NULL DEFAULT (NEWSEQUENTIALID()) CONSTRAINT UQ_Assessments_PublicId UNIQUE,
    TermId          INT            NOT NULL REFERENCES acad.Terms (TermId),
    DivisionId      INT            NOT NULL REFERENCES acad.Divisions (DivisionId),
    SubjectId       INT            NOT NULL REFERENCES acad.Subjects (SubjectId),
    Name            NVARCHAR(150)  NOT NULL,
    Kind            VARCHAR(12)    NOT NULL CHECK (Kind IN ('UNIT_TEST', 'ASSIGNMENT', 'PRACTICAL', 'INTERNAL', 'MIDTERM', 'SEMESTER', 'OTHER')),
    MaxMarks        DECIMAL(6, 2)  NOT NULL CHECK (MaxMarks > 0),
    AssessmentDate  DATE           NULL,
    ExamId          INT            NULL REFERENCES acad.Exams (ExamId),
    Status          VARCHAR(10)    NOT NULL DEFAULT ('DRAFT') CHECK (Status IN ('DRAFT', 'PUBLISHED')),
    CreatedByUserId BIGINT         NOT NULL,
    CreatedUtc      DATETIME2(3)   NOT NULL DEFAULT (SYSUTCDATETIME()),
    PublishedUtc    DATETIME2(3)   NULL);
CREATE INDEX IX_Assessments_Division ON acad.Assessments (DivisionId, TermId, SubjectId);

CREATE TABLE acad.Marks (
    AssessmentId    INT            NOT NULL REFERENCES acad.Assessments (AssessmentId) ON DELETE CASCADE,
    StudentId       INT            NOT NULL REFERENCES acad.Students (StudentId),
    Marks           DECIMAL(6, 2)  NULL CHECK (Marks >= 0),
    IsAbsent        BIT            NOT NULL DEFAULT (0),
    Remark          NVARCHAR(200)  NULL,
    EnteredByUserId BIGINT         NOT NULL,
    EnteredUtc      DATETIME2(3)   NOT NULL DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT PK_Marks PRIMARY KEY (AssessmentId, StudentId));
CREATE INDEX IX_Marks_Student ON acad.Marks (StudentId);

-- ---- Visitor gate pass ---------------------------------------------------------------------------------------------
CREATE TABLE acad.VisitorPasses (
    PassId           INT IDENTITY PRIMARY KEY,
    PublicId         UNIQUEIDENTIFIER NOT NULL DEFAULT (NEWSEQUENTIALID()) CONSTRAINT UQ_VisitorPasses_PublicId UNIQUE,
    PassCode         VARCHAR(12)    NOT NULL CONSTRAINT UQ_VisitorPasses_Code UNIQUE,
    VisitorName      NVARCHAR(150)  NOT NULL,
    Mobile           VARCHAR(20)    NOT NULL,
    Organisation     NVARCHAR(150)  NULL,
    Purpose          NVARCHAR(300)  NOT NULL,
    PeopleCount      INT            NOT NULL DEFAULT (1) CHECK (PeopleCount BETWEEN 1 AND 50),
    IdProofType      VARCHAR(20)    NULL,
    IdProofLast4     VARCHAR(4)     NULL,      -- only the last four characters are kept, never the full ID number
    VehicleNo        NVARCHAR(20)   NULL,
    HostEmployeeId   BIGINT         NOT NULL REFERENCES org.Employees (EmployeeId),
    VisitDate        DATE           NOT NULL,
    ExpectedTime     TIME(0)        NULL,
    Source           VARCHAR(8)     NOT NULL CHECK (Source IN ('INVITE', 'DESK')),
    Status           VARCHAR(12)    NOT NULL CHECK (Status IN ('REQUESTED', 'APPROVED', 'REJECTED', 'CHECKED_IN', 'CHECKED_OUT', 'CANCELLED')),
    CreatedByUserId  BIGINT         NOT NULL,
    CreatedUtc       DATETIME2(3)   NOT NULL DEFAULT (SYSUTCDATETIME()),
    DecisionByUserId BIGINT         NULL,
    DecisionUtc      DATETIME2(3)   NULL,
    DecisionComment  NVARCHAR(300)  NULL,
    BadgeNo          NVARCHAR(20)   NULL,
    CheckInUtc       DATETIME2(3)   NULL,
    CheckInByUserId  BIGINT         NULL,
    CheckOutUtc      DATETIME2(3)   NULL,
    CheckOutByUserId BIGINT         NULL);
CREATE INDEX IX_VisitorPasses_Date ON acad.VisitorPasses (VisitDate, Status);
CREATE INDEX IX_VisitorPasses_Host ON acad.VisitorPasses (HostEmployeeId, VisitDate);

-- ---- Events --------------------------------------------------------------------------------------------------------
CREATE TABLE acad.Events (
    EventId             INT IDENTITY PRIMARY KEY,
    PublicId            UNIQUEIDENTIFIER NOT NULL DEFAULT (NEWSEQUENTIALID()) CONSTRAINT UQ_Events_PublicId UNIQUE,
    Title               NVARCHAR(200)  NOT NULL,
    Description         NVARCHAR(2000) NULL,
    Category            VARCHAR(14)    NOT NULL CHECK (Category IN ('CULTURAL', 'TECHNICAL', 'SEMINAR', 'WORKSHOP', 'SPORTS', 'GUEST_LECTURE', 'MEETING', 'OTHER')),
    DepartmentId        BIGINT         NOT NULL REFERENCES org.Departments (DepartmentId),
    OrganiserEmployeeId BIGINT         NOT NULL REFERENCES org.Employees (EmployeeId),
    RoomId              INT            NULL REFERENCES acad.Rooms (RoomId),
    Venue               NVARCHAR(150)  NULL,     -- free text when the event is not in a college room
    EventDate           DATE           NOT NULL,
    StartTime           TIME(0)        NOT NULL,
    EndTime             TIME(0)        NOT NULL,
    ExpectedAttendees   INT            NULL CHECK (ExpectedAttendees >= 0),
    Budget              DECIMAL(12, 2) NULL CHECK (Budget >= 0),
    Audience            VARCHAR(10)    NOT NULL DEFAULT ('COLLEGE') CHECK (Audience IN ('COLLEGE', 'DEPARTMENT', 'INVITED')),
    Status              VARCHAR(10)    NOT NULL CHECK (Status IN ('REQUESTED', 'APPROVED', 'REJECTED', 'CANCELLED', 'COMPLETED')),
    RoomBookingId       INT            NULL REFERENCES acad.RoomBookings (BookingId),
    DecisionByUserId    BIGINT         NULL,
    DecisionUtc         DATETIME2(3)   NULL,
    DecisionComment     NVARCHAR(500)  NULL,
    ActualAttendees     INT            NULL CHECK (ActualAttendees >= 0),
    ActualSpend         DECIMAL(12, 2) NULL CHECK (ActualSpend >= 0),
    ReportSummary       NVARCHAR(2000) NULL,
    CreatedByUserId     BIGINT         NOT NULL,
    CreatedUtc          DATETIME2(3)   NOT NULL DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT CK_Events_Times CHECK (EndTime > StartTime));
CREATE INDEX IX_Events_Date ON acad.Events (EventDate, Status);

CREATE TABLE acad.EventTasks (
    TaskId             INT IDENTITY PRIMARY KEY,
    EventId            INT           NOT NULL REFERENCES acad.Events (EventId) ON DELETE CASCADE,
    Title              NVARCHAR(200) NOT NULL,
    AssigneeEmployeeId BIGINT        NULL REFERENCES org.Employees (EmployeeId),
    DueDate            DATE          NULL,
    IsDone             BIT           NOT NULL DEFAULT (0),
    DoneUtc            DATETIME2(3)  NULL,
    CreatedUtc         DATETIME2(3)  NOT NULL DEFAULT (SYSUTCDATETIME()));

CREATE TABLE acad.EventPhotos (
    PhotoId          INT IDENTITY PRIMARY KEY,
    PublicId         UNIQUEIDENTIFIER NOT NULL DEFAULT (NEWSEQUENTIALID()) CONSTRAINT UQ_EventPhotos_PublicId UNIQUE,
    EventId          INT            NOT NULL REFERENCES acad.Events (EventId) ON DELETE CASCADE,
    FileName         NVARCHAR(200)  NOT NULL,
    StoredName       VARCHAR(100)   NOT NULL,
    ContentType      VARCHAR(100)   NOT NULL,
    SizeBytes        BIGINT         NOT NULL,
    Caption          NVARCHAR(200)  NULL,
    UploadedByUserId BIGINT         NOT NULL,
    UploadedUtc      DATETIME2(3)   NOT NULL DEFAULT (SYSUTCDATETIME()));

-- ---- Placements ----------------------------------------------------------------------------------------------------
CREATE TABLE acad.Companies (
    CompanyId    INT IDENTITY PRIMARY KEY,
    Name         NVARCHAR(150) NOT NULL CONSTRAINT UQ_Companies_Name UNIQUE,
    Industry     NVARCHAR(100) NULL,
    Website      NVARCHAR(200) NULL,
    ContactName  NVARCHAR(150) NULL,
    ContactEmail NVARCHAR(254) NULL,
    ContactPhone VARCHAR(20)   NULL,
    CreatedUtc   DATETIME2(3)  NOT NULL DEFAULT (SYSUTCDATETIME()));

CREATE TABLE acad.PlacementDrives (
    DriveId         INT IDENTITY PRIMARY KEY,
    PublicId        UNIQUEIDENTIFIER NOT NULL DEFAULT (NEWSEQUENTIALID()) CONSTRAINT UQ_PlacementDrives_PublicId UNIQUE,
    CompanyId       INT            NOT NULL REFERENCES acad.Companies (CompanyId),
    RoleTitle       NVARCHAR(150)  NOT NULL,
    Description     NVARCHAR(4000) NULL,
    JobType         VARCHAR(10)    NOT NULL DEFAULT ('FULL_TIME') CHECK (JobType IN ('FULL_TIME', 'INTERNSHIP')),
    CtcLpa          DECIMAL(6, 2)  NULL CHECK (CtcLpa >= 0),
    StipendPm       DECIMAL(10, 2) NULL CHECK (StipendPm >= 0),
    Location        NVARCHAR(150)  NULL,
    MinPercent      DECIMAL(5, 2)  NULL CHECK (MinPercent BETWEEN 0 AND 100),
    MaxBacklogs     INT            NULL CHECK (MaxBacklogs >= 0),
    ApplyByDate     DATE           NOT NULL,
    DriveDate       DATE           NULL,
    Status          VARCHAR(10)    NOT NULL DEFAULT ('DRAFT') CHECK (Status IN ('DRAFT', 'OPEN', 'CLOSED', 'COMPLETED', 'CANCELLED')),
    CreatedByUserId BIGINT         NOT NULL,
    CreatedUtc      DATETIME2(3)   NOT NULL DEFAULT (SYSUTCDATETIME()),
    PublishedUtc    DATETIME2(3)   NULL);

CREATE TABLE acad.DriveEligibility (
    DriveId     INT     NOT NULL REFERENCES acad.PlacementDrives (DriveId) ON DELETE CASCADE,
    CourseId    INT     NOT NULL REFERENCES acad.Courses (CourseId),
    YearOfStudy TINYINT NULL CHECK (YearOfStudy BETWEEN 1 AND 6),   -- NULL = any year of the course
    CONSTRAINT PK_DriveEligibility PRIMARY KEY (DriveId, CourseId));

CREATE TABLE acad.DriveRounds (
    RoundId   INT IDENTITY PRIMARY KEY,
    DriveId   INT           NOT NULL REFERENCES acad.PlacementDrives (DriveId) ON DELETE CASCADE,
    Seq       INT           NOT NULL CHECK (Seq BETWEEN 1 AND 20),
    Name      NVARCHAR(100) NOT NULL,
    RoundDate DATE          NULL,
    CONSTRAINT UQ_DriveRounds UNIQUE (DriveId, Seq));

CREATE TABLE acad.PlacementApplications (
    ApplicationId   INT IDENTITY PRIMARY KEY,
    PublicId        UNIQUEIDENTIFIER NOT NULL DEFAULT (NEWSEQUENTIALID()) CONSTRAINT UQ_PlacementApplications_PublicId UNIQUE,
    DriveId         INT            NOT NULL REFERENCES acad.PlacementDrives (DriveId),
    StudentId       INT            NOT NULL REFERENCES acad.Students (StudentId),
    Status          VARCHAR(14)    NOT NULL CHECK (Status IN ('APPLIED', 'SHORTLISTED', 'IN_PROCESS', 'SELECTED', 'REJECTED', 'WITHDRAWN', 'OFFER_ACCEPTED', 'OFFER_DECLINED')),
    CurrentRoundSeq INT            NULL,
    OfferCtcLpa     DECIMAL(6, 2)  NULL CHECK (OfferCtcLpa >= 0),
    Remarks         NVARCHAR(500)  NULL,
    AppliedUtc      DATETIME2(3)   NOT NULL DEFAULT (SYSUTCDATETIME()),
    UpdatedUtc      DATETIME2(3)   NOT NULL DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT UQ_PlacementApplications UNIQUE (DriveId, StudentId));

CREATE TABLE acad.PlacementApplicationHistory (
    HistoryId     INT IDENTITY PRIMARY KEY,
    ApplicationId INT           NOT NULL REFERENCES acad.PlacementApplications (ApplicationId) ON DELETE CASCADE,
    Status        VARCHAR(14)   NOT NULL,
    RoundSeq      INT           NULL,
    Remarks       NVARCHAR(500) NULL,
    ByUserId      BIGINT        NOT NULL,
    Utc           DATETIME2(3)  NOT NULL DEFAULT (SYSUTCDATETIME()));

CREATE TABLE acad.StudentCareerProfiles (
    StudentId         INT           NOT NULL PRIMARY KEY REFERENCES acad.Students (StudentId),
    Skills            NVARCHAR(500) NULL,
    LinkedinUrl       NVARCHAR(200) NULL,
    ResumeFileName    NVARCHAR(200) NULL,
    ResumeStoredName  VARCHAR(100)  NULL,
    ResumeUploadedUtc DATETIME2(3)  NULL,
    ModifiedUtc       DATETIME2(3)  NOT NULL DEFAULT (SYSUTCDATETIME()));

-- ---- Roles and permissions ---------------------------------------------------------------------------------------
INSERT auth.Roles (Code, Name, Description, IsSystem)
SELECT v.Code, v.Name, v.Descr, 1
FROM (VALUES ('Security',         N'Security / Gate Desk',             N'Registers walk-in visitors, checks visitor passes in and out.'),
             ('PlacementOfficer', N'Training & Placement Officer',     N'Companies, placement drives, applications, offers and placement statistics.')) v (Code, Name, Descr)
WHERE NOT EXISTS (SELECT 1 FROM auth.Roles r WHERE r.Code = v.Code);

INSERT auth.Permissions (Code, Module, Description)
SELECT v.Code, 'ACADEMIC', v.Descr
FROM (VALUES ('attendance.mark',     N'Take attendance for own lectures'),
             ('attendance.view.all', N'Attendance reports and defaulter lists for all classes'),
             ('marks.enter',         N'Create assessments and enter marks for own subjects'),
             ('results.view.all',    N'Results of all classes'),
             ('visitors.invite',     N'Pre-register visitors and approve visitors coming to meet me'),
             ('visitors.desk',       N'Gate desk: walk-in visitors, check-in and check-out'),
             ('events.request',      N'Request events and venues'),
             ('events.approve',      N'Approve events (books the venue)'),
             ('placements.apply',    N'View placement drives and apply'),
             ('placements.manage',   N'Manage companies, drives, applications and offers'),
             ('placements.view',     N'Placement statistics and applicant lists')) v (Code, Descr)
WHERE NOT EXISTS (SELECT 1 FROM auth.Permissions p WHERE p.Code = v.Code);

INSERT auth.RolePermissions (RoleId, PermissionId)
SELECT r.RoleId, p.PermissionId
FROM (VALUES
    ('DepartmentHead', 'attendance.mark'), ('DepartmentHead', 'attendance.view.all'), ('DepartmentHead', 'marks.enter'), ('DepartmentHead', 'results.view.all'),
    ('DepartmentHead', 'visitors.invite'), ('DepartmentHead', 'events.request'), ('DepartmentHead', 'events.approve'), ('DepartmentHead', 'placements.view'),
    ('DeptCoordinator', 'attendance.mark'), ('DeptCoordinator', 'attendance.view.all'), ('DeptCoordinator', 'marks.enter'), ('DeptCoordinator', 'results.view.all'),
    ('DeptCoordinator', 'visitors.invite'), ('DeptCoordinator', 'events.request'), ('DeptCoordinator', 'placements.view'),
    ('Faculty', 'attendance.mark'), ('Faculty', 'marks.enter'), ('Faculty', 'visitors.invite'), ('Faculty', 'events.request'),
    ('Employee', 'visitors.invite'), ('Employee', 'events.request'),
    ('Maintenance', 'visitors.invite'),
    ('Student', 'placements.apply'),
    ('Security', 'visitors.desk'),
    ('PlacementOfficer', 'placements.manage'), ('PlacementOfficer', 'placements.view'), ('PlacementOfficer', 'visitors.invite'), ('PlacementOfficer', 'events.request'),
    ('PlacementOfficer', 'academic.view')
) m (RoleCode, PermCode)
JOIN auth.Roles r ON r.Code = m.RoleCode
JOIN auth.Permissions p ON p.Code = m.PermCode
WHERE NOT EXISTS (SELECT 1 FROM auth.RolePermissions x WHERE x.RoleId = r.RoleId AND x.PermissionId = p.PermissionId);

-- Administrators keep every ACADEMIC permission (as in V038).
INSERT auth.RolePermissions (RoleId, PermissionId)
SELECT r.RoleId, p.PermissionId
FROM auth.Roles r JOIN auth.Permissions p ON p.Module = 'ACADEMIC'
WHERE r.Code IN ('SuperAdmin', 'Admin', 'ITAdmin')
  AND NOT EXISTS (SELECT 1 FROM auth.RolePermissions x WHERE x.RoleId = r.RoleId AND x.PermissionId = p.PermissionId);

-- New roles also get the everyday permissions they need.
INSERT auth.RolePermissions (RoleId, PermissionId)
SELECT r.RoleId, p.PermissionId
FROM (VALUES
    ('Security', 'dashboard.view'), ('Security', 'notifications.view'), ('Security', 'chat.use'),
    ('PlacementOfficer', 'dashboard.view'), ('PlacementOfficer', 'notifications.view'), ('PlacementOfficer', 'chat.use'), ('PlacementOfficer', 'chat.calls'),
    ('PlacementOfficer', 'chat.tasks'), ('PlacementOfficer', 'meetings.view.own'), ('PlacementOfficer', 'meetings.create'), ('PlacementOfficer', 'calendar.view')
) m (RoleCode, PermCode)
JOIN auth.Roles r ON r.Code = m.RoleCode
JOIN auth.Permissions p ON p.Code = m.PermCode
WHERE NOT EXISTS (SELECT 1 FROM auth.RolePermissions x WHERE x.RoleId = r.RoleId AND x.PermissionId = p.PermissionId);

-- Notification types used by the new modules (all existing types kept).
ALTER TABLE mtg.MeetingNotifications DROP CONSTRAINT CK_MeetingNotifications_Type;
ALTER TABLE mtg.MeetingNotifications ADD CONSTRAINT CK_MeetingNotifications_Type CHECK ([Type] IN (
    'INVITATION', 'REMINDER', 'RESCHEDULED', 'CANCELLED', 'STARTING_SOON', 'RECORDING_AVAILABLE', 'RECORDING_FAILED',
    'ADMIT_REQUEST', 'RESPONSE', 'MISSED_CALL', 'TASK_REMINDER', 'NOTE_REMINDER', 'CHAT_MENTION', 'GROUP_ADDED',
    'TASK_ASSIGNED', 'TASK_UPDATE', 'TASK_REVIEW', 'TASK_COMMENT', 'TASK_DUE', 'NOTE_SHARED',
    'TIMETABLE', 'ROOM_CHANGE', 'BOOKING', 'SUBSTITUTION', 'LECTURE', 'MAINTENANCE', 'NOTICE', 'CLASS_INVITE', 'MODERATION',
    'ATTENDANCE', 'RESULT', 'VISITOR', 'EVENT', 'PLACEMENT'));

INSERT app.AuditLog ([Utc], ActorType, [Action], EntityType, EntityId, Summary, NewValuesJson)
VALUES (SYSUTCDATETIME(), 'SYSTEM', 'SCHEMA_CHANGED', 'Schema', 'V039',
    N'Migration V039: attendance, marks and results, visitor gate pass, events, placements; roles Security and PlacementOfficer',
    N'{"schema":"acad","roles":["Security","PlacementOfficer"]}');

COMMIT TRANSACTION;
