-- V038 (20 Dec 2026): NMITD SmartClass academic modules (additive only; no existing table or row is removed).
--   Schema acad: academic years, terms, courses, divisions, subjects, subject-faculty assignments, students, rooms,
--   facilities, time slots, working days, holidays, faculty unavailability, timetables (versioned) and entries,
--   room bookings, online classes, lecture log, substitutions, maintenance tickets, resource library, notice board,
--   exams (rooms, seats, invigilators), notification preferences.
--   chat.TRN_ChatMessageReport: "Report message" moderation queue.
--   org.Employees.PersonType: STAFF (default, every existing row) or STUDENT, so students reuse sign-in, chat and meetings.
--   Roles: Admin is shown as "College Admin", DepartmentHead as "HOD"; new roles DeptCoordinator, Faculty, Student,
--   Maintenance, ITAdmin. New permissions are granted per the SmartClass role matrix.
SET XACT_ABORT ON;
BEGIN TRANSACTION;

IF SCHEMA_ID('acad') IS NULL EXEC (N'CREATE SCHEMA acad AUTHORIZATION dbo;');

IF COL_LENGTH('org.Employees', 'PersonType') IS NULL
    ALTER TABLE org.Employees ADD PersonType VARCHAR(10) NOT NULL CONSTRAINT DF_Employees_PersonType DEFAULT ('STAFF')
        CONSTRAINT CK_Employees_PersonType CHECK (PersonType IN ('STAFF', 'STUDENT'));

-- ---- Master data -------------------------------------------------------------------------------------------------
CREATE TABLE acad.AcademicYears (
    AcademicYearId INT IDENTITY PRIMARY KEY,
    Code           VARCHAR(20)   NOT NULL CONSTRAINT UQ_AcademicYears_Code UNIQUE,
    Name           NVARCHAR(100) NOT NULL,
    StartDate      DATE          NOT NULL,
    EndDate        DATE          NOT NULL,
    IsCurrent      BIT           NOT NULL DEFAULT (0),
    CONSTRAINT CK_AcademicYears_Dates CHECK (EndDate > StartDate));

CREATE TABLE acad.Terms (
    TermId         INT IDENTITY PRIMARY KEY,
    AcademicYearId INT           NOT NULL REFERENCES acad.AcademicYears (AcademicYearId),
    Code           VARCHAR(20)   NOT NULL,
    Name           NVARCHAR(100) NOT NULL,
    StartDate      DATE          NOT NULL,
    EndDate        DATE          NOT NULL,
    IsCurrent      BIT           NOT NULL DEFAULT (0),
    CONSTRAINT UQ_Terms UNIQUE (AcademicYearId, Code),
    CONSTRAINT CK_Terms_Dates CHECK (EndDate > StartDate));

CREATE TABLE acad.Courses (
    CourseId      INT IDENTITY PRIMARY KEY,
    DepartmentId  BIGINT        NOT NULL REFERENCES org.Departments (DepartmentId),
    Code          VARCHAR(20)   NOT NULL CONSTRAINT UQ_Courses_Code UNIQUE,
    Name          NVARCHAR(150) NOT NULL,
    DurationYears TINYINT       NOT NULL DEFAULT (3) CHECK (DurationYears BETWEEN 1 AND 6),
    IsActive      BIT           NOT NULL DEFAULT (1));

CREATE TABLE acad.Divisions (
    DivisionId     INT IDENTITY PRIMARY KEY,
    PublicId       UNIQUEIDENTIFIER NOT NULL DEFAULT (NEWSEQUENTIALID()) CONSTRAINT UQ_Divisions_PublicId UNIQUE,
    CourseId       INT           NOT NULL REFERENCES acad.Courses (CourseId),
    YearOfStudy    TINYINT       NOT NULL CHECK (YearOfStudy BETWEEN 1 AND 6),
    Code           NVARCHAR(10)  NOT NULL,
    Strength       INT           NOT NULL DEFAULT (0) CHECK (Strength >= 0),
    ConversationId BIGINT        NULL REFERENCES chat.TRN_ChatConversation (ConversationId),
    IsActive       BIT           NOT NULL DEFAULT (1),
    CONSTRAINT UQ_Divisions UNIQUE (CourseId, YearOfStudy, Code));

CREATE TABLE acad.Facilities (
    FacilityCode VARCHAR(20)   NOT NULL PRIMARY KEY,
    Name         NVARCHAR(100) NOT NULL);

CREATE TABLE acad.Subjects (
    SubjectId            INT IDENTITY PRIMARY KEY,
    CourseId             INT           NOT NULL REFERENCES acad.Courses (CourseId),
    YearOfStudy          TINYINT       NOT NULL CHECK (YearOfStudy BETWEEN 1 AND 6),
    Code                 VARCHAR(20)   NOT NULL CONSTRAINT UQ_Subjects_Code UNIQUE,
    Name                 NVARCHAR(150) NOT NULL,
    WeeklyHours          TINYINT       NOT NULL DEFAULT (3) CHECK (WeeklyHours BETWEEN 0 AND 20),
    RequiredFacilityCode VARCHAR(20)   NULL REFERENCES acad.Facilities (FacilityCode),
    IsActive             BIT           NOT NULL DEFAULT (1));

