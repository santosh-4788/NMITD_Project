using System.Data;
using System.Diagnostics;
using Dapper;
using Microsoft.Data.SqlClient;
using NMITD.SmartClass.Api.Auth;
using NMITD.SmartClass.Api.Chat;
using NMITD.SmartClass.Api.Infrastructure;
using NMITD.SmartClass.Api.Security;

namespace NMITD.SmartClass.Api.Academic;

/// <summary>
/// Timetables (phase P2): versioned per term and class; DRAFT → SUBMITTED → PUBLISHED (HOD approves) or REJECTED; publishing
/// supersedes the previous published version and notifies the class and its faculty. Every cell edit is checked for conflicts
/// (faculty/room/class double booking across classes, faculty unavailability, room capacity, facilities, room status, breaks,
/// working days). Auto-allocation is a deterministic greedy heuristic (no external solver) that writes only to new DRAFTs and
/// reports every lecture it could not place with the reason and a suggestion. Also: views by class, faculty or room, and "my day".
/// </summary>
public static class TimetableEndpoints
{
    public sealed record NewTimetableInput(int? TermId, int? DivisionId, int? CopyFromId);
    public sealed record EntryInput(int? DayOfWeek, int? TimeSlotId, int? SubjectId, Guid? EmployeeId, int? RoomId, bool? IsOnline, bool? Force);
    public sealed record ReviewInput(string? Comment);
    public sealed record AllocateInput(int? TermId, int[]? DivisionIds);

    public sealed record Conflict(string Severity, string Code, string Message);
    sealed record Cell(int DayOfWeek, int TimeSlotId, int SubjectId, long EmployeeId, int? RoomId, bool IsOnline);

