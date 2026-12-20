-- V037 (25 Nov 2026): inactivity-based sign-out replaces the daily 23:30 IST sign-out.
--   auth.UserSessions.LastActivityUtc: when the person last used the portal (sign-in, clicks, typing, page changes).
--   A session ends when it has not been used for Security:InactivityDays (10) days: ExpiresUtc = LastActivityUtc + 10 days.
--   Sessions open right now (they were set to end at tonight's 23:30 cutoff) move to the new rule: last activity = last
--   seen, deadline = last seen + 10 days, upper limit = sign-in + 365 days. Ended / revoked sessions are not touched.
SET XACT_ABORT ON;
BEGIN TRANSACTION;

IF COL_LENGTH('auth.UserSessions', 'LastActivityUtc') IS NULL
    ALTER TABLE auth.UserSessions ADD LastActivityUtc DATETIME2(3) NULL;

-- Dynamic SQL: the new column is not visible to statements compiled in the same batch.
EXEC (N'UPDATE auth.UserSessions
SET LastActivityUtc = LastSeenUtc,
    ExpiresUtc = DATEADD(DAY, 10, LastSeenUtc),
    AbsoluteExpiryUtc = DATEADD(DAY, 365, CreatedUtc)
WHERE RevokedUtc IS NULL AND AbsoluteExpiryUtc > SYSUTCDATETIME() AND ExpiresUtc > SYSUTCDATETIME();');

INSERT app.AuditLog ([Utc], ActorType, [Action], EntityType, EntityId, Summary, NewValuesJson)
VALUES (SYSUTCDATETIME(), 'SYSTEM', 'SCHEMA_CHANGED', 'Schema', 'V037',
    N'Migration V037: auth.UserSessions.LastActivityUtc; open sessions moved from the daily 23:30 sign-out to the 10-day inactivity rule',
    N'{"columns":["auth.UserSessions.LastActivityUtc"]}');

COMMIT TRANSACTION;
