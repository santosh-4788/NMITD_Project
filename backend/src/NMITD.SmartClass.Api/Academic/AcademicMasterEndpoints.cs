using System.Data;
using Dapper;
using Microsoft.Data.SqlClient;
using NMITD.SmartClass.Api.Auth;
using NMITD.SmartClass.Api.Chat;
using NMITD.SmartClass.Api.Employees;
using NMITD.SmartClass.Api.Infrastructure;
using NMITD.SmartClass.Api.Security;
using NMITD.SmartClass.Api.Setup;

namespace NMITD.SmartClass.Api.Academic;

/// <summary>
/// /api/v1/acad/* master data (phase P1): academic years, terms, courses, divisions, subjects, faculty-subject assignments,
/// rooms and facilities, time slots, working days, holidays, faculty unavailability, students (with CSV import that creates a
/// Student login) and class channels. Reads: any signed-in user (pick lists). Writes: academic.manage. Every change is audited.
/// </summary>
public static class AcademicMasterEndpoints
{
    public sealed record YearInput(string? Code, string? Name, string? StartDate, string? EndDate, bool? IsCurrent);
    public sealed record TermInput(int? AcademicYearId, string? Code, string? Name, string? StartDate, string? EndDate, bool? IsCurrent);
    public sealed record CourseInput(string? DepartmentCode, string? Code, string? Name, int? DurationYears, bool? IsActive);
    public sealed record DivisionInput(int? CourseId, int? YearOfStudy, string? Code, int? Strength, bool? IsActive);
    public sealed record SubjectInput(int? CourseId, int? YearOfStudy, string? Code, string? Name, int? WeeklyHours, string? RequiredFacilityCode, bool? IsActive);
    public sealed record RoomInput(string? Code, string? Name, string? RoomType, int? Capacity, string? DepartmentCode, bool? RequiresApproval, string? Status, string? Floor, string[]? Facilities);
    public sealed record SlotInput(string? Label, string? StartTime, string? EndTime, int? SortOrder, bool? IsBreak);
    public sealed record HolidayInput(string? Date, string? Name, string? DepartmentCode);
    public sealed record WorkingDaysInput(int[]? Days);
    public sealed record AssignmentInput(int? TermId, int? DivisionId, int? SubjectId, Guid? EmployeeId);
    public sealed record UnavailabilityInput(Guid? EmployeeId, int? DayOfWeek, int? TimeSlotId, string? Kind, string? Reason);
    public sealed record StudentImportInput(string? Csv, bool? DryRun);

    static readonly string[] StudentColumns = ["rollNo", "firstName", "lastName", "email", "mobile", "course", "year", "division"];