    public static RouteGroupBuilder MapTimetableEndpoints(this RouteGroupBuilder api)
    {
        var g = api.MapGroup("/acad");

        g.MapGet("/timetables", async (int? termId, int? divisionId, Db db) =>
        {
            using var c = await db.OpenAsync();
            return Results.Ok(await c.QueryAsync($"""
                SELECT t.TimetableId AS id, t.PublicId AS publicId, t.TermId AS termId, tm.Code AS termCode, t.DivisionId AS divisionId, {Acad.DivisionLabelSql} AS division,
                       t.Version AS version, t.Status AS status, t.CreatedUtc AS createdUtc, t.SubmittedUtc AS submittedUtc, t.ReviewedUtc AS reviewedUtc,
                       t.ReviewComment AS reviewComment, t.PublishedUtc AS publishedUtc,
                       (SELECT COUNT(*) FROM acad.TimetableEntries e WHERE e.TimetableId = t.TimetableId) AS entryCount
                FROM acad.Timetables t JOIN acad.Terms tm ON tm.TermId = t.TermId JOIN acad.Divisions d ON d.DivisionId = t.DivisionId JOIN acad.Courses co ON co.CourseId = d.CourseId
                WHERE (@termId IS NULL OR t.TermId = @termId) AND (@divisionId IS NULL OR t.DivisionId = @divisionId)
                ORDER BY co.Code, d.YearOfStudy, d.Code, t.Version DESC
                """, new { termId, divisionId }));
        }).RequireAnyPermission("timetable.edit", "timetable.approve", "academic.manage");

        g.MapPost("/timetables", async (NewTimetableInput i, Db db, HttpContext ctx) =>
        {
            if (i.TermId is null || i.DivisionId is null) return Problems.Create(400, "VALIDATION", "Choose the term and the class.");
            using var c = await db.OpenAsync();
            using var tx = c.BeginTransaction();
            var id = await NewVersionAsync(c, tx, i.TermId.Value, i.DivisionId.Value, ctx.User.UserId(), i.CopyFromId);
            if (id is null) { tx.Rollback(); return Db_.NotFound("Term or class"); }
            await Audit.WriteAsync(c, "USER", ctx.User.UserId(), "TIMETABLE_CREATED", "Timetable", id.ToString(), "Timetable draft created", ClientInfo.From(ctx).Ip, tx);
            tx.Commit();
            return Results.Json(new { id }, statusCode: 201);
        }).RequirePermission("timetable.edit");

        g.MapGet("/timetables/{id:int}", async (int id, Db db) =>
        {
            using var c = await db.OpenAsync();
            var head = await c.QuerySingleOrDefaultAsync($"""
                SELECT t.TimetableId AS id, t.TermId AS termId, tm.Code AS termCode, t.DivisionId AS divisionId, {Acad.DivisionLabelSql} AS division,
                       d.Strength AS strength, t.Version AS version, t.Status AS status, t.ReviewComment AS reviewComment, t.PublishedUtc AS publishedUtc
                FROM acad.Timetables t JOIN acad.Terms tm ON tm.TermId = t.TermId JOIN acad.Divisions d ON d.DivisionId = t.DivisionId JOIN acad.Courses co ON co.CourseId = d.CourseId
                WHERE t.TimetableId = @id
                """, new { id });
            if (head is null) return Db_.NotFound("Timetable");
            var entries = await EntriesAsync(c, "e.TimetableId = @id", new { id });
            var conflicts = new List<object>();
            foreach (var e in await c.QueryAsync<(int EntryId, int DayOfWeek, int TimeSlotId, int SubjectId, long EmployeeId, int? RoomId, bool IsOnline)>(
                "SELECT EntryId, CAST(DayOfWeek AS INT) AS DayOfWeek, TimeSlotId, SubjectId, EmployeeId, RoomId, IsOnline FROM acad.TimetableEntries WHERE TimetableId = @id", new { id }))
            {
                var list = await CheckAsync(c, null, id, new Cell(e.DayOfWeek, e.TimeSlotId, e.SubjectId, e.EmployeeId, e.RoomId, e.IsOnline));
                if (list.Count > 0) conflicts.Add(new { entryId = e.EntryId, conflicts = list });
            }
            return Results.Ok(new { timetable = head, entries, conflicts });
        }).RequireAnyPermission("timetable.edit", "timetable.approve", "academic.manage");

        g.MapPut("/timetables/{id:int}/entries", async (int id, EntryInput i, Db db, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var status = await c.QuerySingleOrDefaultAsync<string?>("SELECT Status FROM acad.Timetables WHERE TimetableId = @id", new { id });
            if (status is null) return Db_.NotFound("Timetable");
            if (status is not ("DRAFT" or "REJECTED")) return Db_.Conflict("Only a draft (or rejected) timetable can be edited. Create a new version to change a published one.");
            if (i.DayOfWeek is not (>= 1 and <= 7) || i.TimeSlotId is null || i.SubjectId is null || i.EmployeeId is null)
                return Problems.Create(400, "VALIDATION", "Choose the day, the period, the subject and the faculty member.");
            var emp = await c.QuerySingleOrDefaultAsync<long?>("SELECT EmployeeId FROM org.Employees WHERE PublicId = @e AND IsActive = 1 AND PersonType = 'STAFF'", new { e = i.EmployeeId });
            if (emp is null) return Db_.NotFound("Faculty member");
            var cell = new Cell(i.DayOfWeek.Value, i.TimeSlotId.Value, i.SubjectId.Value, emp.Value, i.IsOnline == true ? null : i.RoomId, i.IsOnline == true);
            var conflicts = await CheckAsync(c, null, id, cell);
            if (conflicts.Any(x => x.Severity == "HARD") && i.Force != true || conflicts.Any(x => x.Severity == "HARD" && x.Code is "FACULTY_BUSY" or "ROOM_BUSY" or "BREAK" or "NOT_WORKING_DAY"))
                return Results.Json(new { title = "Conflict", detail = "This lecture conflicts with the rules below.", conflicts }, statusCode: 409);
            using var tx = c.BeginTransaction();
            await c.ExecuteAsync("""
                MERGE acad.TimetableEntries WITH (HOLDLOCK) AS t
                USING (SELECT @id AS TimetableId, @DayOfWeek AS DayOfWeek, @TimeSlotId AS TimeSlotId) AS s
                ON t.TimetableId = s.TimetableId AND t.DayOfWeek = s.DayOfWeek AND t.TimeSlotId = s.TimeSlotId
                WHEN MATCHED THEN UPDATE SET SubjectId = @SubjectId, EmployeeId = @EmployeeId, RoomId = @RoomId, IsOnline = @IsOnline
                WHEN NOT MATCHED THEN INSERT (TimetableId, DayOfWeek, TimeSlotId, SubjectId, EmployeeId, RoomId, IsOnline) VALUES (@id, @DayOfWeek, @TimeSlotId, @SubjectId, @EmployeeId, @RoomId, @IsOnline);
                """, new { id, cell.DayOfWeek, cell.TimeSlotId, cell.SubjectId, cell.EmployeeId, cell.RoomId, cell.IsOnline }, tx);
            await Audit.WriteAsync(c, "USER", ctx.User.UserId(), "TIMETABLE_ENTRY_SAVED", "Timetable", id.ToString(), $"Lecture set for day {cell.DayOfWeek}, slot {cell.TimeSlotId}",
                ClientInfo.From(ctx).Ip, tx, newValues: new { cell.DayOfWeek, cell.TimeSlotId, cell.SubjectId, cell.RoomId, cell.IsOnline, forced = i.Force == true });
            tx.Commit();
            return Results.Ok(new { conflicts });
        }).RequirePermission("timetable.edit");

        g.MapPost("/timetables/{id:int}/check", async (int id, EntryInput i, Db db) =>
        {
            using var c = await db.OpenAsync();
            var emp = await c.QuerySingleOrDefaultAsync<long?>("SELECT EmployeeId FROM org.Employees WHERE PublicId = @e", new { e = i.EmployeeId });
            if (emp is null || i.DayOfWeek is null || i.TimeSlotId is null || i.SubjectId is null) return Problems.Create(400, "VALIDATION", "Choose day, period, subject and faculty.");
            return Results.Ok(new { conflicts = await CheckAsync(c, null, id, new Cell(i.DayOfWeek.Value, i.TimeSlotId.Value, i.SubjectId.Value, emp.Value, i.IsOnline == true ? null : i.RoomId, i.IsOnline == true)) });
        }).RequirePermission("timetable.edit");

        g.MapDelete("/timetables/{id:int}/entries/{entryId:int}", async (int id, int entryId, Db db, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var n = await c.ExecuteAsync("""
                DELETE e FROM acad.TimetableEntries e JOIN acad.Timetables t ON t.TimetableId = e.TimetableId
                WHERE e.EntryId = @entryId AND e.TimetableId = @id AND t.Status IN ('DRAFT', 'REJECTED')
                """, new { id, entryId });
            if (n == 0) return Db_.NotFound("Editable lecture");
            await Audit.WriteAsync(c, "USER", ctx.User.UserId(), "TIMETABLE_ENTRY_REMOVED", "Timetable", id.ToString(), "Lecture removed", ClientInfo.From(ctx).Ip);
            return Results.NoContent();
        }).RequirePermission("timetable.edit");

        g.MapPost("/timetables/{id:int}/submit", (int id, ReviewInput i, Db db, ChatPush push, IClock clock, HttpContext ctx) =>
            Transition(id, "SUBMIT", i, db, push, clock, ctx)).RequirePermission("timetable.edit");
        g.MapPost("/timetables/{id:int}/approve", (int id, ReviewInput i, Db db, ChatPush push, IClock clock, HttpContext ctx) =>
            Transition(id, "APPROVE", i, db, push, clock, ctx)).RequirePermission("timetable.approve");
        g.MapPost("/timetables/{id:int}/reject", (int id, ReviewInput i, Db db, ChatPush push, IClock clock, HttpContext ctx) =>
            Transition(id, "REJECT", i, db, push, clock, ctx)).RequirePermission("timetable.approve");

        // Published timetable views (anyone signed in: timetables are public inside the college).
        g.MapGet("/timetable/view", async (int? divisionId, Guid? employeeId, int? roomId, int? termId, Db db, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            long? emp = employeeId is null ? null : await c.QuerySingleOrDefaultAsync<long?>("SELECT EmployeeId FROM org.Employees WHERE PublicId = @employeeId", new { employeeId });
            if (divisionId is null && emp is null && roomId is null)
            {
                var me = await Acad.MeAsync(c, ctx);
                if (me is null) return Acad.NotLinked();
                if (me.PersonType == "STUDENT") divisionId = await c.QuerySingleOrDefaultAsync<int?>("SELECT DivisionId FROM acad.Students WHERE EmployeeId = @e AND IsActive = 1", new { e = me.EmployeeId });
                else emp = me.EmployeeId;
                if (divisionId is null && emp is null) return Results.Ok(new { entries = Array.Empty<object>() });
            }
            termId ??= await c.QuerySingleOrDefaultAsync<int?>("SELECT TOP (1) TermId FROM acad.Terms WHERE IsCurrent = 1");
            var entries = await EntriesAsync(c, """
                t.Status = 'PUBLISHED' AND t.TermId = @termId AND (@divisionId IS NULL OR t.DivisionId = @divisionId)
                AND (@emp IS NULL OR e.EmployeeId = @emp) AND (@roomId IS NULL OR e.RoomId = @roomId)
                """, new { termId, divisionId, emp, roomId });
            return Results.Ok(new { termId, entries });
        }).RequireSession();

        g.MapGet("/my/day", (string? date, Db db, IClock clock, HttpContext ctx) => MyDay(date, db, clock, ctx)).RequireSession();

        g.MapPost("/allocate", (AllocateInput i, Db db, HttpContext ctx) => Allocate(i, db, ctx)).RequirePermission("timetable.edit");
        g.MapGet("/allocate/runs", async (Db db) =>
        {
            using var c = await db.OpenAsync();
            return Results.Ok(await c.QueryAsync("""
                SELECT TOP (20) RunId AS id, TermId AS termId, StartedUtc AS startedUtc, DurationMs AS durationMs, ToPlace AS toPlace, Placed AS placed, Unassigned AS unassigned, SoftMisses AS softMisses
                FROM acad.AllocationRuns ORDER BY RunId DESC
                """));
        }).RequirePermission("timetable.edit");
        return g;
    }

