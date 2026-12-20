using System.Data;
using System.Security.Cryptography;
using Dapper;
using Microsoft.Data.SqlClient;
using NMITD.SmartClass.Api.Auth;
using NMITD.SmartClass.Api.Chat;
using NMITD.SmartClass.Api.Infrastructure;
using NMITD.SmartClass.Api.Meetings;
using NMITD.SmartClass.Api.Security;

namespace NMITD.SmartClass.Api.Academic;

/// <summary>
/// Day-to-day class operations (phases P3, P4, P7):
/// room search and booking (double-booking guard under UPDLOCK/HOLDLOCK, approval for special rooms, cancel, reschedule),
/// online classes (an existing-style meeting with the faculty as host and the class's students as the only invitees, announced in
/// the class channel as an INVITE card that carries no join credentials — joining goes through the normal signed-in meeting
/// room, which admits only participants), substitutions (ranked candidates, accept/decline, HOD approval) and lecture tracking
/// (completed/cancelled/rescheduled with remarks; editable for 7 days).
/// </summary>
public static class ClassOpsEndpoints
{
    public sealed record BookingInput(int? RoomId, string? Date, string? StartTime, string? EndTime, string? Purpose, int? DivisionId, int? SubjectId);
    public sealed record DecisionInput(string? Comment);
    public sealed record OnlineClassInput(int? DivisionId, int? SubjectId, string? Date, string? StartTime, string? EndTime, string? Title);
    public sealed record SubstitutionInput(string? Date, int? TimeSlotId, int? DivisionId, Guid? SubstituteEmployeeId, string? Reason);
    public sealed record LectureMarkInput(string? Date, int? TimeSlotId, int? DivisionId, string? Status, string? Remarks);

    const int LectureEditDays = 7;

