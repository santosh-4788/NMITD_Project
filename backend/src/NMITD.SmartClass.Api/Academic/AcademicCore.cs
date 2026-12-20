using System.Data;
using System.Globalization;
using Dapper;
using NMITD.SmartClass.Api.Chat;
using NMITD.SmartClass.Api.Infrastructure;
using NMITD.SmartClass.Api.Security;

namespace NMITD.SmartClass.Api.Academic;

/// <summary>The signed-in person as the academic module sees them (staff or student profile).</summary>
public sealed record AcadMe(long UserId, long EmployeeId, long DepartmentId, string Name, string PersonType);

/// <summary>
/// Shared helpers for the SmartClass academic module (V038): caller profile, date/time parsing, notifications that honour the
/// recipient's preferences, and class channels (one chat GROUP per division, members = active students + assigned faculty).
/// Dates travel as "yyyy-MM-dd" and times as "HH:mm" strings, always in college local time (Asia/Kolkata).
/// </summary>
public static class Acad
{
    public const string TimeZoneId = "Asia/Kolkata";
    static readonly TimeZoneInfo Tz = TimeZoneInfo.TryFindSystemTimeZoneById(TimeZoneId, out var tz) ? tz : TimeZoneInfo.Utc;

    public static Task<AcadMe?> MeAsync(IDbConnection c, HttpContext ctx, IDbTransaction? tx = null) =>
        c.QuerySingleOrDefaultAsync<AcadMe>("""
            SELECT u.UserId, e.EmployeeId, e.DepartmentId, e.DisplayName AS Name, e.PersonType
            FROM auth.Users u JOIN org.Employees e ON e.EmployeeId = u.EmployeeId AND e.IsActive = 1
            WHERE u.UserId = @userId AND u.IsActive = 1
            """, new { userId = ctx.User.UserId() }, tx);

    public static IResult NotLinked() =>
        Problems.Create(403, "NOT_LINKED", "Your account is not linked to a staff or student profile. Ask the College Admin to link it.");

    public static IResult Forbidden(string detail) => Problems.Create(403, "FORBIDDEN", detail);