    // ---- Queries -----------------------------------------------------------------------------------------------------
    internal static Task<IEnumerable<dynamic>> EntriesAsync(IDbConnection c, string where, object p, IDbTransaction? tx = null) =>
        c.QueryAsync($"""
            SELECT e.EntryId AS id, e.TimetableId AS timetableId, t.DivisionId AS divisionId, {Acad.DivisionLabelSql} AS division, e.DayOfWeek AS dayOfWeek,
                   e.TimeSlotId AS timeSlotId, ts.Label AS slotLabel, CONVERT(char(5), ts.StartTime, 108) AS startTime, CONVERT(char(5), ts.EndTime, 108) AS endTime,
                   e.SubjectId AS subjectId, s.Code AS subjectCode, s.Name AS subjectName, emp.PublicId AS employeeId, emp.DisplayName AS facultyName,
                   e.RoomId AS roomId, r.Code AS roomCode, e.IsOnline AS isOnline
            FROM acad.TimetableEntries e JOIN acad.Timetables t ON t.TimetableId = e.TimetableId
            JOIN acad.Divisions d ON d.DivisionId = t.DivisionId JOIN acad.Courses co ON co.CourseId = d.CourseId
            JOIN acad.TimeSlots ts ON ts.TimeSlotId = e.TimeSlotId JOIN acad.Subjects s ON s.SubjectId = e.SubjectId
            JOIN org.Employees emp ON emp.EmployeeId = e.EmployeeId LEFT JOIN acad.Rooms r ON r.RoomId = e.RoomId
            WHERE {where}
            ORDER BY e.DayOfWeek, ts.SortOrder
            """, p, tx);

    /// <summary>The latest non-superseded, non-rejected version per class in a term (what other classes are "using").</summary>
    const string CurrentVersionsSql = """
        SELECT TimetableId, DivisionId FROM (
            SELECT t.TimetableId, t.DivisionId, ROW_NUMBER() OVER (PARTITION BY t.DivisionId ORDER BY CASE WHEN t.Status = 'PUBLISHED' THEN 1 ELSE 0 END, t.Version DESC) AS rn
            FROM acad.Timetables t WHERE t.TermId = @termId AND t.Status NOT IN ('SUPERSEDED', 'REJECTED')) x
        WHERE rn = 1
        """;

