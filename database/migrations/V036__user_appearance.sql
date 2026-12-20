-- V036: portal and chat appearance saved to the account (25 Nov 2026), so a person's theme follows them to every device.
--   auth.UserAppearance: one row per user (created the first time they change their look). Every value is checked against
--   a fixed list. Nothing else changes; people without a row see the standard look.
SET XACT_ABORT ON;
BEGIN TRANSACTION;

IF OBJECT_ID('auth.UserAppearance', 'U') IS NULL
CREATE TABLE auth.UserAppearance (
    UserId      BIGINT       NOT NULL CONSTRAINT PK_UserAppearance PRIMARY KEY
                             CONSTRAINT FK_UserAppearance_User REFERENCES auth.Users (UserId),
    Mode        VARCHAR(10)  NOT NULL CONSTRAINT CK_UserAppearance_Mode CHECK (Mode IN ('light', 'dark', 'system')),
    Accent      VARCHAR(10)  NOT NULL CONSTRAINT CK_UserAppearance_Accent CHECK (Accent IN ('blue', 'teal', 'purple', 'green', 'rose', 'orange')),
    Wallpaper   VARCHAR(10)  NOT NULL CONSTRAINT CK_UserAppearance_Wallpaper CHECK (Wallpaper IN ('plain', 'doodle', 'sky', 'mint', 'sand', 'lavender', 'night')),
    Bubble      VARCHAR(10)  NOT NULL CONSTRAINT CK_UserAppearance_Bubble CHECK (Bubble IN ('blue', 'green', 'teal', 'purple', 'pink', 'graphite')),
    ChatTextSize VARCHAR(10)  NOT NULL CONSTRAINT CK_UserAppearance_TextSize CHECK (ChatTextSize IN ('small', 'medium', 'large')),
    UpdatedUtc  DATETIME2(3) NOT NULL CONSTRAINT DF_UserAppearance_UpdatedUtc DEFAULT (SYSUTCDATETIME())
);

INSERT app.AuditLog ([Utc], ActorType, [Action], EntityType, EntityId, Summary, NewValuesJson)
VALUES (SYSUTCDATETIME(), 'SYSTEM', 'SCHEMA_CHANGED', 'Schema', 'V036',
    N'Migration V036: auth.UserAppearance (portal and chat theme per user)',
    N'{"tables":["auth.UserAppearance"]}');

COMMIT TRANSACTION;