CREATE TABLE acad.SubjectAssignments (
    AssignmentId INT IDENTITY PRIMARY KEY,
    TermId       INT    NOT NULL REFERENCES acad.Terms (TermId),
    DivisionId   INT    NOT NULL REFERENCES acad.Divisions (DivisionId),
    SubjectId    INT    NOT NULL REFERENCES acad.Subjects (SubjectId),
    EmployeeId   BIGINT NOT NULL REFERENCES org.Employees (EmployeeId),
    CONSTRAINT UQ_SubjectAssignments UNIQUE (TermId, DivisionId, SubjectId));

CREATE TABLE acad.Students (
    StudentId   INT IDENTITY PRIMARY KEY,
    EmployeeId  BIGINT       NOT NULL REFERENCES org.Employees (EmployeeId) CONSTRAINT UQ_Students_Person UNIQUE,
    DivisionId  INT          NOT NULL REFERENCES acad.Divisions (DivisionId),
    RollNo      VARCHAR(20)  NOT NULL,
    EnrolledUtc DATETIME2(3) NOT NULL DEFAULT (SYSUTCDATETIME()),
    IsActive    BIT          NOT NULL DEFAULT (1),
    CONSTRAINT UQ_Students_Roll UNIQUE (DivisionId, RollNo));

CREATE TABLE acad.Rooms (
    RoomId           INT IDENTITY PRIMARY KEY,
    PublicId         UNIQUEIDENTIFIER NOT NULL DEFAULT (NEWSEQUENTIALID()) CONSTRAINT UQ_Rooms_PublicId UNIQUE,
    Code             VARCHAR(20)   NOT NULL CONSTRAINT UQ_Rooms_Code UNIQUE,
    Name             NVARCHAR(100) NOT NULL,
    RoomType         VARCHAR(20)   NOT NULL CHECK (RoomType IN ('CLASSROOM', 'LAB', 'HALL', 'SEMINAR')),
    Capacity         INT           NOT NULL CHECK (Capacity > 0),
    DepartmentId     BIGINT        NULL REFERENCES org.Departments (DepartmentId),
    RequiresApproval BIT           NOT NULL DEFAULT (0),
    Status           VARCHAR(20)   NOT NULL DEFAULT ('ACTIVE') CHECK (Status IN ('ACTIVE', 'MAINTENANCE', 'INACTIVE')),
    Floor            NVARCHAR(30)  NULL);

CREATE TABLE acad.RoomFacilities (
    RoomId       INT         NOT NULL REFERENCES acad.Rooms (RoomId),
    FacilityCode VARCHAR(20) NOT NULL REFERENCES acad.Facilities (FacilityCode),
    CONSTRAINT PK_RoomFacilities PRIMARY KEY (RoomId, FacilityCode));

CREATE TABLE acad.TimeSlots (
    TimeSlotId INT IDENTITY PRIMARY KEY,
    Label      NVARCHAR(30) NOT NULL,
    StartTime  TIME(0)      NOT NULL,
    EndTime    TIME(0)      NOT NULL,
    SortOrder  INT          NOT NULL,
    IsBreak    BIT          NOT NULL DEFAULT (0),
    CONSTRAINT UQ_TimeSlots_Start UNIQUE (StartTime),
    CONSTRAINT CK_TimeSlots CHECK (EndTime > StartTime));

CREATE TABLE acad.WorkingDays (
    DayOfWeek TINYINT NOT NULL PRIMARY KEY CHECK (DayOfWeek BETWEEN 1 AND 7)); -- 1 = Monday … 7 = Sunday

CREATE TABLE acad.Holidays (
    HolidayId    INT IDENTITY PRIMARY KEY,
    HolidayDate  DATE          NOT NULL,
    Name         NVARCHAR(150) NOT NULL,
    DepartmentId BIGINT        NULL REFERENCES org.Departments (DepartmentId));
CREATE UNIQUE INDEX UX_Holidays ON acad.Holidays (HolidayDate, DepartmentId);

CREATE TABLE acad.FacultyUnavailability (
    UnavailabilityId INT IDENTITY PRIMARY KEY,
    EmployeeId       BIGINT        NOT NULL REFERENCES org.Employees (EmployeeId),
    DayOfWeek        TINYINT       NOT NULL CHECK (DayOfWeek BETWEEN 1 AND 7),
    TimeSlotId       INT           NULL REFERENCES acad.TimeSlots (TimeSlotId), -- NULL = whole day
    Kind             VARCHAR(10)   NOT NULL DEFAULT ('HARD') CHECK (Kind IN ('HARD', 'PREFER_NOT')),
    Reason           NVARCHAR(200) NULL);