    /// <summary>Conflicts for placing a lecture in a timetable cell (ignores the cell itself so editing in place is fine).</summary>
    static async Task<List<Conflict>> CheckAsync(IDbConnection c, IDbTransaction? tx, int timetableId, Cell e)
    {
        var list = new List<Conflict>();
        var t = await c.QuerySingleAsync<(int TermId, int DivisionId, int Strength, int Students)>("""
            SELECT t.TermId, t.DivisionId, d.Strength, (SELECT COUNT(*) FROM acad.Students s WHERE s.DivisionId = d.DivisionId AND s.IsActive = 1) AS Students
            FROM acad.Timetables t JOIN acad.Divisions d ON d.DivisionId = t.DivisionId WHERE t.TimetableId = @timetableId
            """, new { timetableId }, tx);
        var p = new { t.TermId, timetableId, t.DivisionId, e.DayOfWeek, e.TimeSlotId, e.EmployeeId, e.RoomId, e.SubjectId };
        if (await c.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM acad.WorkingDays WHERE DayOfWeek = @DayOfWeek", p, tx) == 0)
            list.Add(new("HARD", "NOT_WORKING_DAY", "That day is not a working day."));
        if (await c.ExecuteScalarAsync<bool?>("SELECT IsBreak FROM acad.TimeSlots WHERE TimeSlotId = @TimeSlotId", p, tx) == true)
            list.Add(new("HARD", "BREAK", "That period is a break."));
        var busy = await c.QueryAsync<(string Kind, string Who)>($"""
            WITH cur AS ({CurrentVersionsSql})
            SELECT CASE WHEN x.EmployeeId = @EmployeeId THEN 'F' ELSE 'R' END AS Kind,
                   CONCAT(co.Code, N' ', d.YearOfStudy, N'-', d.Code) AS Who
            FROM acad.TimetableEntries x JOIN cur ON cur.TimetableId = x.TimetableId
            JOIN acad.Divisions d ON d.DivisionId = cur.DivisionId JOIN acad.Courses co ON co.CourseId = d.CourseId
            WHERE cur.DivisionId <> @DivisionId AND x.DayOfWeek = @DayOfWeek AND x.TimeSlotId = @TimeSlotId
              AND (x.EmployeeId = @EmployeeId OR (@RoomId IS NOT NULL AND x.RoomId = @RoomId))
            """, p, tx);
        foreach (var b in busy)
            list.Add(b.Kind == "F" ? new("HARD", "FACULTY_BUSY", $"The faculty member already teaches {b.Who} in this period.")
                                   : new("HARD", "ROOM_BUSY", $"The room is already used by {b.Who} in this period."));
        foreach (var u in await c.QueryAsync<(string Kind, string? Reason)>("""
            SELECT Kind, Reason FROM acad.FacultyUnavailability WHERE EmployeeId = @EmployeeId AND DayOfWeek = @DayOfWeek AND (TimeSlotId IS NULL OR TimeSlotId = @TimeSlotId)
            """, p, tx))
            list.Add(u.Kind == "HARD" ? new("HARD", "FACULTY_UNAVAILABLE", $"The faculty member is unavailable{(u.Reason is null ? "" : $" ({u.Reason})")}.")
                                      : new("SOFT", "FACULTY_PREFERS_NOT", "The faculty member prefers not to teach in this period."));
        if (await c.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM acad.SubjectAssignments WHERE TermId = @TermId AND DivisionId = @DivisionId AND SubjectId = @SubjectId AND EmployeeId = @EmployeeId", p, tx) == 0)
            list.Add(new("SOFT", "NOT_ASSIGNED", "This faculty member is not assigned to the subject for this class."));
        var daily = await c.ExecuteScalarAsync<int>($"""
            WITH cur AS ({CurrentVersionsSql})
            SELECT COUNT(*) FROM acad.TimetableEntries x JOIN cur ON cur.TimetableId = x.TimetableId
            WHERE x.EmployeeId = @EmployeeId AND x.DayOfWeek = @DayOfWeek AND NOT (x.TimetableId = @timetableId AND x.TimeSlotId = @TimeSlotId)
            """, p, tx);
        if (daily >= 5) list.Add(new("SOFT", "HEAVY_DAY", $"The faculty member would have {daily + 1} lectures that day."));
        if (!e.IsOnline && e.RoomId is null) list.Add(new("SOFT", "NO_ROOM", "No room chosen (mark the lecture online or pick a room)."));
        if (e.RoomId is not null)
        {
            var room = await c.QuerySingleOrDefaultAsync<(int Capacity, string Status, string? Required, bool HasFacility)>("""
                SELECT r.Capacity, r.Status, s.RequiredFacilityCode AS Required,
                       CAST(CASE WHEN s.RequiredFacilityCode IS NULL OR EXISTS (SELECT 1 FROM acad.RoomFacilities f WHERE f.RoomId = r.RoomId AND f.FacilityCode = s.RequiredFacilityCode) THEN 1 ELSE 0 END AS BIT) AS HasFacility
                FROM acad.Rooms r CROSS JOIN acad.Subjects s WHERE r.RoomId = @RoomId AND s.SubjectId = @SubjectId
                """, p, tx);
            var need = Math.Max(t.Strength, t.Students);
            if (room.Status is null) list.Add(new("HARD", "ROOM_NOT_FOUND", "Room not found."));
            else
            {
                if (room.Status != "ACTIVE") list.Add(new("HARD", "ROOM_UNAVAILABLE", $"The room is {room.Status.ToLowerInvariant()}."));
                if (room.Capacity < need) list.Add(new("HARD", "CAPACITY", $"The room seats {room.Capacity} but the class has {need}."));
                if (!room.HasFacility) list.Add(new("HARD", "FACILITY", $"The subject needs {room.Required} and the room does not have it."));
            }
        }
        return list;
    }

    static async Task<int?> NewVersionAsync(IDbConnection c, IDbTransaction tx, int termId, int divisionId, long userId, int? copyFromId)
    {
        if (await c.ExecuteScalarAsync<int>("SELECT (SELECT COUNT(*) FROM acad.Terms WHERE TermId = @termId) * (SELECT COUNT(*) FROM acad.Divisions WHERE DivisionId = @divisionId)",
            new { termId, divisionId }, tx) == 0) return null;
        var version = await c.ExecuteScalarAsync<int>("SELECT ISNULL(MAX(Version), 0) + 1 FROM acad.Timetables WITH (UPDLOCK, HOLDLOCK) WHERE TermId = @termId AND DivisionId = @divisionId",
            new { termId, divisionId }, tx);
        var id = await c.QuerySingleAsync<int>("""
            INSERT acad.Timetables (TermId, DivisionId, Version, Status, CreatedByUserId) OUTPUT inserted.TimetableId VALUES (@termId, @divisionId, @version, 'DRAFT', @userId)
            """, new { termId, divisionId, version, userId }, tx);
        var source = copyFromId ?? await c.QuerySingleOrDefaultAsync<int?>(
            "SELECT TOP (1) TimetableId FROM acad.Timetables WHERE TermId = @termId AND DivisionId = @divisionId AND Status = 'PUBLISHED' ORDER BY Version DESC", new { termId, divisionId }, tx);
        if (source is not null)
            await c.ExecuteAsync("""
                INSERT acad.TimetableEntries (TimetableId, DayOfWeek, TimeSlotId, SubjectId, EmployeeId, RoomId, IsOnline)
                SELECT @id, DayOfWeek, TimeSlotId, SubjectId, EmployeeId, RoomId, IsOnline FROM acad.TimetableEntries WHERE TimetableId = @source
                """, new { id, source }, tx);
        return id;
    }

    static async Task<IResult> Transition(int id, string action, ReviewInput i, Db db, ChatPush push, IClock clock, HttpContext ctx)
    {
        using var c = await db.OpenAsync();
        var t = await c.QuerySingleOrDefaultAsync<(string Status, int TermId, int DivisionId, int Version, long DepartmentId, string Label)>($"""
            SELECT t.Status, t.TermId, t.DivisionId, t.Version, co.DepartmentId, {Acad.DivisionLabelSql} AS Label
            FROM acad.Timetables t JOIN acad.Divisions d ON d.DivisionId = t.DivisionId JOIN acad.Courses co ON co.CourseId = d.CourseId WHERE t.TimetableId = @id
            """, new { id });
        if (t.Status is null) return Db_.NotFound("Timetable");
        var user = ctx.User.UserId();
        var comment = i.Comment is { Length: > 1000 } cm ? cm[..1000] : i.Comment;
        using var tx = c.BeginTransaction();
        switch (action)
        {
            case "SUBMIT":
                if (t.Status is not ("DRAFT" or "REJECTED")) return Db_.Conflict("Only a draft can be submitted.");
                if (await c.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM acad.TimetableEntries WHERE TimetableId = @id", new { id }, tx) == 0) return Db_.Conflict("Add lectures before submitting.");
                await c.ExecuteAsync("UPDATE acad.Timetables SET Status = 'SUBMITTED', SubmittedByUserId = @user, SubmittedUtc = SYSUTCDATETIME() WHERE TimetableId = @id", new { id, user }, tx);
                break;
            case "APPROVE":
                if (t.Status != "SUBMITTED") return Db_.Conflict("Only a submitted timetable can be approved.");
                var hard = new List<Conflict>();
                foreach (var e in await c.QueryAsync<Cell>("SELECT CAST(DayOfWeek AS INT) AS DayOfWeek, TimeSlotId, SubjectId, EmployeeId, RoomId, IsOnline FROM acad.TimetableEntries WHERE TimetableId = @id", new { id }, tx))
                    hard.AddRange((await CheckAsync(c, tx, id, e)).Where(x => x.Code is "FACULTY_BUSY" or "ROOM_BUSY"));
                if (hard.Count > 0) return Results.Json(new { title = "Conflict", detail = "Resolve the double bookings before publishing.", conflicts = hard }, statusCode: 409);
                await c.ExecuteAsync("UPDATE acad.Timetables SET Status = 'SUPERSEDED' WHERE TermId = @TermId AND DivisionId = @DivisionId AND Status = 'PUBLISHED'", new { t.TermId, t.DivisionId }, tx);
                await c.ExecuteAsync("""
                    UPDATE acad.Timetables SET Status = 'PUBLISHED', ReviewedByUserId = @user, ReviewedUtc = SYSUTCDATETIME(), ReviewComment = @comment, PublishedUtc = SYSUTCDATETIME()
                    WHERE TimetableId = @id
                    """, new { id, user, comment }, tx);
                break;
            case "REJECT":
                if (t.Status != "SUBMITTED") return Db_.Conflict("Only a submitted timetable can be rejected.");
                if (string.IsNullOrWhiteSpace(comment)) return Problems.Create(400, "VALIDATION", "Say why the timetable is rejected.");
                await c.ExecuteAsync("UPDATE acad.Timetables SET Status = 'REJECTED', ReviewedByUserId = @user, ReviewedUtc = SYSUTCDATETIME(), ReviewComment = @comment WHERE TimetableId = @id",
                    new { id, user, comment }, tx);
                break;
        }
        await Audit.WriteAsync(c, "USER", user, $"TIMETABLE_{action}", "Timetable", id.ToString(), $"Timetable {t.Label} v{t.Version}: {action.ToLowerInvariant()}", ClientInfo.From(ctx).Ip, tx,
            newValues: new { comment });
        tx.Commit();

        if (action == "SUBMIT")
            await Acad.NotifyAsync(c, push, clock, await Acad.UsersWithPermissionAsync(c, "timetable.approve", t.DepartmentId), "TIMETABLE",
                $"Timetable for {t.Label} waits for approval", $"Version {t.Version} was submitted.", "/academic/timetable", exceptUserId: user);
        else
        {
            var creator = await c.QueryAsync<long>("SELECT SubmittedByUserId FROM acad.Timetables WHERE TimetableId = @id AND SubmittedByUserId IS NOT NULL", new { id });
            await Acad.NotifyAsync(c, push, clock, creator, "TIMETABLE", $"Timetable for {t.Label} {(action == "APPROVE" ? "published" : "rejected")}",
                comment, "/academic/timetable", exceptUserId: user);
            if (action == "APPROVE")
            {
                var people = await Acad.StudentUserIdsAsync(c, t.DivisionId);
                people.AddRange(await Acad.UserIdsOfEmployeesAsync(c, await c.QueryAsync<long>("SELECT DISTINCT EmployeeId FROM acad.TimetableEntries WHERE TimetableId = @id", new { id })));
                await Acad.NotifyAsync(c, push, clock, people, "TIMETABLE", $"New timetable published for {t.Label}", "Open My Timetable to see the changes.", "/my-timetable");
            }
        }
        return Results.NoContent();
    }

    // ---- My day (faculty dashboard / student day) --------------------------------------------------------------------
    static async Task<IResult> MyDay(string? date, Db db, IClock clock, HttpContext ctx)
    {
        using var c = await db.OpenAsync();
        var me = await Acad.MeAsync(c, ctx);
        if (me is null) return Acad.NotLinked();
        var day = Acad.ParseDate(date) ?? Acad.TodayLocal(clock);
        var dow = Acad.Dow(day);
        int? divisionId = me.PersonType == "STUDENT"
            ? await c.QuerySingleOrDefaultAsync<int?>("SELECT DivisionId FROM acad.Students WHERE EmployeeId = @e AND IsActive = 1", new { e = me.EmployeeId })
            : null;
        var holiday = await c.QuerySingleOrDefaultAsync<string?>("SELECT TOP (1) Name FROM acad.Holidays WHERE HolidayDate = @day AND (DepartmentId IS NULL OR DepartmentId = @dept)",
            new { day, dept = me.DepartmentId });
        var lectures = holiday is not null ? [] : (await LecturesOnAsync(c, day, me.PersonType == "STUDENT" ? null : me.EmployeeId, divisionId)).ToList();
        var slots = await c.QueryAsync("SELECT TimeSlotId AS id, Label AS label, CONVERT(char(5), StartTime, 108) AS startTime, CONVERT(char(5), EndTime, 108) AS endTime, IsBreak AS isBreak FROM acad.TimeSlots ORDER BY SortOrder");
        object? stats = null;
        if (me.PersonType != "STUDENT")
        {
            stats = await c.QuerySingleAsync("""
                SELECT
                  (SELECT COUNT(*) FROM acad.TimetableEntries e JOIN acad.Timetables t ON t.TimetableId = e.TimetableId AND t.Status = 'PUBLISHED'
                     JOIN acad.Terms tm ON tm.TermId = t.TermId AND tm.IsCurrent = 1 WHERE e.EmployeeId = @emp) AS weeklyLectures,
                  (SELECT COUNT(*) FROM acad.Substitutions WHERE SubstituteEmployeeId = @emp AND Status = 'REQUESTED') AS substitutionRequests,
                  (SELECT COUNT(*) FROM acad.RoomBookings WHERE BookedByEmployeeId = @emp AND Status = 'PENDING') AS pendingBookings,
                  (SELECT COUNT(*) FROM acad.LectureLog WHERE EmployeeId = @emp AND LectureDate >= DATEADD(DAY, -30, @day) AND Status = 'COMPLETED') AS completedLast30
                """, new { emp = me.EmployeeId, day });
        }
        var roomChanges = await c.QueryAsync("""
            SELECT TOP (10) b.PublicId AS id, CONVERT(char(10), b.BookingDate, 23) AS date, CONVERT(char(5), b.StartTime, 108) AS startTime, r.Code AS roomCode, b.Purpose AS purpose, b.Status AS status
            FROM acad.RoomBookings b JOIN acad.Rooms r ON r.RoomId = b.RoomId
            WHERE b.BookingDate BETWEEN @day AND DATEADD(DAY, 7, @day) AND b.Status IN ('APPROVED', 'PENDING')
              AND (b.BookedByEmployeeId = @emp OR (@div IS NOT NULL AND b.DivisionId = @div))
            ORDER BY b.BookingDate, b.StartTime
            """, new { day, emp = me.EmployeeId, div = divisionId });
        return Results.Ok(new { date = day.ToString("yyyy-MM-dd"), dayOfWeek = dow, personType = me.PersonType, holiday, slots, lectures, stats, upcomingBookings = roomChanges });
    }

    /// <summary>
    /// Lectures on a date from the published timetables of the term containing the date, adjusted by approved substitutions
    /// and lecture-log status. Filter by faculty (as original or substitute) or by class.
    /// </summary>
    internal static async Task<IEnumerable<dynamic>> LecturesOnAsync(IDbConnection c, DateTime day, long? employeeId, int? divisionId) =>
        await c.QueryAsync($"""
            SELECT CONVERT(char(10), @day, 23) AS date, e.TimeSlotId AS timeSlotId, ts.Label AS slotLabel, CONVERT(char(5), ts.StartTime, 108) AS startTime, CONVERT(char(5), ts.EndTime, 108) AS endTime,
                   t.DivisionId AS divisionId, {Acad.DivisionLabelSql} AS division, e.SubjectId AS subjectId, s.Code AS subjectCode, s.Name AS subjectName,
                   COALESCE(subEmp.PublicId, emp.PublicId) AS employeeId, COALESCE(subEmp.DisplayName, emp.DisplayName) AS facultyName,
                   emp.DisplayName AS originalFacultyName, CAST(CASE WHEN sub.SubstitutionId IS NULL THEN 0 ELSE 1 END AS BIT) AS isSubstitution,
                   e.RoomId AS roomId, r.Code AS roomCode, e.IsOnline AS isOnline, l.Status AS logStatus, l.Remarks AS logRemarks
            FROM acad.TimetableEntries e
            JOIN acad.Timetables t ON t.TimetableId = e.TimetableId AND t.Status = 'PUBLISHED'
            JOIN acad.Terms tm ON tm.TermId = t.TermId AND @day BETWEEN tm.StartDate AND tm.EndDate
            JOIN acad.Divisions d ON d.DivisionId = t.DivisionId JOIN acad.Courses co ON co.CourseId = d.CourseId
            JOIN acad.TimeSlots ts ON ts.TimeSlotId = e.TimeSlotId JOIN acad.Subjects s ON s.SubjectId = e.SubjectId
            JOIN org.Employees emp ON emp.EmployeeId = e.EmployeeId LEFT JOIN acad.Rooms r ON r.RoomId = e.RoomId
            LEFT JOIN acad.Substitutions sub ON sub.LectureDate = @day AND sub.TimeSlotId = e.TimeSlotId AND sub.DivisionId = t.DivisionId AND sub.Status = 'APPROVED'
            LEFT JOIN org.Employees subEmp ON subEmp.EmployeeId = sub.SubstituteEmployeeId
            LEFT JOIN acad.LectureLog l ON l.LectureDate = @day AND l.TimeSlotId = e.TimeSlotId AND l.DivisionId = t.DivisionId
            WHERE e.DayOfWeek = @dow
              AND (@employeeId IS NULL OR COALESCE(sub.SubstituteEmployeeId, e.EmployeeId) = @employeeId OR e.EmployeeId = @employeeId)
              AND (@divisionId IS NULL OR t.DivisionId = @divisionId)
              AND (@employeeId IS NOT NULL OR @divisionId IS NOT NULL)
            ORDER BY ts.SortOrder
            """, new { day, dow = Acad.Dow(day), employeeId, divisionId });

    // ---- Auto-allocation ---------------------------------------------------------------------------------------------
    sealed record Demand(int DivisionId, string Division, int SubjectId, string Subject, long EmployeeId, string Faculty, int Hours, string? Facility, int Need);
    sealed record RoomInfo(int RoomId, string Code, int Capacity, HashSet<string> Facilities);

    static async Task<IResult> Allocate(AllocateInput i, Db db, HttpContext ctx)
    {
        var sw = Stopwatch.StartNew();
        using var c = await db.OpenAsync();
        var termId = i.TermId ?? await c.QuerySingleOrDefaultAsync<int?>("SELECT TOP (1) TermId FROM acad.Terms WHERE IsCurrent = 1");
        if (termId is null) return Problems.Create(400, "VALIDATION", "Choose the term (or mark one as current).");
        var demands = (await c.QueryAsync<Demand>($"""
            SELECT a.DivisionId, {Acad.DivisionLabelSql} AS Division, a.SubjectId, s.Code AS Subject, a.EmployeeId, e.DisplayName AS Faculty, CAST(s.WeeklyHours AS INT) AS Hours,
                   s.RequiredFacilityCode AS Facility,
                   CASE WHEN d.Strength > (SELECT COUNT(*) FROM acad.Students st WHERE st.DivisionId = d.DivisionId AND st.IsActive = 1) THEN d.Strength
                        ELSE (SELECT COUNT(*) FROM acad.Students st WHERE st.DivisionId = d.DivisionId AND st.IsActive = 1) END AS Need
            FROM acad.SubjectAssignments a JOIN acad.Subjects s ON s.SubjectId = a.SubjectId AND s.IsActive = 1
            JOIN acad.Divisions d ON d.DivisionId = a.DivisionId AND d.IsActive = 1 JOIN acad.Courses co ON co.CourseId = d.CourseId
            JOIN org.Employees e ON e.EmployeeId = a.EmployeeId
            WHERE a.TermId = @termId AND (@all = 1 OR a.DivisionId IN @ids) AND s.WeeklyHours > 0
            """, new { termId, all = i.DivisionIds is not { Length: > 0 }, ids = i.DivisionIds ?? [] })).ToList();
        if (demands.Count == 0) return Problems.Create(400, "VALIDATION", "No faculty-subject assignments for the chosen classes in this term. Assign subjects first.");
        var divisions = demands.Select(d => d.DivisionId).Distinct().ToArray();
        var days = (await c.QueryAsync<int>("SELECT CAST(DayOfWeek AS INT) FROM acad.WorkingDays ORDER BY DayOfWeek")).ToArray();
        var slots = (await c.QueryAsync<int>("SELECT TimeSlotId FROM acad.TimeSlots WHERE IsBreak = 0 ORDER BY SortOrder")).ToArray();
        var rooms = (await c.QueryAsync<(int RoomId, string Code, int Capacity, string Facilities)>("""
            SELECT r.RoomId, r.Code, r.Capacity, ISNULL(STUFF((SELECT ',' + f.FacilityCode FROM acad.RoomFacilities f WHERE f.RoomId = r.RoomId FOR XML PATH('')), 1, 1, ''), '') AS Facilities
            FROM acad.Rooms r WHERE r.Status = 'ACTIVE' AND r.RequiresApproval = 0 ORDER BY r.Capacity
            """)).Select(r => new RoomInfo(r.RoomId, r.Code, r.Capacity, r.Facilities.Split(',', StringSplitOptions.RemoveEmptyEntries).ToHashSet())).ToList();
        var unavailable = (await c.QueryAsync<(long EmployeeId, int DayOfWeek, int? TimeSlotId, string Kind)>("SELECT EmployeeId, CAST(DayOfWeek AS INT) AS DayOfWeek, TimeSlotId, Kind FROM acad.FacultyUnavailability")).ToList();
        // Occupancy from the other classes' current versions (not re-planned in this run).
        var taken = (await c.QueryAsync<(long EmployeeId, int? RoomId, int DayOfWeek, int TimeSlotId)>($"""
            WITH cur AS ({CurrentVersionsSql})
            SELECT x.EmployeeId, x.RoomId, CAST(x.DayOfWeek AS INT) AS DayOfWeek, x.TimeSlotId FROM acad.TimetableEntries x JOIN cur ON cur.TimetableId = x.TimetableId WHERE cur.DivisionId NOT IN @divisions
            """, new { termId, divisions })).ToList();
        var facultyBusy = taken.Select(t => (t.EmployeeId, t.DayOfWeek, t.TimeSlotId)).ToHashSet();
        var roomBusy = taken.Where(t => t.RoomId is not null).Select(t => (t.RoomId!.Value, t.DayOfWeek, t.TimeSlotId)).ToHashSet();
        var classBusy = new HashSet<(int, int, int)>();
        var facultyDay = new Dictionary<(long, int), int>();
        foreach (var t in taken) facultyDay[(t.EmployeeId, t.DayOfWeek)] = facultyDay.GetValueOrDefault((t.EmployeeId, t.DayOfWeek)) + 1;
        var placed = new List<(int DivisionId, int Day, int Slot, int SubjectId, long EmployeeId, int RoomId)>();
        var unassigned = new List<object>();
        var softMisses = 0;

        // Hardest first: needs a facility, then larger classes, then more hours.
        foreach (var d in demands.OrderByDescending(d => d.Facility is not null).ThenByDescending(d => d.Need).ThenByDescending(d => d.Hours))
        {
            var suitable = rooms.Where(r => r.Capacity >= d.Need && (d.Facility is null || r.Facilities.Contains(d.Facility))).ToList();
            var subjectDays = new HashSet<int>();
            for (var h = 0; h < d.Hours; h++)
            {
                if (suitable.Count == 0)
                {
                    unassigned.Add(new { division = d.Division, subject = d.Subject, faculty = d.Faculty, lecture = h + 1, reason = $"No active room seats {d.Need}{(d.Facility is null ? "" : $" with {d.Facility}")}.",
                        suggestion = d.Facility is null ? "Add a larger room or split the class." : $"Add {d.Facility} to a room with at least {d.Need} seats, or mark the lecture online." });
                    continue;
                }
                (int Day, int Slot, RoomInfo Room, int Penalty)? best = null;
                foreach (var day in days.OrderBy(x => subjectDays.Contains(x) ? 1 : 0).ThenBy(x => facultyDay.GetValueOrDefault((d.EmployeeId, x))))
                {
                    foreach (var slot in slots)
                    {
                        if (classBusy.Contains((d.DivisionId, day, slot)) || facultyBusy.Contains((d.EmployeeId, day, slot))) continue;
                        if (unavailable.Any(u => u.EmployeeId == d.EmployeeId && u.DayOfWeek == day && (u.TimeSlotId is null || u.TimeSlotId == slot) && u.Kind == "HARD")) continue;
                        var room = suitable.FirstOrDefault(r => !roomBusy.Contains((r.RoomId, day, slot)));
                        if (room is null) continue;
                        var penalty = (subjectDays.Contains(day) ? 10 : 0) + (facultyDay.GetValueOrDefault((d.EmployeeId, day)) >= 4 ? 5 : 0)
                            + (unavailable.Any(u => u.EmployeeId == d.EmployeeId && u.DayOfWeek == day && (u.TimeSlotId is null || u.TimeSlotId == slot) && u.Kind == "PREFER_NOT") ? 3 : 0);
                        if (best is null || penalty < best.Value.Penalty) best = (day, slot, room, penalty);
                        if (penalty == 0) break;
                    }
                    if (best is { Penalty: 0 }) break;
                }
                if (best is not { } b)
                {
                    unassigned.Add(new { division = d.Division, subject = d.Subject, faculty = d.Faculty, lecture = h + 1,
                        reason = "No period where the class, the faculty member and a suitable room are all free.",
                        suggestion = "Relax the faculty member's unavailability, add a period, assign another faculty member, or place it manually as an online lecture." });
                    continue;
                }
                if (b.Penalty > 0) softMisses++;
                placed.Add((d.DivisionId, b.Day, b.Slot, d.SubjectId, d.EmployeeId, b.Room.RoomId));
                classBusy.Add((d.DivisionId, b.Day, b.Slot));
                facultyBusy.Add((d.EmployeeId, b.Day, b.Slot));
                roomBusy.Add((b.Room.RoomId, b.Day, b.Slot));
                facultyDay[(d.EmployeeId, b.Day)] = facultyDay.GetValueOrDefault((d.EmployeeId, b.Day)) + 1;
                subjectDays.Add(b.Day);
            }
        }

        var user = ctx.User.UserId();
        var drafts = new List<object>();
        using var tx = c.BeginTransaction();
        foreach (var div in divisions)
        {
            var version = await c.ExecuteScalarAsync<int>("SELECT ISNULL(MAX(Version), 0) + 1 FROM acad.Timetables WITH (UPDLOCK, HOLDLOCK) WHERE TermId = @termId AND DivisionId = @div", new { termId, div }, tx);
            var id = await c.QuerySingleAsync<int>("INSERT acad.Timetables (TermId, DivisionId, Version, Status, CreatedByUserId) OUTPUT inserted.TimetableId VALUES (@termId, @div, @version, 'DRAFT', @user)",
                new { termId, div, version, user }, tx);
            await c.ExecuteAsync("INSERT acad.TimetableEntries (TimetableId, DayOfWeek, TimeSlotId, SubjectId, EmployeeId, RoomId, IsOnline) VALUES (@id, @Day, @Slot, @SubjectId, @EmployeeId, @RoomId, 0)",
                placed.Where(p => p.DivisionId == div).Select(p => new { id, p.Day, p.Slot, p.SubjectId, p.EmployeeId, p.RoomId }), tx);
            drafts.Add(new { timetableId = id, divisionId = div, division = demands.First(x => x.DivisionId == div).Division, version, lectures = placed.Count(p => p.DivisionId == div) });
        }
        var toPlace = demands.Sum(d => d.Hours);
        var result = new { termId, toPlace, placed = placed.Count, unassignedCount = unassigned.Count, softMisses, drafts, unassigned, durationMs = sw.ElapsedMilliseconds };
        var runId = await c.QuerySingleAsync<int>("""
            INSERT acad.AllocationRuns (TermId, StartedByUserId, DurationMs, ToPlace, Placed, Unassigned, SoftMisses, ResultJson) OUTPUT inserted.RunId
            VALUES (@termId, @user, @ms, @toPlace, @placed, @unassigned, @softMisses, @json)
            """, new { termId, user, ms = (int)sw.ElapsedMilliseconds, toPlace, placed = placed.Count, unassigned = unassigned.Count, softMisses, json = Db_.Json(result) }, tx);
        await Audit.WriteAsync(c, "USER", user, "TIMETABLE_AUTO_ALLOCATED", "AllocationRun", runId.ToString(), $"Auto-allocation placed {placed.Count}/{toPlace} lectures into drafts", ClientInfo.From(ctx).Ip, tx);
        tx.Commit();
        return Results.Ok(new { runId, result.termId, result.toPlace, result.placed, result.unassignedCount, result.softMisses, result.drafts, result.unassigned, result.durationMs });
    }
}