    public static RouteGroupBuilder MapClassOpsEndpoints(this RouteGroupBuilder api)
    {
        var g = api.MapGroup("/acad");

        // ---- Rooms: search and booking ------------------------------------------------------------------------------
        g.MapGet("/rooms/search", async (string? date, string? start, string? end, int? capacity, string? facility, string? roomType, Db db) =>
        {
            var d = Acad.ParseDate(date); var s = Acad.ParseTime(start); var e = Acad.ParseTime(end);
            if (d is null || s is null || e is null || e <= s) return Problems.Create(400, "VALIDATION", "Choose the date and a start time before the end time.");
            using var c = await db.OpenAsync();
            var rooms = await c.QueryAsync("""
                SELECT r.RoomId AS id, r.Code AS code, r.Name AS name, r.RoomType AS roomType, r.Capacity AS capacity, r.Floor AS floor, r.RequiresApproval AS requiresApproval,
                       ISNULL(STUFF((SELECT ',' + f.FacilityCode FROM acad.RoomFacilities f WHERE f.RoomId = r.RoomId FOR XML PATH('')), 1, 1, ''), '') AS facilities
                FROM acad.Rooms r
                WHERE r.Status = 'ACTIVE' AND r.Capacity >= ISNULL(@capacity, 0) AND (@roomType IS NULL OR r.RoomType = @roomType)
                  AND (@facility IS NULL OR EXISTS (SELECT 1 FROM acad.RoomFacilities f WHERE f.RoomId = r.RoomId AND f.FacilityCode = @facility))
                  AND NOT EXISTS (SELECT 1 FROM acad.RoomBookings b WHERE b.RoomId = r.RoomId AND b.BookingDate = @d AND b.Status IN ('PENDING', 'APPROVED')
                                  AND b.StartTime < @e AND b.EndTime > @s)
                  AND NOT EXISTS (SELECT 1 FROM acad.TimetableEntries x JOIN acad.Timetables t ON t.TimetableId = x.TimetableId AND t.Status = 'PUBLISHED'
                                  JOIN acad.Terms tm ON tm.TermId = t.TermId AND @d BETWEEN tm.StartDate AND tm.EndDate
                                  JOIN acad.TimeSlots ts ON ts.TimeSlotId = x.TimeSlotId
                                  WHERE x.RoomId = r.RoomId AND x.DayOfWeek = @dow AND ts.StartTime < @e AND ts.EndTime > @s
                                    AND NOT EXISTS (SELECT 1 FROM acad.LectureLog l WHERE l.LectureDate = @d AND l.TimeSlotId = x.TimeSlotId AND l.DivisionId = t.DivisionId AND l.Status IN ('CANCELLED', 'RESCHEDULED')))
                ORDER BY r.Capacity, r.Code
                """, new { d, s, e, dow = Acad.Dow(d.Value), capacity, facility = string.IsNullOrWhiteSpace(facility) ? null : facility, roomType = string.IsNullOrWhiteSpace(roomType) ? null : roomType });
            var holiday = await c.QuerySingleOrDefaultAsync<string?>("SELECT TOP (1) Name FROM acad.Holidays WHERE HolidayDate = @d AND DepartmentId IS NULL", new { d });
            return Results.Ok(new
            {
                holiday,
                rooms = rooms.Select(r => new
                {
                    id = (int)r.id, code = (string)r.code, name = (string)r.name, roomType = (string)r.roomType, capacity = (int)r.capacity, floor = (string?)r.floor,
                    requiresApproval = (bool)r.requiresApproval, facilities = ((string)r.facilities).Split(',', StringSplitOptions.RemoveEmptyEntries),
                }),
            });
        }).RequireAnyPermission("rooms.book", "rooms.approve");

        g.MapPost("/bookings", (BookingInput i, Db db, ChatPush push, IClock clock, HttpContext ctx) => Book(i, null, db, push, clock, ctx)).RequirePermission("rooms.book");

        g.MapGet("/bookings", async (string? scope, string? status, Db db, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var me = await Acad.MeAsync(c, ctx);
            var all = scope == "all" && (ctx.User.Can("rooms.approve") || ctx.User.Can("academic.manage"));
            return Results.Ok(await c.QueryAsync($"""
                SELECT TOP (300) b.PublicId AS id, r.Code AS roomCode, r.Name AS roomName, CONVERT(char(10), b.BookingDate, 23) AS date,
                       CONVERT(char(5), b.StartTime, 108) AS startTime, CONVERT(char(5), b.EndTime, 108) AS endTime, b.Purpose AS purpose, b.Status AS status,
                       e.DisplayName AS bookedBy, CASE WHEN d.DivisionId IS NULL THEN NULL ELSE {Acad.DivisionLabelSql} END AS division, s.Code AS subjectCode,
                       b.DecisionComment AS decisionComment, b.CreatedUtc AS createdUtc, CAST(CASE WHEN b.BookedByEmployeeId = @mine THEN 1 ELSE 0 END AS BIT) AS isMine
                FROM acad.RoomBookings b JOIN acad.Rooms r ON r.RoomId = b.RoomId JOIN org.Employees e ON e.EmployeeId = b.BookedByEmployeeId
                LEFT JOIN acad.Divisions d ON d.DivisionId = b.DivisionId LEFT JOIN acad.Courses co ON co.CourseId = d.CourseId LEFT JOIN acad.Subjects s ON s.SubjectId = b.SubjectId
                WHERE (@all = 1 OR b.BookedByEmployeeId = @mine) AND (@status IS NULL OR b.Status = @status)
                ORDER BY b.BookingDate DESC, b.StartTime DESC
                """, new { all, mine = me?.EmployeeId ?? -1, status = string.IsNullOrWhiteSpace(status) ? null : status }));
        }).RequireAnyPermission("rooms.book", "rooms.approve");

        g.MapPost("/bookings/{id:guid}/{action:regex(^(approve|reject)$)}", async (Guid id, string action, DecisionInput i, Db db, ChatPush push, IClock clock, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var b = await c.QuerySingleOrDefaultAsync<(int BookingId, string Status, long BookedBy, string Room, DateTime Date)>(
                "SELECT b.BookingId, b.Status, b.BookedByEmployeeId AS BookedBy, r.Code AS Room, b.BookingDate AS Date FROM acad.RoomBookings b JOIN acad.Rooms r ON r.RoomId = b.RoomId WHERE b.PublicId = @id", new { id });
            if (b.BookingId == 0) return Db_.NotFound("Booking");
            if (b.Status != "PENDING") return Db_.Conflict("Only a pending booking can be approved or rejected.");
            if (action == "reject" && string.IsNullOrWhiteSpace(i.Comment)) return Problems.Create(400, "VALIDATION", "Say why the booking is rejected.");
            var status = action == "approve" ? "APPROVED" : "REJECTED";
            await c.ExecuteAsync("""
                UPDATE acad.RoomBookings SET Status = @status, DecisionByUserId = @user, DecisionUtc = SYSUTCDATETIME(), DecisionComment = @comment WHERE BookingId = @BookingId AND Status = 'PENDING'
                """, new { status, user = ctx.User.UserId(), comment = Trim(i.Comment, 500), b.BookingId });
            await Audit.WriteAsync(c, "USER", ctx.User.UserId(), $"ROOM_BOOKING_{status}", "RoomBooking", id.ToString(), $"Booking of {b.Room} {status.ToLowerInvariant()}", ClientInfo.From(ctx).Ip);
            await Acad.NotifyAsync(c, push, clock, await Acad.UserIdsOfEmployeesAsync(c, [b.BookedBy]), "BOOKING", $"Your booking of {b.Room} on {b.Date:dd MMM} was {status.ToLowerInvariant()}",
                i.Comment, "/academic/rooms");
            return Results.NoContent();
        }).RequirePermission("rooms.approve");

        g.MapPost("/bookings/{id:guid}/cancel", async (Guid id, Db db, ChatPush push, IClock clock, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var me = await Acad.MeAsync(c, ctx);
            var n = await c.ExecuteAsync("""
                UPDATE acad.RoomBookings SET Status = 'CANCELLED', DecisionByUserId = @user, DecisionUtc = SYSUTCDATETIME()
                WHERE PublicId = @id AND Status IN ('PENDING', 'APPROVED') AND (BookedByEmployeeId = @mine OR @approver = 1)
                """, new { id, user = ctx.User.UserId(), mine = me?.EmployeeId ?? -1, approver = ctx.User.Can("rooms.approve") });
            if (n == 0) return Db_.NotFound("Active booking of yours");
            await Audit.WriteAsync(c, "USER", ctx.User.UserId(), "ROOM_BOOKING_CANCELLED", "RoomBooking", id.ToString(), "Booking cancelled", ClientInfo.From(ctx).Ip);
            return Results.NoContent();
        }).RequireAnyPermission("rooms.book", "rooms.approve");

        g.MapPost("/bookings/{id:guid}/reschedule", async (Guid id, BookingInput i, Db db, ChatPush push, IClock clock, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var me = await Acad.MeAsync(c, ctx);
            var old = await c.QuerySingleOrDefaultAsync<(int BookingId, int RoomId, string Purpose, int? DivisionId, int? SubjectId)>("""
                SELECT BookingId, RoomId, Purpose, DivisionId, SubjectId FROM acad.RoomBookings WHERE PublicId = @id AND Status IN ('PENDING', 'APPROVED') AND BookedByEmployeeId = @mine
                """, new { id, mine = me?.EmployeeId ?? -1 });
            if (old.BookingId == 0) return Db_.NotFound("Active booking of yours");
            return await Book(new BookingInput(i.RoomId ?? old.RoomId, i.Date, i.StartTime, i.EndTime, i.Purpose ?? old.Purpose, i.DivisionId ?? old.DivisionId, i.SubjectId ?? old.SubjectId),
                old.BookingId, db, push, clock, ctx);
        }).RequirePermission("rooms.book");

        // ---- Online classes ------------------------------------------------------------------------------------------
        g.MapPost("/online-classes", (OnlineClassInput i, Db db, ChatEndpoints.ChatServices chat, IClock clock, HttpContext ctx) => CreateOnlineClass(i, db, chat, clock, ctx))
            .RequireAnyPermission("rooms.book", "lectures.track");
        g.MapGet("/online-classes", async (Db db, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var me = await Acad.MeAsync(c, ctx);
            if (me is null) return Acad.NotLinked();
            return Results.Ok(await c.QueryAsync($"""
                SELECT TOP (100) oc.PublicId AS id, m.PublicId AS meetingId, m.Title AS title, m.[Status] AS meetingStatus, m.ScheduledStartUtc AS startUtc, m.ScheduledEndUtc AS endUtc,
                       {Acad.DivisionLabelSql} AS division, s.Name AS subjectName, e.DisplayName AS facultyName, oc.RevokedUtc AS revokedUtc, oc.LinkExpiresUtc AS expiresUtc
                FROM acad.OnlineClasses oc JOIN mtg.Meetings m ON m.MeetingId = oc.MeetingId JOIN acad.Divisions d ON d.DivisionId = oc.DivisionId
                JOIN acad.Courses co ON co.CourseId = d.CourseId JOIN org.Employees e ON e.EmployeeId = oc.EmployeeId LEFT JOIN acad.Subjects s ON s.SubjectId = oc.SubjectId
                WHERE oc.EmployeeId = @emp OR EXISTS (SELECT 1 FROM acad.Students st WHERE st.EmployeeId = @emp AND st.DivisionId = oc.DivisionId AND st.IsActive = 1)
                ORDER BY m.ScheduledStartUtc DESC
                """, new { emp = me.EmployeeId }));
        }).RequireSession();
        g.MapGet("/online-classes/{id:guid}", (Guid id, Db db, IClock clock, HttpContext ctx) => OnlineClassStatus(id, db, clock, ctx)).RequireSession();
        g.MapPost("/online-classes/{id:guid}/revoke", async (Guid id, Db db, ChatEndpoints.ChatServices chat, IClock clock, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var me = await Acad.MeAsync(c, ctx);
            var oc = await c.QuerySingleOrDefaultAsync<(int OnlineClassId, long MeetingId, long EmployeeId, int DivisionId, DateTime? RevokedUtc, long? ConversationId, string Title)>("""
                SELECT oc.OnlineClassId, oc.MeetingId, oc.EmployeeId, oc.DivisionId, oc.RevokedUtc, oc.ConversationId, m.Title
                FROM acad.OnlineClasses oc JOIN mtg.Meetings m ON m.MeetingId = oc.MeetingId WHERE oc.PublicId = @id
                """, new { id });
            if (oc.OnlineClassId == 0) return Db_.NotFound("Online class");
            if (oc.EmployeeId != me?.EmployeeId && !ctx.User.Can("academic.manage")) return Acad.Forbidden("Only the faculty member who created the class can revoke it.");
            if (oc.RevokedUtc is not null) return Results.NoContent();
            using (var tx = c.BeginTransaction())
            {
                await c.ExecuteAsync("UPDATE acad.OnlineClasses SET RevokedUtc = SYSUTCDATETIME() WHERE OnlineClassId = @OnlineClassId", new { oc.OnlineClassId }, tx);
                await c.ExecuteAsync("UPDATE mtg.Meetings SET [Status] = 'CANCELLED', ModifiedUtc = SYSUTCDATETIME(), ModifiedByUserId = @user WHERE MeetingId = @MeetingId AND [Status] IN ('SCHEDULED', 'DRAFT')",
                    new { oc.MeetingId, user = ctx.User.UserId() }, tx);
                if (oc.ConversationId is { } cid) await ChatEndpoints.SystemMessageAsync(c, tx, cid, $"Online class \"{oc.Title}\" was cancelled");
                await Audit.WriteAsync(c, "USER", ctx.User.UserId(), "ONLINE_CLASS_REVOKED", "OnlineClass", id.ToString(), "Online class revoked", ClientInfo.From(ctx).Ip, tx);
                tx.Commit();
            }
            if (oc.ConversationId is { } conv) await ChatEndpoints.PushLastSystemMessageAsync(c, chat, conv);
            await Acad.NotifyAsync(c, chat.Push, clock, await Acad.StudentUserIdsAsync(c, oc.DivisionId), "CLASS_INVITE", $"Online class cancelled: {oc.Title}", null, "/academic/online-classes");
            return Results.NoContent();
        }).RequireSession();

        // ---- Substitutions --------------------------------------------------------------------------------------------
        g.MapGet("/substitutions/candidates", (string? date, int? timeSlotId, int? divisionId, Db db, HttpContext ctx) => Candidates(date, timeSlotId, divisionId, db, ctx))
            .RequireAnyPermission("substitution.request", "substitution.approve");
        g.MapGet("/substitutions", async (string? scope, Db db, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var me = await Acad.MeAsync(c, ctx);
            var approver = ctx.User.Can("substitution.approve");
            return Results.Ok(await c.QueryAsync($"""
                SELECT TOP (200) x.PublicId AS id, x.Code AS code, CONVERT(char(10), x.LectureDate, 23) AS date, ts.Label AS slotLabel, CONVERT(char(5), ts.StartTime, 108) AS startTime,
                       {Acad.DivisionLabelSql} AS division, s.Code AS subjectCode, s.Name AS subjectName, o.DisplayName AS originalFaculty, sub.DisplayName AS substituteFaculty,
                       x.Reason AS reason, x.Status AS status, x.Score AS score, x.DecisionComment AS decisionComment, x.RequestedUtc AS requestedUtc,
                       CAST(CASE WHEN x.SubstituteEmployeeId = @mine THEN 1 ELSE 0 END AS BIT) AS isMeSubstitute,
                       CAST(CASE WHEN x.OriginalEmployeeId = @mine THEN 1 ELSE 0 END AS BIT) AS isMeOriginal
                FROM acad.Substitutions x JOIN acad.TimeSlots ts ON ts.TimeSlotId = x.TimeSlotId JOIN acad.Divisions d ON d.DivisionId = x.DivisionId
                JOIN acad.Courses co ON co.CourseId = d.CourseId JOIN acad.Subjects s ON s.SubjectId = x.SubjectId
                JOIN org.Employees o ON o.EmployeeId = x.OriginalEmployeeId LEFT JOIN org.Employees sub ON sub.EmployeeId = x.SubstituteEmployeeId
                WHERE x.OriginalEmployeeId = @mine OR x.SubstituteEmployeeId = @mine OR (@approver = 1 AND (@scope = 'all' OR x.Status = 'ACCEPTED'))
                ORDER BY x.LectureDate DESC, ts.SortOrder
                """, new { mine = me?.EmployeeId ?? -1, approver, scope }));
        }).RequireAnyPermission("substitution.request", "substitution.approve");
        g.MapPost("/substitutions", (SubstitutionInput i, Db db, ChatPush push, IClock clock, HttpContext ctx) => RequestSubstitution(i, db, push, clock, ctx))
            .RequireAnyPermission("substitution.request", "substitution.approve");
        g.MapPost("/substitutions/{id:guid}/{action:regex(^(accept|decline|approve|reject|cancel)$)}",
            (Guid id, string action, DecisionInput i, Db db, ChatPush push, IClock clock, HttpContext ctx) => SubstitutionAction(id, action, i, db, push, clock, ctx))
            .RequireAnyPermission("substitution.request", "substitution.approve");

        // ---- Lecture tracking -----------------------------------------------------------------------------------------
        g.MapPost("/lectures/mark", (LectureMarkInput i, Db db, ChatPush push, IClock clock, HttpContext ctx) => MarkLecture(i, db, push, clock, ctx))
            .RequireAnyPermission("lectures.track", "academic.manage");
        g.MapGet("/lectures", async (string? from, string? to, int? divisionId, Guid? employeeId, Db db, IClock clock, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var me = await Acad.MeAsync(c, ctx);
            var wide = ctx.User.Can("analytics.view") || ctx.User.Can("academic.manage");
            var f = Acad.ParseDate(from) ?? Acad.TodayLocal(clock).AddDays(-30);
            var t = Acad.ParseDate(to) ?? Acad.TodayLocal(clock);
            long? emp = employeeId is null ? null : await c.QuerySingleOrDefaultAsync<long?>("SELECT EmployeeId FROM org.Employees WHERE PublicId = @employeeId", new { employeeId });
            if (!wide) emp = me?.EmployeeId ?? -1;
            return Results.Ok(await c.QueryAsync($"""
                SELECT TOP (1000) CONVERT(char(10), l.LectureDate, 23) AS date, ts.Label AS slotLabel, {Acad.DivisionLabelSql} AS division, s.Code AS subjectCode,
                       e.DisplayName AS facultyName, r.Code AS roomCode, l.Source AS source, l.Status AS status, l.Remarks AS remarks, l.MarkedUtc AS markedUtc
                FROM acad.LectureLog l JOIN acad.TimeSlots ts ON ts.TimeSlotId = l.TimeSlotId JOIN acad.Divisions d ON d.DivisionId = l.DivisionId
                JOIN acad.Courses co ON co.CourseId = d.CourseId JOIN acad.Subjects s ON s.SubjectId = l.SubjectId JOIN org.Employees e ON e.EmployeeId = l.EmployeeId
                LEFT JOIN acad.Rooms r ON r.RoomId = l.RoomId
                WHERE l.LectureDate BETWEEN @f AND @t AND (@divisionId IS NULL OR l.DivisionId = @divisionId) AND (@emp IS NULL OR l.EmployeeId = @emp)
                ORDER BY l.LectureDate DESC, ts.SortOrder
                """, new { f, t, divisionId, emp }));
        }).RequireAnyPermission("lectures.track", "analytics.view", "academic.manage");

        return g;
    }