-- ---- Timetable ---------------------------------------------------------------------------------------------------
CREATE TABLE acad.Timetables (
    TimetableId        INT IDENTITY PRIMARY KEY,
    PublicId           UNIQUEIDENTIFIER NOT NULL DEFAULT (NEWSEQUENTIALID()) CONSTRAINT UQ_Timetables_PublicId UNIQUE,
    TermId             INT            NOT NULL REFERENCES acad.Terms (TermId),
    DivisionId         INT            NOT NULL REFERENCES acad.Divisions (DivisionId),
    Version            INT            NOT NULL,
    Status             VARCHAR(12)    NOT NULL DEFAULT ('DRAFT')
                       CHECK (Status IN ('DRAFT', 'SUBMITTED', 'REJECTED', 'PUBLISHED', 'SUPERSEDED')),
    CreatedByUserId    BIGINT         NOT NULL,
    CreatedUtc         DATETIME2(3)   NOT NULL DEFAULT (SYSUTCDATETIME()),
    SubmittedByUserId  BIGINT         NULL,
    SubmittedUtc       DATETIME2(3)   NULL,
    ReviewedByUserId   BIGINT         NULL,
    ReviewedUtc        DATETIME2(3)   NULL,
    ReviewComment      NVARCHAR(1000) NULL,
    PublishedUtc       DATETIME2(3)   NULL,
    CONSTRAINT UQ_Timetables UNIQUE (TermId, DivisionId, Version));

CREATE TABLE acad.TimetableEntries (
    EntryId     INT IDENTITY PRIMARY KEY,
    TimetableId INT     NOT NULL REFERENCES acad.Timetables (TimetableId) ON DELETE CASCADE,
    DayOfWeek   TINYINT NOT NULL CHECK (DayOfWeek BETWEEN 1 AND 7),
    TimeSlotId  INT     NOT NULL REFERENCES acad.TimeSlots (TimeSlotId),
    SubjectId   INT     NOT NULL REFERENCES acad.Subjects (SubjectId),
    EmployeeId  BIGINT  NOT NULL REFERENCES org.Employees (EmployeeId),
    RoomId      INT     NULL REFERENCES acad.Rooms (RoomId),
    IsOnline    BIT     NOT NULL DEFAULT (0),
    CONSTRAINT UQ_TimetableEntries_Slot UNIQUE (TimetableId, DayOfWeek, TimeSlotId));

CREATE TABLE acad.AllocationRuns (
    RunId           INT IDENTITY PRIMARY KEY,
    TermId          INT            NOT NULL REFERENCES acad.Terms (TermId),
    DepartmentId    BIGINT         NULL REFERENCES org.Departments (DepartmentId),
    StartedByUserId BIGINT         NOT NULL,
    StartedUtc      DATETIME2(3)   NOT NULL DEFAULT (SYSUTCDATETIME()),
    DurationMs      INT            NOT NULL DEFAULT (0),
    ToPlace         INT            NOT NULL DEFAULT (0),
    Placed          INT            NOT NULL DEFAULT (0),
    Unassigned      INT            NOT NULL DEFAULT (0),
    SoftMisses      INT            NOT NULL DEFAULT (0),
    ResultJson      NVARCHAR(MAX)  NULL);

