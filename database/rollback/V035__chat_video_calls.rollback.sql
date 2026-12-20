-- Rollback for V035 (chat video calls). Switching CHAT_VIDEO off is the normal way to stop video calls; use this only to
-- remove the database change itself, AFTER putting back an API build without video calls. Take a database backup first.
-- Removes the CHAT_VIDEO switch and the chat.TRN_ChatCall.Media column (calls stay; they simply no longer say audio or video).
SET XACT_ABORT ON;
BEGIN TRANSACTION;

DELETE FROM app.FeatureSettings WHERE FeatureKey = 'CHAT_VIDEO';
IF COL_LENGTH('chat.TRN_ChatCall', 'Media') IS NOT NULL
BEGIN
    ALTER TABLE chat.TRN_ChatCall DROP CONSTRAINT CK_TRN_ChatCall_Media;
    ALTER TABLE chat.TRN_ChatCall DROP CONSTRAINT DF_TRN_ChatCall_Media;
    ALTER TABLE chat.TRN_ChatCall DROP COLUMN Media;
END
DELETE FROM dbo.SchemaMigrations WHERE ScriptName = 'V035__chat_video_calls.sql';

COMMIT TRANSACTION;
