-- Rollback for V036: removes the saved themes (people see the standard look again; each browser keeps its own copy).
SET XACT_ABORT ON;
BEGIN TRANSACTION;
IF OBJECT_ID('auth.UserAppearance', 'U') IS NOT NULL DROP TABLE auth.UserAppearance;
DELETE FROM dbo.SchemaMigrations WHERE ScriptName = 'V036__user_appearance.sql';
COMMIT TRANSACTION;