    static string? Trim(string? s, int max) => string.IsNullOrWhiteSpace(s) ? null : s.Trim().Length > max ? s.Trim()[..max] : s.Trim();

    // ---- Booking -----------------------------------------------------------------------------------------------------
    static async Task<IResult> Book(BookingInput i, int? rescheduleFrom, Db db, ChatPush push, IClock clock, HttpContext ctx)
    {
        var v = new Validator();
        var d = Acad.ParseDate(i.Date); var s = Acad.ParseTime(i.StartTime); var e = Acad.ParseTime(i.EndTime);
        if (d is null) v.Add("date", "Choose the date.");
        if (s is null) v.Add("startTime", "Choose the start time.");
        if (e is null || (s is not null && e <= s)) v.Add("endTime", "The end time must be after the start time.");
        if (i.RoomId is null) v.Add("roomId", "Choose a room.");
        var purpose = v.Required("purpose", i.Purpose, 200, "Purpose");
        if (d is not null && d < Acad.TodayLocal(clock)) v.Add("date", "The date is in the past.");
        if (!v.IsValid) return v.Problem();
        using var c = await db.OpenAsync();
        var me = await Acad.MeAsync(c, ctx);
        if (me is null) return Acad.NotLinked();
        var room = await c.QuerySingleOrDefaultAsync<(string Code, string Status, bool RequiresApproval, long? DepartmentId)>(
            "SELECT Code, Status, RequiresApproval, DepartmentId FROM acad.Rooms WHERE RoomId = @RoomId", i);
        if (room.Code is null) return Db_.NotFound("Room");
        if (room.Status != "ACTIVE") return Db_.Conflict($"Room {room.Code} is {room.Status.ToLowerInvariant()} and cannot be booked.");
        if (await c.QuerySingleOrDefaultAsync<string?>("SELECT TOP (1) Name FROM acad.Holidays WHERE HolidayDate = @d AND (DepartmentId IS NULL OR DepartmentId = @dept)", new { d, dept = me.DepartmentId }) is { } hol)
            return Db_.Conflict($"{d:dd MMM yyyy} is a holiday ({hol}).");
        var status = room.RequiresApproval && !ctx.User.Can("rooms.approve") ? "PENDING" : "APPROVED";
        Guid publicId;
        using (var tx = c.BeginTransaction(IsolationLevel.Serializable))
        {
            // Double-booking guard: range lock on the room's bookings for the day, then the overlap check, then the insert.
            var clash = await RoomClashAsync(c, tx, i.RoomId!.Value, d!.Value, s!.Value, e!.Value, rescheduleFrom);
            if (clash is not null) return Db_.Conflict($"Room {room.Code} is already booked at that time ({clash}). Search again for a free room, or create an online class.");
            publicId = await c.QuerySingleAsync<Guid>("""
                INSERT acad.RoomBookings (RoomId, BookingDate, StartTime, EndTime, Purpose, DivisionId, SubjectId, BookedByEmployeeId, Status, RescheduledFromId,
                    DecisionByUserId, DecisionUtc)
                OUTPUT inserted.PublicId
                VALUES (@RoomId, @d, @s, @e, @purpose, @DivisionId, @SubjectId, @emp, @status, @rescheduleFrom,
                    CASE WHEN @status = 'APPROVED' THEN @user END, CASE WHEN @status = 'APPROVED' THEN SYSUTCDATETIME() END)
                """, new { i.RoomId, d, s, e, purpose, i.DivisionId, i.SubjectId, emp = me.EmployeeId, status, rescheduleFrom, user = me.UserId }, tx);
            if (rescheduleFrom is not null)
                await c.ExecuteAsync("UPDATE acad.RoomBookings SET Status = 'CANCELLED', DecisionByUserId = @user, DecisionUtc = SYSUTCDATETIME(), DecisionComment = N'Rescheduled' WHERE BookingId = @rescheduleFrom",
                    new { rescheduleFrom, user = me.UserId }, tx);
            await Audit.WriteAsync(c, "USER", me.UserId, rescheduleFrom is null ? "ROOM_BOOKED" : "ROOM_BOOKING_RESCHEDULED", "RoomBooking", publicId.ToString(),
                $"Room {room.Code} {d:yyyy-MM-dd} {s:hh\\:mm}-{e:hh\\:mm} ({status})", ClientInfo.From(ctx).Ip, tx, newValues: i);
            tx.Commit();
        }
        if (status == "PENDING")
            await Acad.NotifyAsync(c, push, clock, await Acad.UsersWithPermissionAsync(c, "rooms.approve", room.DepartmentId), "BOOKING",
                $"Room booking waiting for approval: {room.Code}", $"{me.Name} • {d:dd MMM} {s:hh\\:mm}-{e:hh\\:mm} • {purpose}", "/academic/rooms", exceptUserId: me.UserId);
        else if (i.DivisionId is { } div)
            await Acad.NotifyAsync(c, push, clock, await Acad.StudentUserIdsAsync(c, div), "ROOM_CHANGE", $"Class in {room.Code} on {d:dd MMM} at {s:hh\\:mm}", purpose, "/my-timetable");
        return Results.Json(new { id = publicId, status }, statusCode: 201);
    }