    // ---- Dates and times -------------------------------------------------------------------------------------------
    public static DateTime? ParseDate(string? s) =>
        DateTime.TryParseExact(s?.Trim(), "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var d) ? d.Date : null;

    public static TimeSpan? ParseTime(string? s) =>
        TimeSpan.TryParseExact(s?.Trim(), [@"hh\:mm", @"h\:mm", @"hh\:mm\:ss"], CultureInfo.InvariantCulture, out var t) && t < TimeSpan.FromDays(1) ? t : null;

    /// <summary>1 = Monday … 7 = Sunday (ISO), matching acad.WorkingDays.</summary>
    public static int Dow(DateTime d) => ((int)d.DayOfWeek + 6) % 7 + 1;

    public static DateTime LocalToUtc(DateTime date, TimeSpan time) =>
        TimeZoneInfo.ConvertTimeToUtc(DateTime.SpecifyKind(date.Date + time, DateTimeKind.Unspecified), Tz);

    public static DateTime TodayLocal(IClock clock) => TimeZoneInfo.ConvertTimeFromUtc(clock.UtcNow, Tz).Date;

    public static DateTime NowLocal(IClock clock) => TimeZoneInfo.ConvertTimeFromUtc(clock.UtcNow, Tz);

    // ---- People ----------------------------------------------------------------------------------------------------
    public static async Task<List<long>> UserIdsOfEmployeesAsync(IDbConnection c, IEnumerable<long> employeeIds, IDbTransaction? tx = null)
    {
        var ids = employeeIds.Distinct().ToArray();
        if (ids.Length == 0) return [];
        return (await c.QueryAsync<long>("SELECT UserId FROM auth.Users WHERE EmployeeId IN @ids AND IsActive = 1", new { ids }, tx)).ToList();
    }

    /// <summary>Active users holding a permission, optionally limited to one department (HOD-style approvers).</summary>
    public static async Task<List<long>> UsersWithPermissionAsync(IDbConnection c, string permission, long? departmentId = null, IDbTransaction? tx = null) =>
        (await c.QueryAsync<long>("""
            SELECT u.UserId FROM auth.Users u LEFT JOIN org.Employees e ON e.EmployeeId = u.EmployeeId
            WHERE u.IsActive = 1 AND EXISTS (SELECT 1 FROM auth.EffectivePermissions(u.UserId) ep WHERE ep.Code = @permission)
              AND (@departmentId IS NULL OR e.DepartmentId = @departmentId
                   OR EXISTS (SELECT 1 FROM auth.UserRoles ur JOIN auth.Roles r ON r.RoleId = ur.RoleId WHERE ur.UserId = u.UserId AND r.Code IN ('SuperAdmin', 'Admin', 'ITAdmin')))
            """, new { permission, departmentId }, tx)).ToList();

    public static async Task<List<long>> StudentUserIdsAsync(IDbConnection c, int divisionId, IDbTransaction? tx = null) =>
        (await c.QueryAsync<long>("""
            SELECT u.UserId FROM acad.Students s JOIN org.Employees e ON e.EmployeeId = s.EmployeeId AND e.IsActive = 1
            JOIN auth.Users u ON u.EmployeeId = e.EmployeeId AND u.IsActive = 1
            WHERE s.DivisionId = @divisionId AND s.IsActive = 1
            """, new { divisionId }, tx)).ToList();

    // ---- Notifications ---------------------------------------------------------------------------------------------
    /// <summary>
    /// In-app notification (mtg.MeetingNotifications, the existing bell) for each recipient whose preference for the category is on.
    /// Quiet hours suppress the live push only; the notification is still stored and shown in the bell. EMERGENCY-style
    /// notices (<paramref name="urgent"/>) ignore preferences and quiet hours. Returns how many were stored.
    /// </summary>
    public static async Task<int> NotifyAsync(IDbConnection c, ChatPush push, IClock clock, IEnumerable<long> userIds, string type, string title, string? body,
        string? link, long? meetingId = null, bool urgent = false, long? exceptUserId = null)
    {
        var ids = userIds.Where(u => u != exceptUserId).Distinct().ToArray();
        if (ids.Length == 0) return 0;
        var column = type switch
        {
            "TIMETABLE" or "ROOM_CHANGE" or "LECTURE" => "TimetableOn",
            "CLASS_INVITE" => "MeetingsOn",
            "BOOKING" or "SUBSTITUTION" or "MODERATION" => "ApprovalsOn",
            "MAINTENANCE" => "MaintenanceOn",
            "VISITOR" or "EVENT" => "ApprovalsOn",
            "ATTENDANCE" or "RESULT" => "TimetableOn",
            _ => null,
        };
        var prefs = (await c.QueryAsync<(long UserId, bool On, bool QuietEnabled, TimeSpan QuietStart, TimeSpan QuietEnd)>($"""
            SELECT UserId, {(column is null ? "CAST(1 AS BIT)" : column)} AS [On], QuietEnabled, QuietStart, QuietEnd
            FROM acad.NotificationPreferences WHERE UserId IN @ids
            """, new { ids })).ToDictionary(p => p.UserId);
        var now = NowLocal(clock).TimeOfDay;
        bool InQuiet((long, bool, bool QuietEnabled, TimeSpan QuietStart, TimeSpan QuietEnd) p) =>
            p.QuietEnabled && (p.QuietStart <= p.QuietEnd ? now >= p.QuietStart && now < p.QuietEnd : now >= p.QuietStart || now < p.QuietEnd);
        var store = ids.Where(u => urgent || !prefs.TryGetValue(u, out var p) || p.On).ToArray();
        if (store.Length == 0) return 0;
        title = title.Length > 200 ? title[..200] : title;
        body = body is { Length: > 1000 } ? body[..1000] : body;
        await c.ExecuteAsync("""
            INSERT mtg.MeetingNotifications (RecipientUserId, MeetingId, [Type], Title, Body, LinkPath) VALUES (@u, @meetingId, @type, @title, @body, @link)
            """, store.Select(u => new { u, meetingId, type, title, body, link }));
        var live = store.Where(u => urgent || !prefs.TryGetValue(u, out var p) || !InQuiet(p)).ToArray();
        await push.ToUsersAsync(live, "notification.new", new { type, title });
        return store.Length;
    }

    // ---- Class channels --------------------------------------------------------------------------------------------
    /// <summary>
    /// Makes sure the division has its class channel (a chat GROUP) and that every active student and every faculty member
    /// assigned to the division in any current term is an active member; people no longer enrolled or assigned are removed.
    /// Coordinators/HODs are not added automatically, and private one-to-one chats are never touched.
    /// Returns the conversation id and the users added.
    /// </summary>
    public static async Task<(long ConversationId, List<long> Added, List<long> Removed)> SyncClassChannelAsync(IDbConnection c, int divisionId, long actorUserId, IDbTransaction tx)
    {
        var div = await c.QuerySingleAsync<(long? ConversationId, string Label)>("""
            SELECT d.ConversationId, CONCAT(co.Code, N' ', CASE d.YearOfStudy WHEN 1 THEN N'FY' WHEN 2 THEN N'SY' WHEN 3 THEN N'TY' ELSE CONCAT(N'Year ', d.YearOfStudy) END, N' ', d.Code) AS Label
            FROM acad.Divisions d JOIN acad.Courses co ON co.CourseId = d.CourseId WHERE d.DivisionId = @divisionId
            """, new { divisionId }, tx);
        var wanted = (await c.QueryAsync<(long UserId, bool IsFaculty)>("""
            SELECT u.UserId, CAST(0 AS BIT) AS IsFaculty FROM acad.Students s JOIN auth.Users u ON u.EmployeeId = s.EmployeeId AND u.IsActive = 1
            JOIN org.Employees e ON e.EmployeeId = s.EmployeeId AND e.IsActive = 1
            WHERE s.DivisionId = @divisionId AND s.IsActive = 1
            UNION
            SELECT u.UserId, CAST(1 AS BIT) FROM acad.SubjectAssignments a JOIN acad.Terms t ON t.TermId = a.TermId AND t.IsCurrent = 1
            JOIN auth.Users u ON u.EmployeeId = a.EmployeeId AND u.IsActive = 1
            WHERE a.DivisionId = @divisionId
            """, new { divisionId }, tx)).ToList();
        var faculty = wanted.Where(w => w.IsFaculty).Select(w => w.UserId).ToHashSet();
        var wantedIds = wanted.Select(w => w.UserId).ToHashSet();

        long cid;
        if (div.ConversationId is { } existing) cid = existing;
        else
        {
            cid = await c.QuerySingleAsync<long>("""
                INSERT chat.TRN_ChatConversation ([Type], [Name], [Description], CreatedByUserId) OUTPUT inserted.ConversationId
                VALUES ('GROUP', @name, N'Official class channel (managed by NMITD Smart Class).', @actorUserId)
                """, new { name = $"Class: {div.Label}", actorUserId }, tx);
            await c.ExecuteAsync("UPDATE acad.Divisions SET ConversationId = @cid WHERE DivisionId = @divisionId", new { cid, divisionId }, tx);
            await ChatEndpoints.SystemMessageAsync(c, tx, cid, $"Class channel for {div.Label} created");
        }
        var current = (await c.QueryAsync<(long UserId, string Role, DateTime? LeftUtc)>(
            "SELECT UserId, [Role], LeftUtc FROM chat.TRN_ChatConversationParticipant WHERE ConversationId = @cid", new { cid }, tx)).ToDictionary(p => p.UserId);
        var lastMessage = await c.ExecuteScalarAsync<long?>("SELECT LastMessageId FROM chat.TRN_ChatConversation WHERE ConversationId = @cid", new { cid }, tx) ?? 0;
        var added = new List<long>();
        foreach (var u in wantedIds)
        {
            var role = faculty.Contains(u) ? "ADMIN" : "MEMBER";
            if (!current.TryGetValue(u, out var p))
            {
                await c.ExecuteAsync("""
                    INSERT chat.TRN_ChatConversationParticipant (ConversationId, UserId, [Role], AddedByUserId, VisibleFromMessageId) VALUES (@cid, @u, @role, @actorUserId, @lastMessage)
                    """, new { cid, u, role, actorUserId, lastMessage }, tx);
                added.Add(u);
            }
            else if (p.LeftUtc is not null || p.Role != role)
            {
                await c.ExecuteAsync("""
                    UPDATE chat.TRN_ChatConversationParticipant SET LeftUtc = NULL, [Role] = @role,
                        VisibleFromMessageId = CASE WHEN LeftUtc IS NULL THEN VisibleFromMessageId ELSE @lastMessage END
                    WHERE ConversationId = @cid AND UserId = @u
                    """, new { cid, u, role, lastMessage }, tx);
                if (p.LeftUtc is not null) added.Add(u);
            }
        }
        // The creator (an administrator) stays only if they are a student/faculty of the class; everyone else not wanted leaves.
        var removed = current.Where(kv => kv.Value.LeftUtc is null && !wantedIds.Contains(kv.Key)).Select(kv => kv.Key).ToList();
        if (removed.Count > 0)
            await c.ExecuteAsync("UPDATE chat.TRN_ChatConversationParticipant SET LeftUtc = SYSUTCDATETIME() WHERE ConversationId = @cid AND UserId IN @removed",
                new { cid, removed }, tx);
        return (cid, added, removed);
    }

    // ---- Settings and students (V039) ------------------------------------------------------------------------------
    /// <summary>A numeric college setting from acad.Settings (e.g. ATTENDANCE_MIN_PERCENT), or the default when missing.</summary>
    public static async Task<decimal> SettingAsync(IDbConnection c, string key, decimal fallback, IDbTransaction? tx = null) =>
        decimal.TryParse(await c.QuerySingleOrDefaultAsync<string?>("SELECT Value FROM acad.Settings WHERE SettingKey = @key", new { key }, tx),
            NumberStyles.Number, CultureInfo.InvariantCulture, out var v) ? v : fallback;

    /// <summary>The caller's active student enrolment (StudentId, DivisionId), or null for staff.</summary>
    public static async Task<(int StudentId, int DivisionId)?> StudentOfAsync(IDbConnection c, long employeeId, IDbTransaction? tx = null)
    {
        var r = await c.QuerySingleOrDefaultAsync<(int StudentId, int DivisionId)>(
            "SELECT StudentId, DivisionId FROM acad.Students WHERE EmployeeId = @employeeId AND IsActive = 1", new { employeeId }, tx);
        return r.StudentId == 0 ? null : r;
    }

    /// <summary>Is the employee assigned to teach the subject (or any subject when null) in the division, in any current term?</summary>
    public static async Task<bool> TeachesAsync(IDbConnection c, long employeeId, int divisionId, int? subjectId = null) =>
        await c.ExecuteScalarAsync<int>("""
            SELECT COUNT(*) FROM acad.SubjectAssignments a JOIN acad.Terms t ON t.TermId = a.TermId AND t.IsCurrent = 1
            WHERE a.EmployeeId = @employeeId AND a.DivisionId = @divisionId AND (@subjectId IS NULL OR a.SubjectId = @subjectId)
            """, new { employeeId, divisionId, subjectId }) > 0;

    /// <summary>University-style grade for a percentage (pass mark from settings, default 40 %).</summary>
    public static string Grade(decimal percent, decimal pass) => percent switch
    {
        >= 90 => "O", >= 80 => "A+", >= 70 => "A", >= 60 => "B+", >= 50 => "B", >= 45 => "C",
        _ when percent >= pass => "P",
        _ => "F",
    };

    public static string YearLabel(int y) => y switch { 1 => "FY", 2 => "SY", 3 => "TY", _ => $"Y{y}" };

    /// <summary>SQL expression for a division label, given aliases d (acad.Divisions) and co (acad.Courses).</summary>
    public const string DivisionLabelSql =
        "CONCAT(co.Code, N' ', CASE d.YearOfStudy WHEN 1 THEN N'FY' WHEN 2 THEN N'SY' WHEN 3 THEN N'TY' ELSE CONCAT(N'Y', d.YearOfStudy) END, N'-', d.Code)";
}