    public static RouteGroupBuilder MapAcademicMasterEndpoints(this RouteGroupBuilder api)
    {
        var g = api.MapGroup("/acad");

        // One call for every pick list the academic pages need.
        g.MapGet("/meta", async (Db db) =>
        {
            using var c = await db.OpenAsync();
            using var m = await c.QueryMultipleAsync($"""
                SELECT AcademicYearId AS id, Code AS code, Name AS name, CONVERT(char(10), StartDate, 23) AS startDate, CONVERT(char(10), EndDate, 23) AS endDate, IsCurrent AS isCurrent
                FROM acad.AcademicYears ORDER BY StartDate DESC;
                SELECT t.TermId AS id, t.AcademicYearId AS academicYearId, y.Code AS yearCode, t.Code AS code, t.Name AS name,
                       CONVERT(char(10), t.StartDate, 23) AS startDate, CONVERT(char(10), t.EndDate, 23) AS endDate, t.IsCurrent AS isCurrent
                FROM acad.Terms t JOIN acad.AcademicYears y ON y.AcademicYearId = t.AcademicYearId ORDER BY t.StartDate DESC;
                SELECT co.CourseId AS id, dp.Code AS departmentCode, dp.Name AS departmentName, co.Code AS code, co.Name AS name, co.DurationYears AS durationYears, co.IsActive AS isActive
                FROM acad.Courses co JOIN org.Departments dp ON dp.DepartmentId = co.DepartmentId ORDER BY dp.Name, co.Code;
                SELECT d.DivisionId AS id, d.PublicId AS publicId, d.CourseId AS courseId, co.Code AS courseCode, d.YearOfStudy AS yearOfStudy, d.Code AS code,
                       {Acad.DivisionLabelSql} AS label, d.Strength AS strength, d.IsActive AS isActive,
                       (SELECT COUNT(*) FROM acad.Students s WHERE s.DivisionId = d.DivisionId AND s.IsActive = 1) AS studentCount,
                       cv.PublicId AS conversationId
                FROM acad.Divisions d JOIN acad.Courses co ON co.CourseId = d.CourseId LEFT JOIN chat.TRN_ChatConversation cv ON cv.ConversationId = d.ConversationId
                ORDER BY co.Code, d.YearOfStudy, d.Code;
                SELECT s.SubjectId AS id, s.CourseId AS courseId, co.Code AS courseCode, s.YearOfStudy AS yearOfStudy, s.Code AS code, s.Name AS name,
                       s.WeeklyHours AS weeklyHours, s.RequiredFacilityCode AS requiredFacilityCode, s.IsActive AS isActive
                FROM acad.Subjects s JOIN acad.Courses co ON co.CourseId = s.CourseId ORDER BY co.Code, s.YearOfStudy, s.Code;
                SELECT r.RoomId AS id, r.Code AS code, r.Name AS name, r.RoomType AS roomType, r.Capacity AS capacity, dp.Code AS departmentCode,
                       r.RequiresApproval AS requiresApproval, r.Status AS status, r.Floor AS floor,
                       ISNULL(STUFF((SELECT ',' + rf.FacilityCode FROM acad.RoomFacilities rf WHERE rf.RoomId = r.RoomId ORDER BY rf.FacilityCode FOR XML PATH('')), 1, 1, ''), '') AS facilities
                FROM acad.Rooms r LEFT JOIN org.Departments dp ON dp.DepartmentId = r.DepartmentId ORDER BY r.Code;
                SELECT FacilityCode AS code, Name AS name FROM acad.Facilities ORDER BY Name;
                SELECT TimeSlotId AS id, Label AS label, CONVERT(char(5), StartTime, 108) AS startTime, CONVERT(char(5), EndTime, 108) AS endTime, SortOrder AS sortOrder, IsBreak AS isBreak
                FROM acad.TimeSlots ORDER BY SortOrder, StartTime;
                SELECT DayOfWeek FROM acad.WorkingDays ORDER BY DayOfWeek;
                SELECT h.HolidayId AS id, CONVERT(char(10), h.HolidayDate, 23) AS date, h.Name AS name, dp.Code AS departmentCode
                FROM acad.Holidays h LEFT JOIN org.Departments dp ON dp.DepartmentId = h.DepartmentId ORDER BY h.HolidayDate;
                """);
            var years = await m.ReadAsync();
            var terms = await m.ReadAsync();
            var courses = await m.ReadAsync();
            var divisions = await m.ReadAsync();
            var subjects = await m.ReadAsync();
            var rooms = (await m.ReadAsync()).Select(r => new
            {
                id = (int)r.id, code = (string)r.code, name = (string)r.name, roomType = (string)r.roomType, capacity = (int)r.capacity,
                departmentCode = (string?)r.departmentCode, requiresApproval = (bool)r.requiresApproval, status = (string)r.status, floor = (string?)r.floor,
                facilities = ((string)r.facilities).Split(',', StringSplitOptions.RemoveEmptyEntries),
            });
            var facilities = await m.ReadAsync();
            var slots = await m.ReadAsync();
            var days = await m.ReadAsync<byte>();
            var holidays = await m.ReadAsync();
            return Results.Ok(new { years, terms, courses, divisions, subjects, rooms, facilities, timeSlots = slots, workingDays = days.Select(d => (int)d), holidays });
        }).RequireSession();

        // ---- Years and terms ----------------------------------------------------------------------------------------
        g.MapPost("/years", (YearInput i, Db db, HttpContext ctx) => SaveYear(null, i, db, ctx)).RequirePermission("academic.manage");
        g.MapPut("/years/{id:int}", (int id, YearInput i, Db db, HttpContext ctx) => SaveYear(id, i, db, ctx)).RequirePermission("academic.manage");
        g.MapPost("/terms", (TermInput i, Db db, HttpContext ctx) => SaveTerm(null, i, db, ctx)).RequirePermission("academic.manage");
        g.MapPut("/terms/{id:int}", (int id, TermInput i, Db db, HttpContext ctx) => SaveTerm(id, i, db, ctx)).RequirePermission("academic.manage");

        // ---- Courses, divisions, subjects ---------------------------------------------------------------------------
        g.MapPost("/courses", (CourseInput i, Db db, HttpContext ctx) => SaveCourse(null, i, db, ctx)).RequirePermission("academic.manage");
        g.MapPut("/courses/{id:int}", (int id, CourseInput i, Db db, HttpContext ctx) => SaveCourse(id, i, db, ctx)).RequirePermission("academic.manage");
        g.MapPost("/divisions", (DivisionInput i, Db db, HttpContext ctx) => SaveDivision(null, i, db, ctx)).RequirePermission("academic.manage");
        g.MapPut("/divisions/{id:int}", (int id, DivisionInput i, Db db, HttpContext ctx) => SaveDivision(id, i, db, ctx)).RequirePermission("academic.manage");
        g.MapPost("/subjects", (SubjectInput i, Db db, HttpContext ctx) => SaveSubject(null, i, db, ctx)).RequirePermission("academic.manage");
        g.MapPut("/subjects/{id:int}", (int id, SubjectInput i, Db db, HttpContext ctx) => SaveSubject(id, i, db, ctx)).RequirePermission("academic.manage");

        // ---- Rooms, slots, days, holidays ---------------------------------------------------------------------------
        g.MapPost("/rooms", (RoomInput i, Db db, HttpContext ctx) => SaveRoom(null, i, db, ctx)).RequirePermission("academic.manage");
        g.MapPut("/rooms/{id:int}", (int id, RoomInput i, Db db, HttpContext ctx) => SaveRoom(id, i, db, ctx)).RequirePermission("academic.manage");
        g.MapPost("/timeslots", (SlotInput i, Db db, HttpContext ctx) => SaveSlot(null, i, db, ctx)).RequirePermission("academic.manage");
        g.MapPut("/timeslots/{id:int}", (int id, SlotInput i, Db db, HttpContext ctx) => SaveSlot(id, i, db, ctx)).RequirePermission("academic.manage");
        g.MapPut("/working-days", async (WorkingDaysInput i, Db db, HttpContext ctx) =>
        {
            var days = (i.Days ?? []).Where(d => d is >= 1 and <= 7).Distinct().OrderBy(d => d).ToArray();
            if (days.Length == 0) return Problems.Create(400, "VALIDATION", "Choose at least one working day.");
            using var c = await db.OpenAsync();
            using var tx = c.BeginTransaction();
            await c.ExecuteAsync("DELETE acad.WorkingDays", transaction: tx);
            await c.ExecuteAsync("INSERT acad.WorkingDays (DayOfWeek) VALUES (@d)", days.Select(d => new { d }), tx);
            await Audit.WriteAsync(c, "USER", ctx.User.UserId(), "WORKING_DAYS_CHANGED", "WorkingDays", null, "Working days changed", ClientInfo.From(ctx).Ip, tx, newValues: new { days });
            tx.Commit();
            return Results.NoContent();
        }).RequirePermission("academic.manage");
        g.MapPost("/holidays", async (HolidayInput i, Db db, HttpContext ctx) =>
        {
            var v = new Validator();
            var date = Acad.ParseDate(i.Date);
            if (date is null) v.Add("date", "Enter the date as yyyy-mm-dd.");
            var name = v.Required("name", i.Name, 150, "Name");
            if (!v.IsValid) return v.Problem();
            using var c = await db.OpenAsync();
            var dept = await DeptIdAsync(c, i.DepartmentCode, v);
            if (!v.IsValid) return v.Problem();
            try
            {
                var id = await c.QuerySingleAsync<int>("INSERT acad.Holidays (HolidayDate, Name, DepartmentId) OUTPUT inserted.HolidayId VALUES (@date, @name, @dept)", new { date, name, dept });
                await Audit.WriteAsync(c, "USER", ctx.User.UserId(), "HOLIDAY_CREATED", "Holiday", id.ToString(), $"Holiday {name} on {i.Date}", ClientInfo.From(ctx).Ip);
                return Results.Json(new { id }, statusCode: 201);
            }
            catch (SqlException e) when (e.IsUniqueViolation()) { return Db_.Conflict("That date is already a holiday."); }
        }).RequirePermission("academic.manage");
        g.MapDelete("/holidays/{id:int}", async (int id, Db db, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            if (await c.ExecuteAsync("DELETE acad.Holidays WHERE HolidayId = @id", new { id }) == 0) return Db_.NotFound("Holiday");
            await Audit.WriteAsync(c, "USER", ctx.User.UserId(), "HOLIDAY_DELETED", "Holiday", id.ToString(), "Holiday removed", ClientInfo.From(ctx).Ip);
            return Results.NoContent();
        }).RequirePermission("academic.manage");

        // ---- Faculty-subject assignments ----------------------------------------------------------------------------
        g.MapGet("/assignments", async (int? termId, int? divisionId, Db db) =>
        {
            using var c = await db.OpenAsync();
            return Results.Ok(await c.QueryAsync($"""
                SELECT a.AssignmentId AS id, a.TermId AS termId, a.DivisionId AS divisionId, {Acad.DivisionLabelSql} AS division,
                       a.SubjectId AS subjectId, s.Code AS subjectCode, s.Name AS subjectName, s.WeeklyHours AS weeklyHours,
                       e.PublicId AS employeeId, e.DisplayName AS facultyName
                FROM acad.SubjectAssignments a JOIN acad.Divisions d ON d.DivisionId = a.DivisionId JOIN acad.Courses co ON co.CourseId = d.CourseId
                JOIN acad.Subjects s ON s.SubjectId = a.SubjectId JOIN org.Employees e ON e.EmployeeId = a.EmployeeId
                WHERE (@termId IS NULL OR a.TermId = @termId) AND (@divisionId IS NULL OR a.DivisionId = @divisionId)
                ORDER BY co.Code, d.YearOfStudy, d.Code, s.Code
                """, new { termId, divisionId }));
        }).RequireSession();
        g.MapPost("/assignments", async (AssignmentInput i, Db db, HttpContext ctx) =>
        {
            var v = new Validator();
            if (i.TermId is null) v.Add("termId", "Choose the term.");
            if (i.DivisionId is null) v.Add("divisionId", "Choose the class.");
            if (i.SubjectId is null) v.Add("subjectId", "Choose the subject.");
            if (i.EmployeeId is null) v.Add("employeeId", "Choose the faculty member.");
            if (!v.IsValid) return v.Problem();
            using var c = await db.OpenAsync();
            var emp = await c.QuerySingleOrDefaultAsync<long?>("SELECT EmployeeId FROM org.Employees WHERE PublicId = @id AND IsActive = 1 AND PersonType = 'STAFF'", new { id = i.EmployeeId });
            if (emp is null) return Problems.Create(400, "VALIDATION", "Faculty member not found (students cannot teach a subject).");
            using var tx = c.BeginTransaction();
            await c.ExecuteAsync("""
                MERGE acad.SubjectAssignments WITH (HOLDLOCK) AS t
                USING (SELECT @termId AS TermId, @divisionId AS DivisionId, @subjectId AS SubjectId) AS s
                ON t.TermId = s.TermId AND t.DivisionId = s.DivisionId AND t.SubjectId = s.SubjectId
                WHEN MATCHED THEN UPDATE SET EmployeeId = @emp
                WHEN NOT MATCHED THEN INSERT (TermId, DivisionId, SubjectId, EmployeeId) VALUES (@termId, @divisionId, @subjectId, @emp);
                """, new { termId = i.TermId, divisionId = i.DivisionId, subjectId = i.SubjectId, emp }, tx);
            await Acad.SyncClassChannelAsync(c, i.DivisionId!.Value, ctx.User.UserId(), tx);
            await Audit.WriteAsync(c, "USER", ctx.User.UserId(), "SUBJECT_ASSIGNED", "SubjectAssignment", $"{i.TermId}/{i.DivisionId}/{i.SubjectId}", "Faculty assigned to subject", ClientInfo.From(ctx).Ip, tx, newValues: i);
            tx.Commit();
            return Results.NoContent();
        }).RequirePermission("academic.manage");
        g.MapDelete("/assignments/{id:int}", async (int id, Db db, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            using var tx = c.BeginTransaction();
            var div = await c.QuerySingleOrDefaultAsync<int?>("DELETE acad.SubjectAssignments OUTPUT deleted.DivisionId WHERE AssignmentId = @id", new { id }, tx);
            if (div is null) return Db_.NotFound("Assignment");
            await Acad.SyncClassChannelAsync(c, div.Value, ctx.User.UserId(), tx);
            await Audit.WriteAsync(c, "USER", ctx.User.UserId(), "SUBJECT_UNASSIGNED", "SubjectAssignment", id.ToString(), "Faculty assignment removed", ClientInfo.From(ctx).Ip, tx);
            tx.Commit();
            return Results.NoContent();
        }).RequirePermission("academic.manage");

        // ---- Faculty unavailability (faculty manage their own; coordinators anyone's) ------------------------------
        g.MapGet("/unavailability", async (Guid? employeeId, Db db, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var me = await Acad.MeAsync(c, ctx);
            var all = ctx.User.Can("timetable.edit") || ctx.User.Can("academic.manage");
            return Results.Ok(await c.QueryAsync("""
                SELECT u.UnavailabilityId AS id, e.PublicId AS employeeId, e.DisplayName AS facultyName, u.DayOfWeek AS dayOfWeek, u.TimeSlotId AS timeSlotId,
                       ts.Label AS slotLabel, u.Kind AS kind, u.Reason AS reason
                FROM acad.FacultyUnavailability u JOIN org.Employees e ON e.EmployeeId = u.EmployeeId LEFT JOIN acad.TimeSlots ts ON ts.TimeSlotId = u.TimeSlotId
                WHERE (@all = 1 AND (@employeeId IS NULL OR e.PublicId = @employeeId)) OR (@all = 0 AND u.EmployeeId = @mine)
                ORDER BY e.DisplayName, u.DayOfWeek, ts.SortOrder
                """, new { all, employeeId, mine = me?.EmployeeId ?? -1 }));
        }).RequireSession();
        g.MapPost("/unavailability", async (UnavailabilityInput i, Db db, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var me = await Acad.MeAsync(c, ctx);
            if (me is null) return Acad.NotLinked();
            long emp = me.EmployeeId;
            if (i.EmployeeId is { } other && (ctx.User.Can("timetable.edit") || ctx.User.Can("academic.manage")))
                emp = await c.QuerySingleOrDefaultAsync<long?>("SELECT EmployeeId FROM org.Employees WHERE PublicId = @other", new { other }) ?? 0;
            if (emp == 0) return Db_.NotFound("Faculty member");
            if (i.DayOfWeek is not (>= 1 and <= 7)) return Problems.Create(400, "VALIDATION", "Choose a day.");
            var kind = i.Kind == "PREFER_NOT" ? "PREFER_NOT" : "HARD";
            var id = await c.QuerySingleAsync<int>("""
                INSERT acad.FacultyUnavailability (EmployeeId, DayOfWeek, TimeSlotId, Kind, Reason) OUTPUT inserted.UnavailabilityId VALUES (@emp, @day, @slot, @kind, @reason)
                """, new { emp, day = i.DayOfWeek, slot = i.TimeSlotId, kind, reason = i.Reason is { Length: > 200 } r ? r[..200] : i.Reason });
            return Results.Json(new { id }, statusCode: 201);
        }).RequireAnyPermission("lectures.track", "timetable.edit", "academic.manage");
        g.MapDelete("/unavailability/{id:int}", async (int id, Db db, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var me = await Acad.MeAsync(c, ctx);
            var all = ctx.User.Can("timetable.edit") || ctx.User.Can("academic.manage");
            var n = await c.ExecuteAsync("DELETE acad.FacultyUnavailability WHERE UnavailabilityId = @id AND (@all = 1 OR EmployeeId = @mine)", new { id, all, mine = me?.EmployeeId ?? -1 });
            return n == 0 ? Db_.NotFound("Entry") : Results.NoContent();
        }).RequireAnyPermission("lectures.track", "timetable.edit", "academic.manage");

        // ---- Students -----------------------------------------------------------------------------------------------
        g.MapGet("/students", async (int? divisionId, string? search, Db db) =>
        {
            using var c = await db.OpenAsync();
            return Results.Ok(await c.QueryAsync($"""
                SELECT TOP (500) s.StudentId AS id, e.PublicId AS employeeId, s.RollNo AS rollNo, e.DisplayName AS name, e.OfficialEmail AS email, e.Mobile AS mobile,
                       s.DivisionId AS divisionId, {Acad.DivisionLabelSql} AS division, s.IsActive AS isActive,
                       CAST(CASE WHEN u.UserId IS NULL THEN 0 ELSE 1 END AS BIT) AS hasLogin
                FROM acad.Students s JOIN org.Employees e ON e.EmployeeId = s.EmployeeId JOIN acad.Divisions d ON d.DivisionId = s.DivisionId
                JOIN acad.Courses co ON co.CourseId = d.CourseId LEFT JOIN auth.Users u ON u.EmployeeId = e.EmployeeId
                WHERE (@divisionId IS NULL OR s.DivisionId = @divisionId) AND (@search IS NULL OR e.DisplayName LIKE '%' + @search + '%' OR s.RollNo = @search OR e.OfficialEmail LIKE @search + '%')
                ORDER BY co.Code, d.YearOfStudy, d.Code, s.RollNo
                """, new { divisionId, search = string.IsNullOrWhiteSpace(search) ? null : search.Trim() }));
        }).RequireAnyPermission("academic.manage", "timetable.edit", "lectures.track", "exams.manage");
        g.MapGet("/students/import/template", () => Results.Text(string.Join(',', StudentColumns) + "\r\n101,Asha,Kulkarni,asha.kulkarni@student.nmitd.edu,9800000001,BMS,1,A\r\n", "text/csv"))
            .RequirePermission("academic.manage");
        g.MapPost("/students/import", (StudentImportInput i, Db db, Passwords passwords, HttpContext ctx) => ImportStudents(i, db, passwords, ctx)).RequirePermission("academic.manage");

        // ---- Class channels -----------------------------------------------------------------------------------------
        g.MapPost("/divisions/{id:int}/channel", async (int id, Db db, ChatPush push, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            if (await c.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM acad.Divisions WHERE DivisionId = @id", new { id }) == 0) return Db_.NotFound("Class");
            using var tx = c.BeginTransaction();
            var (cid, added, removed) = await Acad.SyncClassChannelAsync(c, id, ctx.User.UserId(), tx);
            await Audit.WriteAsync(c, "USER", ctx.User.UserId(), "CLASS_CHANNEL_SYNCED", "Division", id.ToString(), $"Class channel synced: {added.Count} added, {removed.Count} removed", ClientInfo.From(ctx).Ip, tx);
            tx.Commit();
            await push.ToUsersAsync(added.Concat(removed), "conversation.refresh", new { });
            var publicId = await c.ExecuteScalarAsync<Guid>("SELECT PublicId FROM chat.TRN_ChatConversation WHERE ConversationId = @cid", new { cid });
            return Results.Ok(new { conversationId = publicId, added = added.Count, removed = removed.Count });
        }).RequirePermission("academic.manage");

        return g;
    }

    // ---- Save helpers ------------------------------------------------------------------------------------------------
    static async Task<long?> DeptIdAsync(IDbConnection c, string? code, Validator v, string field = "departmentCode", bool required = false)
    {
        if (string.IsNullOrWhiteSpace(code)) { if (required) v.Add(field, "Choose the department."); return null; }
        var id = await c.QuerySingleOrDefaultAsync<long?>("SELECT DepartmentId FROM org.Departments WHERE Code = @code AND IsActive = 1", new { code = code.Trim().ToUpperInvariant() });
        if (id is null) v.Add(field, "Department not found.");
        return id;
    }

    static async Task<IResult> Exec(Db db, HttpContext ctx, string entity, int? id, Func<IDbConnection, IDbTransaction, Task<int>> write, object input, string? duplicate = null)
    {
        using var c = await db.OpenAsync();
        try
        {
            using var tx = c.BeginTransaction();
            var newId = await write(c, tx);
            if (newId == 0) return Db_.NotFound(entity);
            await Audit.WriteAsync(c, "USER", ctx.User.UserId(), $"{entity.ToUpperInvariant().Replace(' ', '_')}_{(id is null ? "CREATED" : "UPDATED")}", entity, newId.ToString(),
                $"{entity} {(id is null ? "created" : "updated")}", ClientInfo.From(ctx).Ip, tx, newValues: input);
            tx.Commit();
            return id is null ? Results.Json(new { id = newId }, statusCode: 201) : Results.NoContent();
        }
        catch (SqlException e) when (e.IsUniqueViolation()) { return Db_.Conflict(duplicate ?? $"A {entity.ToLowerInvariant()} with this code already exists."); }
        catch (SqlException e) when (e.Number == 547) { return Db_.Conflict($"The {entity.ToLowerInvariant()} refers to a record that does not exist or is still in use."); }
    }

    static IResult? Dates(Validator v, string? start, string? end, out DateTime? s, out DateTime? e)
    {
        s = Acad.ParseDate(start); e = Acad.ParseDate(end);
        if (s is null) v.Add("startDate", "Enter the start date as yyyy-mm-dd.");
        if (e is null) v.Add("endDate", "Enter the end date as yyyy-mm-dd.");
        if (s is not null && e is not null && e <= s) v.Add("endDate", "The end date must be after the start date.");
        return v.IsValid ? null : v.Problem();
    }

    static Task<IResult> SaveYear(int? id, YearInput i, Db db, HttpContext ctx)
    {
        var v = new Validator();
        var code = v.Code("code", i.Code, "Code", 20);
        var name = v.Required("name", i.Name, 100, "Name");
        if (Dates(v, i.StartDate, i.EndDate, out var s, out var e) is { } bad) return Task.FromResult(bad);
        var p = new { id, code, name, s, e, cur = i.IsCurrent == true };
        return Exec(db, ctx, "Academic year", id, async (c, tx) =>
        {
            if (p.cur) await c.ExecuteAsync("UPDATE acad.AcademicYears SET IsCurrent = 0", transaction: tx);
            return id is null
                ? await c.QuerySingleAsync<int>("INSERT acad.AcademicYears (Code, Name, StartDate, EndDate, IsCurrent) OUTPUT inserted.AcademicYearId VALUES (@code, @name, @s, @e, @cur)", p, tx)
                : await c.ExecuteAsync("UPDATE acad.AcademicYears SET Code = @code, Name = @name, StartDate = @s, EndDate = @e, IsCurrent = @cur WHERE AcademicYearId = @id", p, tx) * id.Value;
        }, i);
    }

    static Task<IResult> SaveTerm(int? id, TermInput i, Db db, HttpContext ctx)
    {
        var v = new Validator();
        var code = v.Code("code", i.Code, "Code", 20);
        var name = v.Required("name", i.Name, 100, "Name");
        if (i.AcademicYearId is null) v.Add("academicYearId", "Choose the academic year.");
        if (Dates(v, i.StartDate, i.EndDate, out var s, out var e) is { } bad) return Task.FromResult(bad);
        var p = new { id, y = i.AcademicYearId, code, name, s, e, cur = i.IsCurrent == true };
        return Exec(db, ctx, "Term", id, async (c, tx) =>
        {
            if (p.cur) await c.ExecuteAsync("UPDATE acad.Terms SET IsCurrent = 0", transaction: tx);
            return id is null
                ? await c.QuerySingleAsync<int>("INSERT acad.Terms (AcademicYearId, Code, Name, StartDate, EndDate, IsCurrent) OUTPUT inserted.TermId VALUES (@y, @code, @name, @s, @e, @cur)", p, tx)
                : await c.ExecuteAsync("UPDATE acad.Terms SET AcademicYearId = @y, Code = @code, Name = @name, StartDate = @s, EndDate = @e, IsCurrent = @cur WHERE TermId = @id", p, tx) * id.Value;
        }, i);
    }

    static async Task<IResult> SaveCourse(int? id, CourseInput i, Db db, HttpContext ctx)
    {
        var v = new Validator();
        var code = v.Code("code", i.Code, "Code", 20);
        var name = v.Required("name", i.Name, 150, "Name");
        if (i.DurationYears is not null and not (>= 1 and <= 6)) v.Add("durationYears", "Duration must be 1 to 6 years.");
        long? dept;
        using (var c0 = await db.OpenAsync()) dept = await DeptIdAsync(c0, i.DepartmentCode, v, required: true);
        if (!v.IsValid) return v.Problem();
        var p = new { id, dept, code, name, dur = i.DurationYears ?? 3, active = i.IsActive ?? true };
        return await Exec(db, ctx, "Course", id, async (c, tx) => id is null
            ? await c.QuerySingleAsync<int>("INSERT acad.Courses (DepartmentId, Code, Name, DurationYears, IsActive) OUTPUT inserted.CourseId VALUES (@dept, @code, @name, @dur, @active)", p, tx)
            : await c.ExecuteAsync("UPDATE acad.Courses SET DepartmentId = @dept, Code = @code, Name = @name, DurationYears = @dur, IsActive = @active WHERE CourseId = @id", p, tx) * id.Value, i);
    }

    static Task<IResult> SaveDivision(int? id, DivisionInput i, Db db, HttpContext ctx)
    {
        var v = new Validator();
        var code = v.Required("code", i.Code?.Trim().ToUpperInvariant(), 10, "Division");
        if (i.CourseId is null) v.Add("courseId", "Choose the course.");
        if (i.YearOfStudy is not (>= 1 and <= 6)) v.Add("yearOfStudy", "Year must be 1 to 6.");
        if (i.Strength is < 0) v.Add("strength", "Strength cannot be negative.");
        if (!v.IsValid) return Task.FromResult(v.Problem());
        var p = new { id, course = i.CourseId, year = i.YearOfStudy, code, strength = i.Strength ?? 0, active = i.IsActive ?? true };
        return Exec(db, ctx, "Division", id, async (c, tx) => id is null
            ? await c.QuerySingleAsync<int>("INSERT acad.Divisions (CourseId, YearOfStudy, Code, Strength, IsActive) OUTPUT inserted.DivisionId VALUES (@course, @year, @code, @strength, @active)", p, tx)
            : await c.ExecuteAsync("UPDATE acad.Divisions SET CourseId = @course, YearOfStudy = @year, Code = @code, Strength = @strength, IsActive = @active WHERE DivisionId = @id", p, tx) * id.Value,
            i, "This class (course, year and division) already exists.");
    }

    static Task<IResult> SaveSubject(int? id, SubjectInput i, Db db, HttpContext ctx)
    {
        var v = new Validator();
        var code = v.Code("code", i.Code, "Code", 20);
        var name = v.Required("name", i.Name, 150, "Name");
        if (i.CourseId is null) v.Add("courseId", "Choose the course.");
        if (i.YearOfStudy is not (>= 1 and <= 6)) v.Add("yearOfStudy", "Year must be 1 to 6.");
        if (i.WeeklyHours is not null and not (>= 0 and <= 20)) v.Add("weeklyHours", "Weekly lectures must be 0 to 20.");
        if (!v.IsValid) return Task.FromResult(v.Problem());
        var p = new { id, course = i.CourseId, year = i.YearOfStudy, code, name, hours = i.WeeklyHours ?? 3, fac = string.IsNullOrWhiteSpace(i.RequiredFacilityCode) ? null : i.RequiredFacilityCode, active = i.IsActive ?? true };
        return Exec(db, ctx, "Subject", id, async (c, tx) => id is null
            ? await c.QuerySingleAsync<int>("INSERT acad.Subjects (CourseId, YearOfStudy, Code, Name, WeeklyHours, RequiredFacilityCode, IsActive) OUTPUT inserted.SubjectId VALUES (@course, @year, @code, @name, @hours, @fac, @active)", p, tx)
            : await c.ExecuteAsync("UPDATE acad.Subjects SET CourseId = @course, YearOfStudy = @year, Code = @code, Name = @name, WeeklyHours = @hours, RequiredFacilityCode = @fac, IsActive = @active WHERE SubjectId = @id", p, tx) * id.Value, i);
    }

    static async Task<IResult> SaveRoom(int? id, RoomInput i, Db db, HttpContext ctx)
    {
        var v = new Validator();
        var code = v.Code("code", i.Code, "Code", 20);
        var name = v.Required("name", i.Name, 100, "Name");
        var type = (i.RoomType ?? "CLASSROOM").Trim().ToUpperInvariant();
        if (type is not ("CLASSROOM" or "LAB" or "HALL" or "SEMINAR")) v.Add("roomType", "Room type must be classroom, lab, hall or seminar room.");
        var status = (i.Status ?? "ACTIVE").Trim().ToUpperInvariant();
        if (status is not ("ACTIVE" or "MAINTENANCE" or "INACTIVE")) v.Add("status", "Unknown status.");
        if (i.Capacity is not (> 0 and <= 2000)) v.Add("capacity", "Capacity must be between 1 and 2000.");
        long? dept;
        using (var c0 = await db.OpenAsync()) dept = await DeptIdAsync(c0, i.DepartmentCode, v);
        if (!v.IsValid) return v.Problem();
        var facilities = (i.Facilities ?? []).Select(f => f.Trim().ToUpperInvariant()).Where(f => f.Length > 0).Distinct().ToArray();
        var p = new { id, code, name, type, cap = i.Capacity, dept, appr = i.RequiresApproval == true, status, floor = i.Floor is { Length: > 30 } f0 ? f0[..30] : i.Floor };
        return await Exec(db, ctx, "Room", id, async (c, tx) =>
        {
            var rid = id is null
                ? await c.QuerySingleAsync<int>("INSERT acad.Rooms (Code, Name, RoomType, Capacity, DepartmentId, RequiresApproval, Status, Floor) OUTPUT inserted.RoomId VALUES (@code, @name, @type, @cap, @dept, @appr, @status, @floor)", p, tx)
                : await c.ExecuteAsync("UPDATE acad.Rooms SET Code = @code, Name = @name, RoomType = @type, Capacity = @cap, DepartmentId = @dept, RequiresApproval = @appr, Status = @status, Floor = @floor WHERE RoomId = @id", p, tx) * id.Value;
            if (rid == 0) return 0;
            await c.ExecuteAsync("DELETE acad.RoomFacilities WHERE RoomId = @rid", new { rid }, tx);
            await c.ExecuteAsync("INSERT acad.RoomFacilities (RoomId, FacilityCode) SELECT @rid, FacilityCode FROM acad.Facilities WHERE FacilityCode IN @facilities", new { rid, facilities }, tx);
            return rid;
        }, i);
    }

    static Task<IResult> SaveSlot(int? id, SlotInput i, Db db, HttpContext ctx)
    {
        var v = new Validator();
        var label = v.Required("label", i.Label, 30, "Label");
        var s = Acad.ParseTime(i.StartTime); var e = Acad.ParseTime(i.EndTime);
        if (s is null) v.Add("startTime", "Enter the start time as HH:mm.");
        if (e is null) v.Add("endTime", "Enter the end time as HH:mm.");
        if (s is not null && e is not null && e <= s) v.Add("endTime", "The end time must be after the start time.");
        if (!v.IsValid) return Task.FromResult(v.Problem());
        var p = new { id, label, s, e, sort = i.SortOrder ?? (int)s!.Value.TotalMinutes, brk = i.IsBreak == true };
        return Exec(db, ctx, "Time slot", id, async (c, tx) => id is null
            ? await c.QuerySingleAsync<int>("INSERT acad.TimeSlots (Label, StartTime, EndTime, SortOrder, IsBreak) OUTPUT inserted.TimeSlotId VALUES (@label, @s, @e, @sort, @brk)", p, tx)
            : await c.ExecuteAsync("UPDATE acad.TimeSlots SET Label = @label, StartTime = @s, EndTime = @e, SortOrder = @sort, IsBreak = @brk WHERE TimeSlotId = @id", p, tx) * id.Value,
            i, "Another time slot already starts at that time.");
    }

    // ---- Student import ----------------------------------------------------------------------------------------------
    /// <summary>
    /// CSV columns: rollNo, firstName, lastName, email, mobile, course, year, division. Each new student becomes an org.Employees
    /// profile (PersonType STUDENT, department of the course, designation STUDENT), a login with the Student role and a one-time
    /// password (shown once, must be changed at first sign-in), and an acad.Students enrolment. Existing students (same e-mail)
    /// are moved to the given class. Dry run validates without saving. Class channels of affected classes are synced.
    /// </summary>
    static async Task<IResult> ImportStudents(StudentImportInput input, Db db, Passwords passwords, HttpContext ctx)
    {
        if (string.IsNullOrWhiteSpace(input.Csv)) return Problems.Create(400, "VALIDATION", "Paste or upload the CSV first.");
        var rows = Csv.Parse(input.Csv);
        if (rows.Count < 2) return Problems.Create(400, "VALIDATION", "The CSV needs a header row and at least one student.");
        var header = rows[0].Select(h => h.Trim()).ToList();
        int Col(string name) => header.FindIndex(h => h.Equals(name, StringComparison.OrdinalIgnoreCase));
        var missing = StudentColumns.Where(cn => cn is not ("lastName" or "mobile") && Col(cn) < 0).ToArray();
        if (missing.Length > 0) return Problems.Create(400, "VALIDATION", "Missing column(s): " + string.Join(", ", missing));
        if (rows.Count > 2001) return Problems.Create(400, "VALIDATION", "Import at most 2000 students at a time.");

        using var c = await db.OpenAsync();
        var divisions = (await c.QueryAsync<(int DivisionId, string Course, int Year, string Code, long DepartmentId)>("""
            SELECT d.DivisionId, co.Code AS Course, d.YearOfStudy AS [Year], d.Code, co.DepartmentId FROM acad.Divisions d JOIN acad.Courses co ON co.CourseId = d.CourseId WHERE d.IsActive = 1
            """)).ToList();
        var results = new List<ImportRow>();
        var plan = new List<(int Row, string Roll, string First, string? Last, string Email, string? Mobile, int DivisionId, long DepartmentId)>();
        var seenEmails = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        for (var r = 1; r < rows.Count; r++)
        {
            var row = rows[r];
            if (row.All(string.IsNullOrWhiteSpace)) continue;
            string? Get(string name) { var i = Col(name); return i >= 0 && i < row.Count ? row[i].Trim() : null; }
            var v = new Validator();
            var roll = v.Required("rollNo", Get("rollNo"), 20, "Roll no.");
            var first = v.Required("firstName", Get("firstName"), 100, "First name");
            var last = v.Optional("lastName", Get("lastName"), 100, "Last name");
            var email = v.Email("email", Get("email"), "E-mail");
            var mobile = string.IsNullOrWhiteSpace(Get("mobile")) ? null : v.Mobile("mobile", Get("mobile"));
            var div = divisions.FirstOrDefault(d => d.Course.Equals(Get("course"), StringComparison.OrdinalIgnoreCase)
                && d.Year.ToString() == Get("year") && d.Code.Equals(Get("division"), StringComparison.OrdinalIgnoreCase));
            if (div.DivisionId == 0) v.Add("division", $"Class {Get("course")} year {Get("year")} division {Get("division")} not found.");
            if (email is not null && !seenEmails.Add(email)) v.Add("email", "Duplicate e-mail in this file.");
            if (!v.IsValid)
            {
                results.Add(new ImportRow(r + 1, email, "ERROR", v.Errors));
                continue;
            }
            plan.Add((r + 1, roll!, first!, last, email!, mobile, div.DivisionId, div.DepartmentId));
        }
        if (input.DryRun != false || results.Count > 0)
        {
            var errorCount = results.Count;
            foreach (var p in plan) results.Add(new ImportRow(p.Row, p.Email, "OK", null));
            return Results.Ok(new { applied = false, dryRun = input.DryRun != false, valid = plan.Count, errors = errorCount, rows = results.OrderBy(x => x.Row) });
        }

        using var tx = c.BeginTransaction();
        var designationId = await c.QuerySingleOrDefaultAsync<long?>("SELECT DesignationId FROM org.Designations WHERE Code = 'STUDENT'", transaction: tx)
            ?? await c.QuerySingleAsync<long>("INSERT org.Designations (Code, Name, [Level], CreatedByUserId) OUTPUT inserted.DesignationId VALUES ('STUDENT', N'Student', 100, @u)", new { u = ctx.User.UserId() }, tx);
        var studentRole = await c.QuerySingleAsync<int>("SELECT RoleId FROM auth.Roles WHERE Code = 'Student'", transaction: tx);
        var created = new List<object>();
        var touched = new HashSet<int>();
        var actor = ctx.User.UserId();
        foreach (var p in plan)
        {
            var existing = await c.QuerySingleOrDefaultAsync<(long EmployeeId, string PersonType)>("SELECT EmployeeId, PersonType FROM org.Employees WHERE OfficialEmail = @Email", new { p.Email }, tx);
            if (existing.EmployeeId != 0 && existing.PersonType != "STUDENT")
            {
                tx.Rollback();
                return Db_.Conflict($"Row {p.Row}: {p.Email} belongs to a staff profile and cannot be imported as a student.");
            }
            long empId = existing.EmployeeId;
            if (empId == 0)
            {
                var code = await NextStudentCodeAsync(c, tx);
                empId = await c.QuerySingleAsync<long>("""
                    INSERT org.Employees (EmployeeCode, FirstName, LastName, DisplayName, OfficialEmail, Mobile, DepartmentId, DesignationId, PersonType, CreatedByUserId)
                    OUTPUT inserted.EmployeeId VALUES (@code, @First, @Last, @display, @Email, @Mobile, @DepartmentId, @designationId, 'STUDENT', @actor)
                    """, new { code, p.First, p.Last, display = string.IsNullOrWhiteSpace(p.Last) ? p.First : $"{p.First} {p.Last}", p.Email, p.Mobile, p.DepartmentId, designationId, actor }, tx);
            }
            var prevDivision = await c.QuerySingleOrDefaultAsync<int?>("SELECT DivisionId FROM acad.Students WHERE EmployeeId = @empId", new { empId }, tx);
            try
            {
                if (prevDivision is null)
                    await c.ExecuteAsync("INSERT acad.Students (EmployeeId, DivisionId, RollNo) VALUES (@empId, @DivisionId, @Roll)", new { empId, p.DivisionId, p.Roll }, tx);
                else
                {
                    await c.ExecuteAsync("UPDATE acad.Students SET DivisionId = @DivisionId, RollNo = @Roll, IsActive = 1 WHERE EmployeeId = @empId", new { empId, p.DivisionId, p.Roll }, tx);
                    touched.Add(prevDivision.Value);
                }
            }
            catch (SqlException e) when (e.IsUniqueViolation())
            {
                tx.Rollback();
                return Db_.Conflict($"Row {p.Row}: roll no. {p.Roll} is already used in that class.");
            }
            touched.Add(p.DivisionId);
            string? oneTime = null;
            if (await c.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM auth.Users WHERE EmployeeId = @empId OR Email = @Email", new { empId, p.Email }, tx) == 0)
            {
                oneTime = AdminBootstrap.GeneratePassword();
                var userId = await c.QuerySingleAsync<long>("""
                    INSERT auth.Users (Email, EmployeeId, PasswordHash, PasswordChangedUtc, MustChangePassword, CreatedByUserId) OUTPUT inserted.UserId
                    VALUES (@Email, @empId, @hash, SYSUTCDATETIME(), 1, @actor)
                    """, new { p.Email, empId, hash = passwords.Hash(oneTime), actor }, tx);
                await c.ExecuteAsync("INSERT auth.UserRoles (UserId, RoleId, AssignedByUserId) VALUES (@userId, @studentRole, @actor)", new { userId, studentRole, actor }, tx);
            }
            created.Add(new { row = p.Row, email = p.Email, rollNo = p.Roll, status = existing.EmployeeId == 0 ? "CREATED" : "UPDATED", oneTimePassword = oneTime });
        }
        foreach (var d in touched) await Acad.SyncClassChannelAsync(c, d, actor, tx);
        await Audit.WriteAsync(c, "USER", actor, "STUDENTS_IMPORTED", "Students", null, $"{plan.Count} student(s) imported", ClientInfo.From(ctx).Ip, tx, privileged: true, newValues: new { count = plan.Count });
        tx.Commit();
        return Results.Ok(new { applied = true, dryRun = false, valid = plan.Count, errors = 0, rows = created });
    }

    sealed record ImportRow(int Row, string? Email, string Status, IReadOnlyDictionary<string, string>? Errors);

    static async Task<string> NextStudentCodeAsync(IDbConnection c, IDbTransaction tx)
    {
        var max = await c.ExecuteScalarAsync<int?>("""
            SELECT MAX(TRY_CAST(SUBSTRING(EmployeeCode, 4, 20) AS INT)) FROM org.Employees WITH (UPDLOCK, HOLDLOCK) WHERE EmployeeCode LIKE 'ST-%'
            """, transaction: tx) ?? 0;
        return $"ST-{max + 1:D5}";
    }
}