    /// <summary>
    /// Double-booking guard used by room bookings and event approval. Call inside a SERIALIZABLE transaction: the bookings of the
    /// room for the day are range-locked (UPDLOCK, HOLDLOCK) so a concurrent booking waits, then the overlap is checked against
    /// bookings and published timetable lectures (cancelled/rescheduled lectures free the room). Returns a description of the clash, or null.
    /// </summary>
    internal static async Task<string?> RoomClashAsync(IDbConnection c, IDbTransaction tx, int roomId, DateTime d, TimeSpan s, TimeSpan e, int? excludeBookingId = null)
    {
        var clash = await c.QuerySingleOrDefaultAsync<string?>("""
            SELECT TOP (1) CONCAT(CONVERT(char(5), StartTime, 108), N'-', CONVERT(char(5), EndTime, 108), N' ', Purpose)
            FROM acad.RoomBookings WITH (UPDLOCK, HOLDLOCK)
            WHERE RoomId = @roomId AND BookingDate = @d AND Status IN ('PENDING', 'APPROVED') AND StartTime < @e AND EndTime > @s AND BookingId <> ISNULL(@excludeBookingId, 0)
            """, new { roomId, d, s, e, excludeBookingId }, tx);
        return clash ?? await c.QuerySingleOrDefaultAsync<string?>("""
            SELECT TOP (1) CONCAT(N'timetable lecture ', CONVERT(char(5), ts.StartTime, 108), N'-', CONVERT(char(5), ts.EndTime, 108))
            FROM acad.TimetableEntries x JOIN acad.Timetables t ON t.TimetableId = x.TimetableId AND t.Status = 'PUBLISHED'
            JOIN acad.Terms tm ON tm.TermId = t.TermId AND @d BETWEEN tm.StartDate AND tm.EndDate JOIN acad.TimeSlots ts ON ts.TimeSlotId = x.TimeSlotId
            WHERE x.RoomId = @roomId AND x.DayOfWeek = @dow AND ts.StartTime < @e AND ts.EndTime > @s
              AND NOT EXISTS (SELECT 1 FROM acad.LectureLog l WHERE l.LectureDate = @d AND l.TimeSlotId = x.TimeSlotId AND l.DivisionId = t.DivisionId AND l.Status IN ('CANCELLED', 'RESCHEDULED'))
            """, new { roomId, d, s, e, dow = Acad.Dow(d) }, tx);
    }

