-- Rollback for V038 (NMITD SmartClass academic modules). Run ONLY if V038 must be removed.
-- It DELETES all academic data: timetables, bookings, online-class records, lecture log, substitutions, maintenance
-- tickets, resource library records, notices, exams, notification preferences and chat message reports.
-- TAKE A FULL BACKUP FIRST (scripts/backup/backup-smartclass.ps1).
--
-- What stays:
--   * Every row that existed before V038 (employees, users, departments, chats, meetings, tasks, notes).
--   * Student sign-in accounts created by the student import stay in org.Employees / auth.Users but lose the Student
--     role, so they have no permissions. Deactivate or delete them from User management if they are not wanted.
--   * Class channel group chats stay as ordinary group chats (their messages are kept).
--   * Uploaded files under <storage>/academic stay on disk; delete the folder by hand if not wanted.
--   * Chat messages of kind INVITE are turned into TEXT messages so the old Kind constraint can be restored.
SET QUOTED_IDENTIFIER ON;
SET ANSI_NULLS ON;
SET XACT_ABORT ON;
BEGIN TRANSACTION;

-- Notifications of the SmartClass types, then the original Type constraint (V033 set).
DELETE FROM mtg.MeetingNotifications
WHERE [Type] IN ('TIMETABLE', 'ROOM_CHANGE', 'BOOKING', 'SUBSTITUTION', 'LECTURE', 'MAINTENANCE', 'NOTICE', 'CLASS_INVITE', 'MODERATION');
ALTER TABLE mtg.MeetingNotifications DROP CONSTRAINT CK_MeetingNotifications_Type;
ALTER TABLE mtg.MeetingNotifications ADD CONSTRAINT CK_MeetingNotifications_Type CHECK ([Type] IN (
    'INVITATION', 'REMINDER', 'RESCHEDULED', 'CANCELLED', 'STARTING_SOON', 'RECORDING_AVAILABLE', 'RECORDING_FAILED',
    'ADMIT_REQUEST', 'RESPONSE', 'MISSED_CALL', 'TASK_REMINDER', 'NOTE_REMINDER', 'CHAT_MENTION', 'GROUP_ADDED',
    'TASK_ASSIGNED', 'TASK_UPDATE', 'TASK_REVIEW', 'TASK_COMMENT', 'TASK_DUE', 'NOTE_SHARED'));

-- Invitation cards become plain text messages from the same faculty member.
UPDATE chat.TRN_ChatMessage SET Kind = 'TEXT', Body = N'📅 Online class invitation (no longer available)' WHERE Kind = 'INVITE';
ALTER TABLE chat.TRN_ChatMessage DROP CONSTRAINT CK_TRN_ChatMessage_Kind;
ALTER TABLE chat.TRN_ChatMessage ADD CONSTRAINT CK_TRN_ChatMessage_Kind CHECK (Kind IN ('TEXT', 'FILE', 'SYSTEM'));

DROP TABLE IF EXISTS chat.TRN_ChatMessageReport;

-- Academic tables, children before parents.
DROP TABLE IF EXISTS acad.NotificationPreferences;
DROP TABLE IF EXISTS acad.ExamSeats;
DROP TABLE IF EXISTS acad.ExamRooms;
DROP TABLE IF EXISTS acad.ExamDivisions;
DROP TABLE IF EXISTS acad.Exams;
DROP TABLE IF EXISTS acad.Notices;
DROP TABLE IF EXISTS acad.ResourceFiles;
DROP TABLE IF EXISTS acad.ResourceFolders;
DROP TABLE IF EXISTS acad.MaintenanceTicketHistory;
DROP TABLE IF EXISTS acad.MaintenanceTickets;
DROP TABLE IF EXISTS acad.Substitutions;
DROP TABLE IF EXISTS acad.LectureLog;
DROP TABLE IF EXISTS acad.OnlineClasses;
DROP TABLE IF EXISTS acad.RoomBookings;
DROP TABLE IF EXISTS acad.AllocationRuns;
DROP TABLE IF EXISTS acad.TimetableEntries;
DROP TABLE IF EXISTS acad.Timetables;
DROP TABLE IF EXISTS acad.FacultyUnavailability;
DROP TABLE IF EXISTS acad.Holidays;
DROP TABLE IF EXISTS acad.WorkingDays;
DROP TABLE IF EXISTS acad.TimeSlots;
DROP TABLE IF EXISTS acad.RoomFacilities;
DROP TABLE IF EXISTS acad.Rooms;
DROP TABLE IF EXISTS acad.Students;
DROP TABLE IF EXISTS acad.SubjectAssignments;
DROP TABLE IF EXISTS acad.Subjects;
DROP TABLE IF EXISTS acad.Facilities;
DROP TABLE IF EXISTS acad.Divisions;
DROP TABLE IF EXISTS acad.Courses;
DROP TABLE IF EXISTS acad.Terms;
DROP TABLE IF EXISTS acad.AcademicYears;
IF SCHEMA_ID('acad') IS NOT NULL EXEC (N'DROP SCHEMA acad;');

-- Roles and permissions added by V038 (grants of the existing roles to existing permissions are untouched).
DELETE rp FROM auth.RolePermissions rp JOIN auth.Permissions p ON p.PermissionId = rp.PermissionId WHERE p.Module = 'ACADEMIC';
DELETE FROM auth.Permissions WHERE Module = 'ACADEMIC';
DELETE ur FROM auth.UserRoles ur JOIN auth.Roles r ON r.RoleId = ur.RoleId
WHERE r.Code IN ('DeptCoordinator', 'Faculty', 'Student', 'Maintenance', 'ITAdmin');
DELETE rp FROM auth.RolePermissions rp JOIN auth.Roles r ON r.RoleId = rp.RoleId
WHERE r.Code IN ('DeptCoordinator', 'Faculty', 'Student', 'Maintenance', 'ITAdmin');
DELETE FROM auth.Roles WHERE Code IN ('DeptCoordinator', 'Faculty', 'Student', 'Maintenance', 'ITAdmin');
UPDATE auth.Roles SET Name = N'Administrator' WHERE Code = 'Admin';
UPDATE auth.Roles SET Name = N'Department Head' WHERE Code = 'DepartmentHead';

-- org.Employees.PersonType: constraints first, then the column.
IF OBJECT_ID(N'org.CK_Employees_PersonType', N'C') IS NOT NULL ALTER TABLE org.Employees DROP CONSTRAINT CK_Employees_PersonType;
IF OBJECT_ID(N'org.DF_Employees_PersonType', N'D') IS NOT NULL ALTER TABLE org.Employees DROP CONSTRAINT DF_Employees_PersonType;
IF COL_LENGTH(N'org.Employees', N'PersonType') IS NOT NULL ALTER TABLE org.Employees DROP COLUMN PersonType;

INSERT app.AuditLog ([Utc], ActorType, [Action], EntityType, EntityId, Summary)
VALUES (SYSUTCDATETIME(), 'SYSTEM', 'SCHEMA_CHANGED', 'Schema', 'V038', N'Rollback of V038: SmartClass academic schema removed');

DELETE FROM dbo.SchemaMigrations WHERE ScriptName = 'V038__smartclass_academic.sql';

COMMIT TRANSACTION;
