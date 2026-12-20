-- V035: video calls in Chat (24 Nov 2026), on the same self-hosted LiveKit server as audio calls (no paid or outside service).
--   chat.TRN_ChatCall.Media VARCHAR(5) NOT NULL DEFAULT 'AUDIO', CHECK IN ('AUDIO', 'VIDEO') - how the call was started
--     (history, the ringing screen and the line in the chat say "Video call"). Every existing call becomes 'AUDIO' (the default).
--   app.FeatureSettings 'CHAT_VIDEO' - seeded OFF; video also needs CHAT and CHAT_CALLS on. With it off nothing changes:
--     calls stay audio only and the camera is refused by the video server. EMERGENCY_DISABLE switches it off.
--   Calls are still never recorded; only metadata is kept. Requires V029.
--   Rollback: database/rollback/V035__chat_video_calls.rollback.sql.
SET XACT_ABORT ON;
BEGIN TRANSACTION;

IF COL_LENGTH('chat.TRN_ChatCall', 'Media') IS NULL
    ALTER TABLE chat.TRN_ChatCall ADD Media VARCHAR(5) NOT NULL
        CONSTRAINT DF_TRN_ChatCall_Media DEFAULT ('AUDIO')
        CONSTRAINT CK_TRN_ChatCall_Media CHECK (Media IN ('AUDIO', 'VIDEO'));

INSERT app.FeatureSettings (FeatureKey, IsEnabled)
SELECT 'CHAT_VIDEO', 0
WHERE NOT EXISTS (SELECT 1 FROM app.FeatureSettings WHERE FeatureKey = 'CHAT_VIDEO');

INSERT app.AuditLog ([Utc], ActorType, [Action], EntityType, EntityId, Summary, NewValuesJson)
VALUES (SYSUTCDATETIME(), 'SYSTEM', 'SCHEMA_CHANGED', 'Schema', 'V035',
    N'Migration V035: chat video calls (column chat.TRN_ChatCall.Media, default AUDIO), feature switch CHAT_VIDEO (off)',
    N'{"columns":["chat.TRN_ChatCall.Media"],"features":["CHAT_VIDEO"]}');

COMMIT TRANSACTION;