    // ---- Online classes ----------------------------------------------------------------------------------------------
    static async Task<IResult> CreateOnlineClass(OnlineClassInput i, Db db, ChatEndpoints.ChatServices chat, IClock clock, HttpContext ctx)
    {
        var v = new Validator();
        var d = Acad.ParseDate(i.Date); var s = Acad.ParseTime(i.StartTime); var e = Acad.ParseTime(i.EndTime);
        if (i.DivisionId is null) v.Add("divisionId", "Choose the class.");
        if (d is null) v.Add("date", "Choose the date.");
        if (s is null) v.Add("startTime", "Choose the start time.");
        if (e is null || (s is not null && e <= s)) v.Add("endTime", "The end time must be after the start time.");
        if (!v.IsValid) return v.Problem();
        var startUtc = Acad.LocalToUtc(d!.Value, s!.Value);
        var endUtc = Acad.LocalToUtc(d.Value, e!.Value);
        if (endUtc <= clock.UtcNow) return Problems.Create(400, "VALIDATION", "The class has already ended at that time.");
        if ((endUtc - startUtc).TotalHours > 6) return Problems.Create(400, "VALIDATION", "An online class can last at most 6 hours.");

        using var c = await db.OpenAsync();
        var me = await Acad.MeAsync(c, ctx);
        if (me is null) return Acad.NotLinked();
        if (me.PersonType == "STUDENT") return Acad.Forbidden("Only faculty can create online classes.");
        var div = await c.QuerySingleOrDefaultAsync<(int DivisionId, string Label, long DepartmentId)>($"""
            SELECT d.DivisionId, {Acad.DivisionLabelSql} AS Label, co.DepartmentId FROM acad.Divisions d JOIN acad.Courses co ON co.CourseId = d.CourseId WHERE d.DivisionId = @id AND d.IsActive = 1
            """, new { id = i.DivisionId });
        if (div.DivisionId == 0) return Db_.NotFound("Class");
        var teaches = await c.ExecuteScalarAsync<int>("""
            SELECT COUNT(*) FROM acad.SubjectAssignments a JOIN acad.Terms t ON t.TermId = a.TermId AND t.IsCurrent = 1
            WHERE a.DivisionId = @DivisionId AND a.EmployeeId = @emp AND (@subjectId IS NULL OR a.SubjectId = @subjectId)
            """, new { div.DivisionId, emp = me.EmployeeId, subjectId = i.SubjectId }) > 0;
        if (!teaches && !ctx.User.Can("academic.manage") && !ctx.User.Can("timetable.edit"))
            return Acad.Forbidden("You can create online classes only for classes (and subjects) assigned to you this term.");
        var subject = i.SubjectId is null ? null : await c.QuerySingleOrDefaultAsync<string?>("SELECT Name FROM acad.Subjects WHERE SubjectId = @id", new { id = i.SubjectId });
        var title = Trim(i.Title, 200) ?? $"{subject ?? "Online class"} — {div.Label}";
        var studentEmployees = (await c.QueryAsync<long>("""
            SELECT s.EmployeeId FROM acad.Students s JOIN org.Employees e ON e.EmployeeId = s.EmployeeId AND e.IsActive = 1 WHERE s.DivisionId = @DivisionId AND s.IsActive = 1
            """, new { div.DivisionId })).ToList();

        long meetingId = 0; Guid meetingPublicId = default; int onlineClassId; Guid onlineClassPublicId; long conversationId;
        using (var tx = c.BeginTransaction())
        {
            for (var attempt = 0; meetingId == 0; attempt++)
            {
                var code = MeetingMessaging.NewMeetingCode(clock.UtcNow);
                try
                {
                    (meetingId, meetingPublicId) = await c.QuerySingleAsync<(long, Guid)>("""
                        INSERT mtg.Meetings (MeetingCode, Title, Category, CreatedByEmployeeId, HostEmployeeId, DepartmentId, ScheduledStartUtc, ScheduledEndUtc, TimeZoneId, [Status],
                            RecordingPolicy, WaitingRoomEnabled, LiveKitRoomName, MeetingKind, IsAudioOnly, CreatedByUserId)
                        OUTPUT inserted.MeetingId, inserted.PublicId
                        VALUES (@code, @title, 'TRAINING', @emp, @emp, @dept, @startUtc, @endUtc, @tz, 'SCHEDULED', 'NONE', 1, @room, 'SCHEDULED', 0, @user)
                        """, new { code, title, emp = me.EmployeeId, dept = div.DepartmentId, startUtc, endUtc, tz = Acad.TimeZoneId, room = MeetingMessaging.NewOpaqueId("oic_", 16), user = me.UserId }, tx);
                }
                catch (SqlException ex) when (ex.IsUniqueViolation() && ex.Message.Contains("MeetingCode") && attempt < 5) { }
            }
            await c.ExecuteAsync("""
                INSERT mtg.MeetingParticipants (MeetingId, ParticipantType, EmployeeId, [Role], ResponseStatus, LiveKitIdentity, CanScreenShare, CreatedByUserId)
                VALUES (@meetingId, 'EMPLOYEE', @emp, 'HOST', 'ACCEPTED', @identity, 1, @user)
                """, new { meetingId, emp = me.EmployeeId, identity = MeetingMessaging.NewOpaqueId("p_", 12), user = me.UserId }, tx);
            // Students: invited attendees (only they and the host can join; screen share off by default, the host can allow it).
            await c.ExecuteAsync("""
                INSERT mtg.MeetingParticipants (MeetingId, ParticipantType, EmployeeId, [Role], ResponseStatus, LiveKitIdentity, CanScreenShare, CreatedByUserId)
                VALUES (@meetingId, 'EMPLOYEE', @emp, 'ATTENDEE', 'PENDING', @identity, 0, @user)
                """, studentEmployees.Where(x => x != me.EmployeeId).Select(x => new { meetingId, emp = x, identity = MeetingMessaging.NewOpaqueId("p_", 12), user = me.UserId }), tx);
            (onlineClassId, onlineClassPublicId) = await c.QuerySingleAsync<(int, Guid)>("""
                INSERT acad.OnlineClasses (MeetingId, DivisionId, SubjectId, EmployeeId, LinkExpiresUtc) OUTPUT inserted.OnlineClassId, inserted.PublicId
                VALUES (@meetingId, @DivisionId, @subjectId, @emp, DATEADD(MINUTE, 30, @endUtc))
                """, new { meetingId, div.DivisionId, subjectId = i.SubjectId, emp = me.EmployeeId, endUtc }, tx);
            (conversationId, _, _) = await Acad.SyncClassChannelAsync(c, div.DivisionId, me.UserId, tx);
            await c.ExecuteAsync("UPDATE acad.OnlineClasses SET ConversationId = @conversationId WHERE OnlineClassId = @onlineClassId", new { conversationId, onlineClassId }, tx);
            await Audit.WriteAsync(c, "USER", me.UserId, "ONLINE_CLASS_CREATED", "OnlineClass", onlineClassPublicId.ToString(), $"Online class for {div.Label} at {d:yyyy-MM-dd} {s:hh\\:mm}",
                ClientInfo.From(ctx).Ip, tx, newValues: new { div.DivisionId, i.SubjectId, students = studentEmployees.Count });
            tx.Commit();
        }

        // The invitation card: metadata only, no meeting code, token or link. The card fetches live status and joins via the room page.
        Guid? messageId = null;
        var chatMe = await ChatAccess.LoadMeAsync(c, me.UserId);
        var convPublic = await c.ExecuteScalarAsync<Guid>("SELECT PublicId FROM chat.TRN_ChatConversation WHERE ConversationId = @conversationId", new { conversationId });
        var membership = chatMe is null ? null : await ChatAccess.MemberAsync(c, convPublic, me.UserId);
        if (chatMe is not null && membership is not null && await ChatAccess.EnabledAsync(c, chat.Cache))
        {
            var body = Db_.Json(new
            {
                type = "online_class", onlineClassId = onlineClassPublicId, meetingId = meetingPublicId, title, subject, faculty = me.Name, division = div.Label,
                startUtc, endUtc, expiresUtc = endUtc.AddMinutes(30),
            });
            var r = await ChatEndpoints.InsertMessageAsync(c, chat, chatMe, membership, "INVITE", body, null, null, false,
                async (tx, mid) => await c.ExecuteAsync("UPDATE acad.OnlineClasses SET MessageId = @mid WHERE OnlineClassId = @onlineClassId", new { mid, onlineClassId }, tx));
            messageId = r.Message?.Id;
        }
        await Acad.NotifyAsync(c, chat.Push, clock, await Acad.StudentUserIdsAsync(c, div.DivisionId), "CLASS_INVITE", $"Online class: {title}",
            $"{me.Name} • {d:ddd dd MMM} {s:hh\\:mm}-{e:hh\\:mm}", $"/meetings/{meetingPublicId}", meetingId);
        return Results.Json(new { id = onlineClassPublicId, meetingId = meetingPublicId, conversationId = convPublic, messageId, invited = studentEmployees.Count }, statusCode: 201);
    }

