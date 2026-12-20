-- Rollback for V037: removes LastActivityUtc. Set Security:InactivityDays = 0 and Security:DailyLogout:Enabled = true first
-- (appsettings.json of the API), then restart the API; open sessions then end at the next daily cutoff when they are swept.
SET XACT_ABORT ON;
BEGIN TRANSACTION;
IF COL_LENGTH('auth.UserSessions', 'LastActivityUtc') IS NOT NULL
    ALTER TABLE auth.UserSessions DROP COLUMN LastActivityUtc;
DELETE FROM dbo.SchemaMigrations WHERE ScriptName = 'V037__session_inactivity.sql';
COMMIT TRANSACTION;
