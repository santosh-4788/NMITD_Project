/* Rollback for V039__smartclass_campus_services.sql
   Removes attendance, marks/results, visitor passes, events and placements (all their data!).
   Leaves V038 and every earlier object untouched. Take a backup first (scripts/backup/backup-smartclass.ps1).
   Run with: sqlcmd -S <server> -d NMITDVideoMeetingDB -I -b -i V039__smartclass_campus_services.rollback.sql */
SET XACT_ABORT ON;
SET QUOTED_IDENTIFIER ON;
SET NOCOUNT ON;
BEGIN TRANSACTION;

-- Room bookings created by event approval keep existing (they are ordinary bookings); only the FK goes with the table.
DROP TABLE IF EXISTS acad.PlacementApplicationHistory;
DROP TABLE IF EXISTS acad.PlacementApplications;
DROP TABLE IF EXISTS acad.DriveRounds;
DROP TABLE IF EXISTS acad.DriveEligibility;
DROP TABLE IF EXISTS acad.PlacementDrives;
DROP TABLE IF EXISTS acad.Companies;
DROP TABLE IF EXISTS acad.StudentCareerProfiles;
DROP TABLE IF EXISTS acad.EventPhotos;
DROP TABLE IF EXISTS acad.EventTasks;
DROP TABLE IF EXISTS acad.Events;
DROP TABLE IF EXISTS acad.VisitorPasses;
DROP TABLE IF EXISTS acad.Marks;
DROP TABLE IF EXISTS acad.Assessments;
DROP TABLE IF EXISTS acad.AttendanceCheckins;
DROP TABLE IF EXISTS acad.AttendanceRecords;
DROP TABLE IF EXISTS acad.Settings;

DECLARE @perms TABLE (Code NVARCHAR(100) PRIMARY KEY);
INSERT @perms VALUES (N'attendance.mark'),(N'attendance.view.all'),(N'marks.enter'),(N'results.view.all'),(N'visitors.invite'),(N'visitors.desk'),
                     (N'events.request'),(N'events.approve'),(N'placements.apply'),(N'placements.manage'),(N'placements.view');
DELETE rp FROM auth.RolePermissions rp JOIN auth.Permissions p ON p.PermissionId = rp.PermissionId WHERE p.Code IN (SELECT Code FROM @perms);
DELETE FROM auth.Permissions WHERE Code IN (SELECT Code FROM @perms);

DELETE ur FROM auth.UserRoles ur JOIN auth.Roles r ON r.RoleId = ur.RoleId WHERE r.Code IN ('Security', 'PlacementOfficer');
DELETE rp FROM auth.RolePermissions rp JOIN auth.Roles r ON r.RoleId = rp.RoleId WHERE r.Code IN ('Security', 'PlacementOfficer');
DELETE FROM auth.Roles WHERE Code IN ('Security', 'PlacementOfficer');

DELETE FROM mtg.MeetingNotifications WHERE Type IN (N'ATTENDANCE', N'RESULT', N'VISITOR', N'EVENT', N'PLACEMENT');
ALTER TABLE mtg.MeetingNotifications DROP CONSTRAINT CK_MeetingNotifications_Type;
ALTER TABLE mtg.MeetingNotifications ADD CONSTRAINT CK_MeetingNotifications_Type CHECK ([Type] IN (
    'INVITATION', 'REMINDER', 'RESCHEDULED', 'CANCELLED', 'STARTING_SOON', 'RECORDING_AVAILABLE', 'RECORDING_FAILED',
    'ADMIT_REQUEST', 'RESPONSE', 'MISSED_CALL', 'TASK_REMINDER', 'NOTE_REMINDER', 'CHAT_MENTION', 'GROUP_ADDED',
    'TASK_ASSIGNED', 'TASK_UPDATE', 'TASK_REVIEW', 'TASK_COMMENT', 'TASK_DUE', 'NOTE_SHARED',
    'TIMETABLE', 'ROOM_CHANGE', 'BOOKING', 'SUBSTITUTION', 'LECTURE', 'MAINTENANCE', 'NOTICE', 'CLASS_INVITE', 'MODERATION'));

DELETE FROM dbo.SchemaMigrations WHERE ScriptName = 'V039__smartclass_campus_services.sql';
COMMIT TRANSACTION;
PRINT 'V039 rolled back.';