    static async Task<IResult> OnlineClassStatus(Guid id, Db db, IClock clock, HttpContext ctx)
    {
        using var c = await db.OpenAsync();
        var me = await Acad.MeAsync(c, ctx);
        if (me is null) return Acad.NotLinked();
        var r = await c.QuerySingleOrDefaultAsync<(Guid MeetingId, string Title, string MeetingStatus, DateTime StartUtc, DateTime EndUtc, DateTime ExpiresUtc, DateTime? RevokedUtc,
            string Division, string? Subject, string Faculty, long EmployeeId, bool IsParticipant)>($"""
            SELECT m.PublicId AS MeetingId, m.Title, m.[Status] AS MeetingStatus, m.ScheduledStartUtc AS StartUtc, m.ScheduledEndUtc AS EndUtc, oc.LinkExpiresUtc AS ExpiresUtc, oc.RevokedUtc,
                   {Acad.DivisionLabelSql} AS Division, s.Name AS Subject, e.DisplayName AS Faculty, oc.EmployeeId,
                   CAST(CASE WHEN EXISTS (SELECT 1 FROM mtg.MeetingParticipants p WHERE p.MeetingId = m.MeetingId AND p.EmployeeId = @emp) THEN 1 ELSE 0 END AS BIT) AS IsParticipant
            FROM acad.OnlineClasses oc JOIN mtg.Meetings m ON m.MeetingId = oc.MeetingId JOIN acad.Divisions d ON d.DivisionId = oc.DivisionId
            JOIN acad.Courses co ON co.CourseId = d.CourseId JOIN org.Employees e ON e.EmployeeId = oc.EmployeeId LEFT JOIN acad.Subjects s ON s.SubjectId = oc.SubjectId
            WHERE oc.PublicId = @id
            """, new { id, emp = me.EmployeeId });
        if (r.Title is null || (!r.IsParticipant && !ctx.User.Can("academic.manage"))) return Db_.NotFound("Online class");
        var now = clock.UtcNow;
        var state = r.RevokedUtc is not null || r.MeetingStatus == "CANCELLED" ? "CANCELLED"
            : r.MeetingStatus is "COMPLETED" or "EXPIRED" or "INCOMPLETE" || now > r.ExpiresUtc ? "ENDED"
            : r.MeetingStatus == "LIVE" ? "LIVE"
            : "SCHEDULED";
        return Results.Ok(new
        {
            id, meetingId = r.MeetingId, title = r.Title, subject = r.Subject, division = r.Division, faculty = r.Faculty, startUtc = r.StartUtc, endUtc = r.EndUtc,
            expiresUtc = r.ExpiresUtc, state, isHost = r.EmployeeId == me.EmployeeId, canJoin = r.IsParticipant && state is "LIVE" or "SCHEDULED",
        });
    }

    // ---- Substitutions -----------------------------------------------------------------------------------------------
    static async Task<IResult> Candidates(string? date, int? timeSlotId, int? divisionId, Db db, HttpContext ctx)
    {
        var d = Acad.ParseDate(date);
        if (d is null || timeSlotId is null || divisionId is null) return Problems.Create(400, "VALIDATION", "Choose the lecture (date, period and class).");
        using var c = await db.OpenAsync();
        var lecture = (await TimetableEndpoints.LecturesOnAsync(c, d.Value, null, divisionId)).FirstOrDefault(l => (int)l.timeSlotId == timeSlotId);
        if (lecture is null) return Db_.NotFound("Timetable lecture on that date");
        int subjectId = lecture.subjectId;
        var originalEmp = await c.QuerySingleAsync<long>("SELECT EmployeeId FROM org.Employees WHERE PublicId = @id", new { id = (Guid)lecture.employeeId });
        var dow = Acad.Dow(d.Value);
        var rows = await c.QueryAsync<(Guid EmployeeId, string Name, string Department, bool SameSubject, bool SameCourse, bool SameDept, int DayLoad, bool Busy, string? Unavailable)>("""
            WITH faculty AS (
                SELECT DISTINCT a.EmployeeId FROM acad.SubjectAssignments a JOIN acad.Terms t ON t.TermId = a.TermId AND t.IsCurrent = 1)
            SELECT e.PublicId AS EmployeeId, e.DisplayName AS Name, dp.Name AS Department,
                   CAST(CASE WHEN EXISTS (SELECT 1 FROM acad.SubjectAssignments a WHERE a.EmployeeId = e.EmployeeId AND a.SubjectId = @subjectId) THEN 1 ELSE 0 END AS BIT) AS SameSubject,
                   CAST(CASE WHEN EXISTS (SELECT 1 FROM acad.SubjectAssignments a JOIN acad.Subjects s1 ON s1.SubjectId = a.SubjectId JOIN acad.Subjects s2 ON s2.SubjectId = @subjectId
                                          WHERE a.EmployeeId = e.EmployeeId AND s1.CourseId = s2.CourseId) THEN 1 ELSE 0 END AS BIT) AS SameCourse,
                   CAST(CASE WHEN e.DepartmentId = (SELECT DepartmentId FROM org.Employees WHERE EmployeeId = @orig) THEN 1 ELSE 0 END AS BIT) AS SameDept,
                   (SELECT COUNT(*) FROM acad.TimetableEntries x JOIN acad.Timetables t ON t.TimetableId = x.TimetableId AND t.Status = 'PUBLISHED'
                      JOIN acad.Terms tm ON tm.TermId = t.TermId AND @d BETWEEN tm.StartDate AND tm.EndDate WHERE x.EmployeeId = e.EmployeeId AND x.DayOfWeek = @dow)
                   + (SELECT COUNT(*) FROM acad.Substitutions sb WHERE sb.SubstituteEmployeeId = e.EmployeeId AND sb.LectureDate = @d AND sb.Status IN ('ACCEPTED', 'APPROVED')) AS DayLoad,
                   CAST(CASE WHEN EXISTS (SELECT 1 FROM acad.TimetableEntries x JOIN acad.Timetables t ON t.TimetableId = x.TimetableId AND t.Status = 'PUBLISHED'
                      JOIN acad.Terms tm ON tm.TermId = t.TermId AND @d BETWEEN tm.StartDate AND tm.EndDate WHERE x.EmployeeId = e.EmployeeId AND x.DayOfWeek = @dow AND x.TimeSlotId = @slot)
                     OR EXISTS (SELECT 1 FROM acad.Substitutions sb WHERE sb.SubstituteEmployeeId = e.EmployeeId AND sb.LectureDate = @d AND sb.TimeSlotId = @slot AND sb.Status IN ('REQUESTED', 'ACCEPTED', 'APPROVED'))
                     THEN 1 ELSE 0 END AS BIT) AS Busy,
                   (SELECT TOP (1) Kind FROM acad.FacultyUnavailability u WHERE u.EmployeeId = e.EmployeeId AND u.DayOfWeek = @dow AND (u.TimeSlotId IS NULL OR u.TimeSlotId = @slot) ORDER BY CASE Kind WHEN 'HARD' THEN 0 ELSE 1 END) AS Unavailable
            FROM faculty f JOIN org.Employees e ON e.EmployeeId = f.EmployeeId AND e.IsActive = 1 AND e.PersonType = 'STAFF'
            JOIN org.Departments dp ON dp.DepartmentId = e.DepartmentId
            WHERE e.EmployeeId <> @orig
            """, new { subjectId, orig = originalEmp, d, dow, slot = timeSlotId });
        // Score: expertise 40 (same subject 40, same course 20), availability 30 (free 30, prefers-not 15), low workload 20, same department 10.
        var ranked = rows.Where(r => !r.Busy && r.Unavailable != "HARD").Select(r =>
        {
            var expertise = r.SameSubject ? 40 : r.SameCourse ? 20 : 0;
            var availability = r.Unavailable == "PREFER_NOT" ? 15 : 30;
            var workload = (int)Math.Round(20 * Math.Max(0, 1 - r.DayLoad / 6.0));
            var dept = r.SameDept ? 10 : 0;
            return new
            {
                employeeId = r.EmployeeId, name = r.Name, department = r.Department, score = expertise + availability + workload + dept, lecturesThatDay = r.DayLoad,
                breakdown = new { expertise, availability, workload, department = dept },
            };
        }).OrderByDescending(x => x.score).ThenBy(x => x.lecturesThatDay).ToList();
        return Results.Ok(new { lecture, candidates = ranked });
    }