-- ---- Bookings, online classes, lectures, substitutions -------------------------------------------------------------
CREATE TABLE acad.RoomBookings (
    BookingId           INT IDENTITY PRIMARY KEY,
    PublicId            UNIQUEIDENTIFIER NOT NULL DEFAULT (NEWSEQUENTIALID()) CONSTRAINT UQ_RoomBookings_PublicId UNIQUE,
    RoomId              INT            NOT NULL REFERENCES acad.Rooms (RoomId),
    BookingDate         DATE           NOT NULL,
    StartTime           TIME(0)        NOT NULL,
    EndTime             TIME(0)        NOT NULL,
    Purpose             NVARCHAR(200)  NOT NULL,
    DivisionId          INT            NULL REFERENCES acad.Divisions (DivisionId),
    SubjectId           INT            NULL REFERENCES acad.Subjects (SubjectId),
    BookedByEmployeeId  BIGINT         NOT NULL REFERENCES org.Employees (EmployeeId),
    Status              VARCHAR(10)    NOT NULL CHECK (Status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')),
    DecisionByUserId    BIGINT         NULL,
    DecisionUtc         DATETIME2(3)   NULL,
    DecisionComment     NVARCHAR(500)  NULL,
    RescheduledFromId   INT            NULL REFERENCES acad.RoomBookings (BookingId),
    CreatedUtc          DATETIME2(3)   NOT NULL DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT CK_RoomBookings_Times CHECK (EndTime > StartTime));
CREATE INDEX IX_RoomBookings_RoomDate ON acad.RoomBookings (RoomId, BookingDate) INCLUDE (StartTime, EndTime, Status);

CREATE TABLE acad.OnlineClasses (
    OnlineClassId  INT IDENTITY PRIMARY KEY,
    PublicId       UNIQUEIDENTIFIER NOT NULL DEFAULT (NEWSEQUENTIALID()) CONSTRAINT UQ_OnlineClasses_PublicId UNIQUE,
    MeetingId      BIGINT         NOT NULL REFERENCES mtg.Meetings (MeetingId) CONSTRAINT UQ_OnlineClasses_Meeting UNIQUE,
    DivisionId     INT            NOT NULL REFERENCES acad.Divisions (DivisionId),
    SubjectId      INT            NULL REFERENCES acad.Subjects (SubjectId),
    EmployeeId     BIGINT         NOT NULL REFERENCES org.Employees (EmployeeId),
    ConversationId BIGINT         NULL REFERENCES chat.TRN_ChatConversation (ConversationId),
    MessageId      BIGINT         NULL REFERENCES chat.TRN_ChatMessage (MessageId),
    LinkExpiresUtc DATETIME2(3)   NOT NULL,
    RevokedUtc     DATETIME2(3)   NULL,
    CreatedUtc     DATETIME2(3)   NOT NULL DEFAULT (SYSUTCDATETIME()));

CREATE TABLE acad.LectureLog (
    LectureLogId       INT IDENTITY PRIMARY KEY,
    LectureDate        DATE           NOT NULL,
    TimeSlotId         INT            NOT NULL REFERENCES acad.TimeSlots (TimeSlotId),
    DivisionId         INT            NOT NULL REFERENCES acad.Divisions (DivisionId),
    SubjectId          INT            NOT NULL REFERENCES acad.Subjects (SubjectId),
    EmployeeId         BIGINT         NOT NULL REFERENCES org.Employees (EmployeeId),
    RoomId             INT            NULL REFERENCES acad.Rooms (RoomId),
    Source             VARCHAR(12)    NOT NULL CHECK (Source IN ('TIMETABLE', 'ONLINE', 'SUBSTITUTE', 'EXTRA')),
    Status             VARCHAR(12)    NOT NULL CHECK (Status IN ('COMPLETED', 'CANCELLED', 'RESCHEDULED', 'SUBSTITUTED')),
    Remarks            NVARCHAR(500)  NULL,
    OnlineClassId      INT            NULL REFERENCES acad.OnlineClasses (OnlineClassId),
    MarkedByEmployeeId BIGINT         NOT NULL REFERENCES org.Employees (EmployeeId),
    MarkedUtc          DATETIME2(3)   NOT NULL DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT UQ_LectureLog UNIQUE (LectureDate, TimeSlotId, DivisionId));

CREATE TABLE acad.Substitutions (
    SubstitutionId         INT IDENTITY PRIMARY KEY,
    PublicId               UNIQUEIDENTIFIER NOT NULL DEFAULT (NEWSEQUENTIALID()) CONSTRAINT UQ_Substitutions_PublicId UNIQUE,
    Code                   VARCHAR(20)   NOT NULL CONSTRAINT UQ_Substitutions_Code UNIQUE,
    LectureDate            DATE          NOT NULL,
    TimeSlotId             INT           NOT NULL REFERENCES acad.TimeSlots (TimeSlotId),
    DivisionId             INT           NOT NULL REFERENCES acad.Divisions (DivisionId),
    SubjectId              INT           NOT NULL REFERENCES acad.Subjects (SubjectId),
    RoomId                 INT           NULL REFERENCES acad.Rooms (RoomId),
    OriginalEmployeeId     BIGINT        NOT NULL REFERENCES org.Employees (EmployeeId),
    SubstituteEmployeeId   BIGINT        NULL REFERENCES org.Employees (EmployeeId),
    Reason                 NVARCHAR(300) NOT NULL,
    Status                 VARCHAR(10)   NOT NULL CHECK (Status IN ('REQUESTED', 'ACCEPTED', 'DECLINED', 'APPROVED', 'REJECTED', 'CANCELLED')),
    Score                  INT           NULL,
    RequestedByUserId      BIGINT        NOT NULL,
    RequestedUtc           DATETIME2(3)  NOT NULL DEFAULT (SYSUTCDATETIME()),
    RespondedUtc           DATETIME2(3)  NULL,
    DecisionByUserId       BIGINT        NULL,
    DecisionUtc            DATETIME2(3)  NULL,
    DecisionComment        NVARCHAR(500) NULL);

-- ---- Maintenance, resources, notices, exams -------------------------------------------------------------------------
CREATE TABLE acad.MaintenanceTickets (
    TicketId              INT IDENTITY PRIMARY KEY,
    Code                  VARCHAR(20)    NOT NULL CONSTRAINT UQ_MaintenanceTickets_Code UNIQUE,
    RoomId                INT            NOT NULL REFERENCES acad.Rooms (RoomId),
    Category              VARCHAR(20)    NOT NULL CHECK (Category IN ('AC', 'FAN', 'PROJECTOR', 'SMART_BOARD', 'COMPUTER', 'FURNITURE', 'NETWORK', 'ELECTRICAL', 'OTHER')),
    Priority              VARCHAR(10)    NOT NULL CHECK (Priority IN ('LOW', 'MEDIUM', 'HIGH')),
    Description           NVARCHAR(1000) NOT NULL,
    PhotoFileName         NVARCHAR(200)  NULL,
    PhotoStoredName       VARCHAR(100)   NULL,
    Status                VARCHAR(12)    NOT NULL DEFAULT ('OPEN') CHECK (Status IN ('OPEN', 'ASSIGNED', 'IN_PROGRESS', 'RESOLVED', 'CLOSED')),
    ReportedByEmployeeId  BIGINT         NOT NULL REFERENCES org.Employees (EmployeeId),
    AssignedToEmployeeId  BIGINT         NULL REFERENCES org.Employees (EmployeeId),
    Remarks               NVARCHAR(1000) NULL,
    CreatedUtc            DATETIME2(3)   NOT NULL DEFAULT (SYSUTCDATETIME()),
    ModifiedUtc           DATETIME2(3)   NULL,
    ResolvedUtc           DATETIME2(3)   NULL);

CREATE TABLE acad.MaintenanceTicketHistory (
    HistoryId     INT IDENTITY PRIMARY KEY,
    TicketId      INT            NOT NULL REFERENCES acad.MaintenanceTickets (TicketId),
    Status        VARCHAR(12)    NOT NULL,
    Remarks       NVARCHAR(1000) NULL,
    ByEmployeeId  BIGINT         NOT NULL REFERENCES org.Employees (EmployeeId),
    Utc           DATETIME2(3)   NOT NULL DEFAULT (SYSUTCDATETIME()));

CREATE TABLE acad.ResourceFolders (
    FolderId        INT IDENTITY PRIMARY KEY,
    ParentFolderId  INT           NULL REFERENCES acad.ResourceFolders (FolderId),
    SubjectId       INT           NULL REFERENCES acad.Subjects (SubjectId),
    DepartmentId    BIGINT        NULL REFERENCES org.Departments (DepartmentId),
    Name            NVARCHAR(150) NOT NULL,
    CreatedByUserId BIGINT        NOT NULL,
    CreatedUtc      DATETIME2(3)  NOT NULL DEFAULT (SYSUTCDATETIME()));

CREATE TABLE acad.ResourceFiles (
    FileId            INT IDENTITY PRIMARY KEY,
    PublicId          UNIQUEIDENTIFIER NOT NULL DEFAULT (NEWSEQUENTIALID()) CONSTRAINT UQ_ResourceFiles_PublicId UNIQUE,
    FolderId          INT            NOT NULL REFERENCES acad.ResourceFolders (FolderId),
    FileName          NVARCHAR(200)  NOT NULL,
    StoredName        VARCHAR(100)   NOT NULL,
    ContentType       VARCHAR(100)   NOT NULL,
    SizeBytes         BIGINT         NOT NULL,
    Visibility        VARCHAR(12)    NOT NULL CHECK (Visibility IN ('ALL', 'DEPARTMENT', 'DIVISION')),
    DepartmentId      BIGINT         NULL REFERENCES org.Departments (DepartmentId),
    DivisionId        INT            NULL REFERENCES acad.Divisions (DivisionId),
    UploadedByUserId  BIGINT         NOT NULL,
    UploadedUtc       DATETIME2(3)   NOT NULL DEFAULT (SYSUTCDATETIME()),
    DeletedUtc        DATETIME2(3)   NULL);

CREATE TABLE acad.Notices (
    NoticeId         INT IDENTITY PRIMARY KEY,
    PublicId         UNIQUEIDENTIFIER NOT NULL DEFAULT (NEWSEQUENTIALID()) CONSTRAINT UQ_Notices_PublicId UNIQUE,
    Category         VARCHAR(12)    NOT NULL CHECK (Category IN ('COLLEGE', 'DEPARTMENT', 'EXAM', 'TIMETABLE', 'EMERGENCY', 'EVENT')),
    Title            NVARCHAR(200)  NOT NULL,
    Body             NVARCHAR(4000) NOT NULL,
    DepartmentId     BIGINT         NULL REFERENCES org.Departments (DepartmentId),
    PublishedByUserId BIGINT        NOT NULL,
    PublishedUtc     DATETIME2(3)   NOT NULL DEFAULT (SYSUTCDATETIME()),
    ModifiedUtc      DATETIME2(3)   NULL,
    ExpiresUtc       DATETIME2(3)   NULL,
    ArchivedUtc      DATETIME2(3)   NULL);

CREATE TABLE acad.Exams (
    ExamId          INT IDENTITY PRIMARY KEY,
    PublicId        UNIQUEIDENTIFIER NOT NULL DEFAULT (NEWSEQUENTIALID()) CONSTRAINT UQ_Exams_PublicId UNIQUE,
    Name            NVARCHAR(200) NOT NULL,
    Kind            VARCHAR(10)   NOT NULL DEFAULT ('EXAM') CHECK (Kind IN ('EXAM', 'SEMINAR', 'WORKSHOP', 'EVENT')),
    ExamDate        DATE          NOT NULL,
    StartTime       TIME(0)       NOT NULL,
    EndTime         TIME(0)       NOT NULL,
    Status          VARCHAR(10)   NOT NULL DEFAULT ('DRAFT') CHECK (Status IN ('DRAFT', 'PUBLISHED', 'CANCELLED')),
    CreatedByUserId BIGINT        NOT NULL,
    CreatedUtc      DATETIME2(3)  NOT NULL DEFAULT (SYSUTCDATETIME()),
    PublishedUtc    DATETIME2(3)  NULL,
    CONSTRAINT CK_Exams_Times CHECK (EndTime > StartTime));

CREATE TABLE acad.ExamDivisions (
    ExamId     INT NOT NULL REFERENCES acad.Exams (ExamId) ON DELETE CASCADE,
    DivisionId INT NOT NULL REFERENCES acad.Divisions (DivisionId),
    CONSTRAINT PK_ExamDivisions PRIMARY KEY (ExamId, DivisionId));

CREATE TABLE acad.ExamRooms (
    ExamRoomId             INT IDENTITY PRIMARY KEY,
    ExamId                 INT    NOT NULL REFERENCES acad.Exams (ExamId) ON DELETE CASCADE,
    RoomId                 INT    NOT NULL REFERENCES acad.Rooms (RoomId),
    InvigilatorEmployeeId  BIGINT NULL REFERENCES org.Employees (EmployeeId),
    SeatsUsed              INT    NOT NULL DEFAULT (0),
    CONSTRAINT UQ_ExamRooms UNIQUE (ExamId, RoomId));

CREATE TABLE acad.ExamSeats (
    ExamSeatId INT IDENTITY PRIMARY KEY,
    ExamRoomId INT     NOT NULL REFERENCES acad.ExamRooms (ExamRoomId) ON DELETE CASCADE,
    StudentId  INT     NOT NULL REFERENCES acad.Students (StudentId),
    RowNo      INT     NOT NULL,
    ColNo      INT     NOT NULL,
    CONSTRAINT UQ_ExamSeats_Pos UNIQUE (ExamRoomId, RowNo, ColNo));

CREATE TABLE acad.NotificationPreferences (
    UserId          BIGINT      NOT NULL PRIMARY KEY,
    TimetableOn     BIT         NOT NULL DEFAULT (1),
    MeetingsOn      BIT         NOT NULL DEFAULT (1),
    ChatGroupsOn    BIT         NOT NULL DEFAULT (1),
    ApprovalsOn     BIT         NOT NULL DEFAULT (1),
    MaintenanceOn   BIT         NOT NULL DEFAULT (1),
    QuietEnabled    BIT         NOT NULL DEFAULT (0),
    QuietStart      TIME(0)     NOT NULL DEFAULT ('22:00'),
    QuietEnd        TIME(0)     NOT NULL DEFAULT ('07:00'));

CREATE TABLE chat.TRN_ChatMessageReport (
    ReportId         INT IDENTITY PRIMARY KEY,
    MessageId        BIGINT         NOT NULL REFERENCES chat.TRN_ChatMessage (MessageId),
    ReportedByUserId BIGINT         NOT NULL,
    Reason           NVARCHAR(500)  NOT NULL,
    Status           VARCHAR(10)    NOT NULL DEFAULT ('OPEN') CHECK (Status IN ('OPEN', 'HIDDEN', 'DISMISSED')),
    CreatedUtc       DATETIME2(3)   NOT NULL DEFAULT (SYSUTCDATETIME()),
    ReviewedByUserId BIGINT         NULL,
    ReviewedUtc      DATETIME2(3)   NULL,
    CONSTRAINT UQ_ChatMessageReport UNIQUE (MessageId, ReportedByUserId));

-- ---- Reference data ----------------------------------------------------------------------------------------------
INSERT acad.Facilities (FacilityCode, Name) VALUES
    ('PROJECTOR', N'Projector'), ('SMART_BOARD', N'Smart board'), ('COMPUTER_LAB', N'Computer lab'),
    ('AC', N'Air conditioning'), ('WIFI', N'Wi-Fi'), ('AUDIO', N'Audio system');
INSERT acad.WorkingDays (DayOfWeek) VALUES (1), (2), (3), (4), (5), (6);

-- ---- Roles and permissions ---------------------------------------------------------------------------------------
UPDATE auth.Roles SET Name = N'College Admin' WHERE Code = 'Admin';
UPDATE auth.Roles SET Name = N'HOD' WHERE Code = 'DepartmentHead';
INSERT auth.Roles (Code, Name, Description, IsSystem)
SELECT v.Code, v.Name, v.Descr, 1
FROM (VALUES ('DeptCoordinator', N'Dept. Coordinator', N'Builds timetables, runs auto-allocation, resolves conflicts.'),
             ('Faculty',         N'Faculty',           N'Dashboard, booking, online classes, chat, substitution, lecture tracking, resources.'),
             ('Student',         N'Student',           N'Timetable, notifications, class chat, joins online classes, resources.'),
             ('Maintenance',     N'Maintenance Staff', N'Receives and resolves classroom maintenance tickets.'),
             ('ITAdmin',         N'IT / System Admin', N'Servers, backups, monitoring, security, user support.')) v (Code, Name, Descr)
WHERE NOT EXISTS (SELECT 1 FROM auth.Roles r WHERE r.Code = v.Code);

INSERT auth.Permissions (Code, Module, Description)
SELECT v.Code, 'ACADEMIC', v.Descr
FROM (VALUES ('academic.view',         N'View classes, rooms, subjects and timetables'),
             ('academic.manage',       N'Manage college master data (courses, divisions, subjects, rooms, time slots, holidays, students)'),
             ('timetable.edit',        N'Build timetables and run automatic allocation'),
             ('timetable.approve',     N'Approve and publish timetables'),
             ('rooms.book',            N'Search and book classrooms, create online classes'),
             ('rooms.approve',         N'Approve bookings of special rooms'),
             ('substitution.request',  N'Report leave and request substitutes'),
             ('substitution.approve',  N'Approve substitutions'),
             ('lectures.track',        N'Mark lectures completed / cancelled / rescheduled'),
             ('analytics.view',        N'Lecture, workload, room and online-class analytics'),
             ('maintenance.report',    N'Report maintenance problems'),
             ('maintenance.resolve',   N'Work on and resolve maintenance tickets'),
             ('maintenance.manage',    N'Assign maintenance tickets'),
             ('resources.view',        N'View the resource library'),
             ('resources.manage',      N'Upload and organise resources'),
             ('notices.publish',       N'Publish, edit and archive notices'),
             ('exams.manage',          N'Exams, events, seating and invigilators'),
             ('chat.moderate',         N'Review reported chat messages'),
             ('assistant.use',         N'Use the optional local AI assistant')) v (Code, Descr)
WHERE NOT EXISTS (SELECT 1 FROM auth.Permissions p WHERE p.Code = v.Code);

-- Role matrix (SmartClass PDF, slide 3). Existing grants are kept; only missing ones are added.
INSERT auth.RolePermissions (RoleId, PermissionId)
SELECT r.RoleId, p.PermissionId
FROM (VALUES
    ('SuperAdmin', '*'), ('Admin', '*'), ('ITAdmin', '*'),
    ('DepartmentHead', 'academic.view'), ('DepartmentHead', 'timetable.edit'), ('DepartmentHead', 'timetable.approve'),
    ('DepartmentHead', 'rooms.book'), ('DepartmentHead', 'rooms.approve'), ('DepartmentHead', 'substitution.request'),
    ('DepartmentHead', 'substitution.approve'), ('DepartmentHead', 'lectures.track'), ('DepartmentHead', 'analytics.view'),
    ('DepartmentHead', 'maintenance.report'), ('DepartmentHead', 'resources.view'), ('DepartmentHead', 'resources.manage'),
    ('DepartmentHead', 'notices.publish'), ('DepartmentHead', 'assistant.use'),
    ('DeptCoordinator', 'academic.view'), ('DeptCoordinator', 'timetable.edit'), ('DeptCoordinator', 'rooms.book'),
    ('DeptCoordinator', 'substitution.request'), ('DeptCoordinator', 'lectures.track'), ('DeptCoordinator', 'analytics.view'),
    ('DeptCoordinator', 'maintenance.report'), ('DeptCoordinator', 'resources.view'), ('DeptCoordinator', 'resources.manage'),
    ('DeptCoordinator', 'assistant.use'),
    ('Faculty', 'academic.view'), ('Faculty', 'rooms.book'), ('Faculty', 'substitution.request'), ('Faculty', 'lectures.track'),
    ('Faculty', 'maintenance.report'), ('Faculty', 'resources.view'), ('Faculty', 'resources.manage'), ('Faculty', 'assistant.use'),
    ('Employee', 'academic.view'), ('Employee', 'maintenance.report'), ('Employee', 'resources.view'),
    ('Student', 'academic.view'), ('Student', 'resources.view'),
    ('Maintenance', 'maintenance.report'), ('Maintenance', 'maintenance.resolve')
) m (RoleCode, PermCode)
JOIN auth.Roles r ON r.Code = m.RoleCode
JOIN auth.Permissions p ON (m.PermCode = '*' AND p.Module = 'ACADEMIC') OR p.Code = m.PermCode
WHERE NOT EXISTS (SELECT 1 FROM auth.RolePermissions x WHERE x.RoleId = r.RoleId AND x.PermissionId = p.PermissionId);

-- New roles also get the existing everyday permissions they need (dashboard, notifications, chat, meetings).
INSERT auth.RolePermissions (RoleId, PermissionId)
SELECT r.RoleId, p.PermissionId
FROM (VALUES
    ('DeptCoordinator', 'dashboard.view'), ('DeptCoordinator', 'notifications.view'), ('DeptCoordinator', 'chat.use'),
    ('DeptCoordinator', 'chat.calls'), ('DeptCoordinator', 'chat.tasks'), ('DeptCoordinator', 'meetings.view.own'),
    ('DeptCoordinator', 'meetings.create'), ('DeptCoordinator', 'calendar.view'), ('DeptCoordinator', 'recordings.view.own'),
    ('Faculty', 'dashboard.view'), ('Faculty', 'notifications.view'), ('Faculty', 'chat.use'), ('Faculty', 'chat.calls'),
    ('Faculty', 'chat.tasks'), ('Faculty', 'meetings.view.own'), ('Faculty', 'meetings.create'), ('Faculty', 'calendar.view'),
    ('Faculty', 'recordings.view.own'),
    ('Student', 'dashboard.view'), ('Student', 'notifications.view'), ('Student', 'chat.use'), ('Student', 'meetings.view.own'),
    ('Maintenance', 'dashboard.view'), ('Maintenance', 'notifications.view'), ('Maintenance', 'chat.use'),
    ('ITAdmin', 'dashboard.view'), ('ITAdmin', 'notifications.view'), ('ITAdmin', 'chat.use'), ('ITAdmin', 'audit.view'),
    ('ITAdmin', 'admin.ops'), ('ITAdmin', 'admin.security'), ('ITAdmin', 'users.manage')
) m (RoleCode, PermCode)
JOIN auth.Roles r ON r.Code = m.RoleCode
JOIN auth.Permissions p ON p.Code = m.PermCode
WHERE NOT EXISTS (SELECT 1 FROM auth.RolePermissions x WHERE x.RoleId = r.RoleId AND x.PermissionId = p.PermissionId);

-- Chat: INVITE = online-class invitation card (Body holds JSON; sender = the faculty member).
ALTER TABLE chat.TRN_ChatMessage DROP CONSTRAINT CK_TRN_ChatMessage_Kind;
ALTER TABLE chat.TRN_ChatMessage ADD CONSTRAINT CK_TRN_ChatMessage_Kind CHECK (Kind IN ('TEXT', 'FILE', 'SYSTEM', 'INVITE'));

-- Notification types used by the SmartClass modules (all existing types kept).
ALTER TABLE mtg.MeetingNotifications DROP CONSTRAINT CK_MeetingNotifications_Type;
ALTER TABLE mtg.MeetingNotifications ADD CONSTRAINT CK_MeetingNotifications_Type CHECK ([Type] IN (
    'INVITATION', 'REMINDER', 'RESCHEDULED', 'CANCELLED', 'STARTING_SOON', 'RECORDING_AVAILABLE', 'RECORDING_FAILED',
    'ADMIT_REQUEST', 'RESPONSE', 'MISSED_CALL', 'TASK_REMINDER', 'NOTE_REMINDER', 'CHAT_MENTION', 'GROUP_ADDED',
    'TASK_ASSIGNED', 'TASK_UPDATE', 'TASK_REVIEW', 'TASK_COMMENT', 'TASK_DUE', 'NOTE_SHARED',
    'TIMETABLE', 'ROOM_CHANGE', 'BOOKING', 'SUBSTITUTION', 'LECTURE', 'MAINTENANCE', 'NOTICE', 'CLASS_INVITE', 'MODERATION'));

INSERT app.AuditLog ([Utc], ActorType, [Action], EntityType, EntityId, Summary, NewValuesJson)
VALUES (SYSUTCDATETIME(), 'SYSTEM', 'SCHEMA_CHANGED', 'Schema', 'V038',
    N'Migration V038: SmartClass academic schema (acad.*), chat message reports, org.Employees.PersonType, SmartClass roles and permissions',
    N'{"schema":"acad","roles":["DeptCoordinator","Faculty","Student","Maintenance","ITAdmin"]}');

COMMIT TRANSACTION;