    static async Task<IResult> RequestSubstitution(SubstitutionInput i, Db db, ChatPush push, IClock clock, HttpContext ctx)
    {
        var d = Acad.ParseDate(i.Date);
        var reason = Trim(i.Reason, 300);
        if (d is null || i.TimeSlotId is null || i.DivisionId is null || i.SubstituteEmployeeId is null || reason is null)
            return Problems.Create(400, "VALIDATION", "Choose the lecture, the substitute and give a reason.");
        if (d < Acad.TodayLocal(clock)) return Problems.Create(400, "VALIDATION", "The lecture is in the past.");
        using var c = await db.OpenAsync();
        var me = await Acad.MeAsync(c, ctx);
        if (me is null) return Acad.NotLinked();
        var lecture = (await TimetableEndpoints.LecturesOnAsync(c, d.Value, null, i.DivisionId)).FirstOrDefault(l => (int)l.timeSlotId == i.TimeSlotId);
        if (lecture is null) return Db_.NotFound("Timetable lecture on that date");
        var original = await c.QuerySingleAsync<long>("SELECT EmployeeId FROM org.Employees WHERE PublicId = @id", new { id = (Guid)lecture.employeeId });
        if (original != me.EmployeeId && !ctx.User.Can("substitution.approve")) return Acad.Forbidden("You can request a substitute only for your own lectures.");
        var sub = await c.QuerySingleOrDefaultAsync<(long EmployeeId, string Name)>("SELECT EmployeeId, DisplayName AS Name FROM org.Employees WHERE PublicId = @id AND IsActive = 1 AND PersonType = 'STAFF'",
            new { id = i.SubstituteEmployeeId });
        if (sub.EmployeeId == 0 || sub.EmployeeId == original) return Problems.Create(400, "VALIDATION", "Choose another faculty member as the substitute.");
        if (await c.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM acad.Substitutions WHERE LectureDate = @d AND TimeSlotId = @TimeSlotId AND DivisionId = @DivisionId AND Status IN ('REQUESTED', 'ACCEPTED', 'APPROVED')",
            new { d, i.TimeSlotId, i.DivisionId }) > 0) return Db_.Conflict("A substitution is already open for this lecture.");
        var code = $"SUB-{clock.UtcNow:yyMMdd}-{Convert.ToHexString(RandomNumberGenerator.GetBytes(2))}";
        var publicId = await c.QuerySingleAsync<Guid>("""
            INSERT acad.Substitutions (Code, LectureDate, TimeSlotId, DivisionId, SubjectId, RoomId, OriginalEmployeeId, SubstituteEmployeeId, Reason, Status, RequestedByUserId)
            OUTPUT inserted.PublicId VALUES (@code, @d, @TimeSlotId, @DivisionId, @subjectId, @roomId, @original, @sub, @reason, 'REQUESTED', @user)
            """, new { code, d, i.TimeSlotId, i.DivisionId, subjectId = (int)lecture.subjectId, roomId = (int?)lecture.roomId, original, sub = sub.EmployeeId, reason, user = me.UserId });
        await Audit.WriteAsync(c, "USER", me.UserId, "SUBSTITUTION_REQUESTED", "Substitution", publicId.ToString(), $"{code}: {sub.Name} asked to substitute", ClientInfo.From(ctx).Ip);
        await Acad.NotifyAsync(c, push, clock, await Acad.UserIdsOfEmployeesAsync(c, [sub.EmployeeId]), "SUBSTITUTION",
            $"Substitution request: {(string)lecture.subjectCode} {(string)lecture.division}", $"{d:ddd dd MMM}, {(string)lecture.slotLabel} • {reason}", "/academic/substitutions");
        return Results.Json(new { id = publicId, code }, statusCode: 201);
    }

    static async Task<IResult> SubstitutionAction(Guid id, string action, DecisionInput i, Db db, ChatPush push, IClock clock, HttpContext ctx)
    {
        using var c = await db.OpenAsync();
        var me = await Acad.MeAsync(c, ctx);
        if (me is null) return Acad.NotLinked();
        var x = await c.QuerySingleOrDefaultAsync<(int SubstitutionId, string Code, string Status, long OriginalEmployeeId, long? SubstituteEmployeeId, int DivisionId, long DepartmentId, DateTime LectureDate, long RequestedByUserId)>("""
            SELECT x.SubstitutionId, x.Code, x.Status, x.OriginalEmployeeId, x.SubstituteEmployeeId, x.DivisionId, co.DepartmentId, x.LectureDate, x.RequestedByUserId
            FROM acad.Substitutions x JOIN acad.Divisions d ON d.DivisionId = x.DivisionId JOIN acad.Courses co ON co.CourseId = d.CourseId WHERE x.PublicId = @id
            """, new { id });
        if (x.SubstitutionId == 0) return Db_.NotFound("Substitution");
        var (from, to) = action switch
        {
            "accept" => ("REQUESTED", "ACCEPTED"),
            "decline" => ("REQUESTED", "DECLINED"),
            "approve" => ("ACCEPTED", "APPROVED"),
            "reject" => ("ACCEPTED", "REJECTED"),
            _ => ("", "CANCELLED"),
        };
        if (action is "accept" or "decline" && x.SubstituteEmployeeId != me.EmployeeId) return Acad.Forbidden("Only the requested substitute can answer.");
        if (action is "approve" or "reject" && !ctx.User.Can("substitution.approve")) return Acad.Forbidden("Only an HOD can approve substitutions.");
        if (action == "cancel")
        {
            if (x.Status is not ("REQUESTED" or "ACCEPTED")) return Db_.Conflict("Only an open substitution can be cancelled.");
            if (x.OriginalEmployeeId != me.EmployeeId && x.RequestedByUserId != me.UserId && !ctx.User.Can("substitution.approve")) return Acad.Forbidden("Only the requester can cancel.");
            from = x.Status;
        }
        if (x.Status != from) return Db_.Conflict($"The substitution is {x.Status.ToLowerInvariant()}.");
        await c.ExecuteAsync("""
            UPDATE acad.Substitutions SET Status = @to,
                RespondedUtc = CASE WHEN @to IN ('ACCEPTED', 'DECLINED') THEN SYSUTCDATETIME() ELSE RespondedUtc END,
                DecisionByUserId = CASE WHEN @to IN ('APPROVED', 'REJECTED', 'CANCELLED') THEN @user ELSE DecisionByUserId END,
                DecisionUtc = CASE WHEN @to IN ('APPROVED', 'REJECTED', 'CANCELLED') THEN SYSUTCDATETIME() ELSE DecisionUtc END,
                DecisionComment = COALESCE(@comment, DecisionComment)
            WHERE SubstitutionId = @SubstitutionId AND Status = @from
            """, new { to, from, user = me.UserId, comment = Trim(i.Comment, 500), x.SubstitutionId });
        await Audit.WriteAsync(c, "USER", me.UserId, $"SUBSTITUTION_{to}", "Substitution", id.ToString(), $"{x.Code} {to.ToLowerInvariant()}", ClientInfo.From(ctx).Ip);
        var people = await Acad.UserIdsOfEmployeesAsync(c, new[] { x.OriginalEmployeeId }.Concat(x.SubstituteEmployeeId is { } se ? [se] : []));
        if (to == "ACCEPTED")
            people.AddRange(await Acad.UsersWithPermissionAsync(c, "substitution.approve", x.DepartmentId));
        await Acad.NotifyAsync(c, push, clock, people, "SUBSTITUTION", $"Substitution {x.Code} {to.ToLowerInvariant()}", i.Comment, "/academic/substitutions", exceptUserId: me.UserId);
        if (to == "APPROVED")
            await Acad.NotifyAsync(c, push, clock, await Acad.StudentUserIdsAsync(c, x.DivisionId), "TIMETABLE", $"Substitute faculty on {x.LectureDate:ddd dd MMM}",
                "A substitute will take one of your lectures. See My Timetable.", "/my-timetable");
        return Results.NoContent();
    }

    // ---- Lecture tracking --------------------------------------------------------------------------------------------
    static async Task<IResult> MarkLecture(LectureMarkInput i, Db db, ChatPush push, IClock clock, HttpContext ctx)
    {
        var d = Acad.ParseDate(i.Date);
        var status = (i.Status ?? "").Trim().ToUpperInvariant();
        if (d is null || i.TimeSlotId is null || i.DivisionId is null) return Problems.Create(400, "VALIDATION", "Choose the lecture.");
        if (status is not ("COMPLETED" or "CANCELLED" or "RESCHEDULED")) return Problems.Create(400, "VALIDATION", "Status must be completed, cancelled or rescheduled.");
        var today = Acad.TodayLocal(clock);
        if (status == "COMPLETED" && d > today) return Problems.Create(400, "VALIDATION", "A future lecture cannot be marked completed.");
        if (d < today.AddDays(-LectureEditDays) && !ctx.User.Can("academic.manage")) return Db_.Conflict($"Lectures can be marked or changed for {LectureEditDays} days. Ask the College Admin.");
        if (status != "COMPLETED" && string.IsNullOrWhiteSpace(i.Remarks)) return Problems.Create(400, "VALIDATION", "Add a remark for a cancelled or rescheduled lecture.");
        using var c = await db.OpenAsync();
        var me = await Acad.MeAsync(c, ctx);
        if (me is null) return Acad.NotLinked();
        var lecture = (await TimetableEndpoints.LecturesOnAsync(c, d.Value, null, i.DivisionId)).FirstOrDefault(l => (int)l.timeSlotId == i.TimeSlotId);
        if (lecture is null) return Db_.NotFound("Timetable lecture on that date");
        var teacher = await c.QuerySingleAsync<long>("SELECT EmployeeId FROM org.Employees WHERE PublicId = @id", new { id = (Guid)lecture.employeeId });
        if (teacher != me.EmployeeId && !ctx.User.Can("academic.manage")) return Acad.Forbidden("Only the faculty member taking the lecture can mark it.");
        var source = (bool)lecture.isSubstitution ? "SUBSTITUTE" : "TIMETABLE";
        await c.ExecuteAsync("""
            MERGE acad.LectureLog WITH (HOLDLOCK) AS t
            USING (SELECT @d AS LectureDate, @TimeSlotId AS TimeSlotId, @DivisionId AS DivisionId) AS s
            ON t.LectureDate = s.LectureDate AND t.TimeSlotId = s.TimeSlotId AND t.DivisionId = s.DivisionId
            WHEN MATCHED THEN UPDATE SET Status = @status, Remarks = @remarks, MarkedByEmployeeId = @me, MarkedUtc = SYSUTCDATETIME()
            WHEN NOT MATCHED THEN INSERT (LectureDate, TimeSlotId, DivisionId, SubjectId, EmployeeId, RoomId, Source, Status, Remarks, MarkedByEmployeeId)
                 VALUES (@d, @TimeSlotId, @DivisionId, @subjectId, @teacher, @roomId, @source, @status, @remarks, @me);
            """, new { d, i.TimeSlotId, i.DivisionId, status, remarks = Trim(i.Remarks, 500), me = me.EmployeeId, subjectId = (int)lecture.subjectId, teacher, roomId = (int?)lecture.roomId, source });
        await Audit.WriteAsync(c, "USER", me.UserId, "LECTURE_MARKED", "LectureLog", $"{d:yyyy-MM-dd}/{i.TimeSlotId}/{i.DivisionId}", $"Lecture marked {status.ToLowerInvariant()}", ClientInfo.From(ctx).Ip);
        if (status != "COMPLETED")
            await Acad.NotifyAsync(c, push, clock, await Acad.StudentUserIdsAsync(c, i.DivisionId.Value), "LECTURE",
                $"{(string)lecture.subjectCode} on {d:ddd dd MMM} ({(string)lecture.slotLabel}) {status.ToLowerInvariant()}", i.Remarks, "/my-timetable");
        return Results.NoContent();
    }
}
