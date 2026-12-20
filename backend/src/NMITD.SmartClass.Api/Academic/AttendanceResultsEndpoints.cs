using System.Collections.Concurrent;
using System.Data;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using Dapper;
using NMITD.SmartClass.Api.Auth;
using NMITD.SmartClass.Api.Chat;
using NMITD.SmartClass.Api.Infrastructure;
using NMITD.SmartClass.Api.Security;

namespace NMITD.SmartClass.Api.Academic;

/// <summary>
/// Attendance (V039): the faculty member taking a lecture marks each student present / absent / late / excused, or opens a
/// check-in where students type the code shown in class (a new 6-character code every 30 seconds, derived from a server-side
/// secret, valid only for students of that class, only while the check-in is open). Percentages count PRESENT and LATE as
/// attended and leave EXCUSED out. Students below the threshold (acad.Settings ATTENDANCE_MIN_PERCENT, default 75 %) are
/// alerted at most once a week automatically, or on demand by the HOD.
/// Marks and results: assessments per class and subject, marks entry with validation, publishing (students then see them),
/// computed subject percentages, grades, backlogs and class rank, report cards and CSV / Excel export.
/// </summary>
public static class AttendanceResultsEndpoints
{
    public sealed record SheetEntry(int StudentId, string? Status);
    public sealed record SheetInput(string? Date, int? TimeSlotId, int? DivisionId, SheetEntry[]? Entries);
    public sealed record CheckinOpenInput(string? Date, int? TimeSlotId, int? DivisionId, int? Minutes);
    public sealed record CheckinInput(string? Code);
    public sealed record AlertInput(int? DivisionId);
    public sealed record AssessmentInput(int? DivisionId, int? SubjectId, int? TermId, string? Name, string? Kind, decimal? MaxMarks, string? Date);
    public sealed record MarkEntry(int StudentId, decimal? Marks, bool? Absent, string? Remark);
    public sealed record MarksInput(MarkEntry[]? Entries);

    const int EditDays = 7;
    const int CodeWindowSeconds = 30;
    const string CodeAlphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
    static readonly string[] Statuses = ["PRESENT", "ABSENT", "LATE", "EXCUSED"];
    static readonly string[] Kinds = ["UNIT_TEST", "ASSIGNMENT", "PRACTICAL", "INTERNAL", "MIDTERM", "SEMESTER", "OTHER"];
    // Wrong check-in codes per user: at most 10 in 10 minutes (stops guessing; the code changes every 30 s anyway).
    static readonly ConcurrentDictionary<long, (int Count, DateTime Since)> Failures = new();

    public static RouteGroupBuilder MapAttendanceResultsEndpoints(this RouteGroupBuilder api)
    {
        var g = api.MapGroup("/acad");

        // ---- Attendance ----------------------------------------------------------------------------------------------
        g.MapGet("/attendance/sheet", Sheet).RequireAnyPermission("attendance.mark", "attendance.view.all", "academic.manage");
        g.MapPut("/attendance/sheet", SaveSheet).RequireAnyPermission("attendance.mark", "academic.manage");
        g.MapPost("/attendance/checkin/open", OpenCheckin).RequireAnyPermission("attendance.mark", "academic.manage");
        g.MapPost("/attendance/checkin/close", async (CheckinOpenInput i, Db db, IClock clock, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var (lecture, error) = await TeacherLectureAsync(c, ctx, clock, i.Date, i.TimeSlotId, i.DivisionId);
            if (error is not null) return error;
            await c.ExecuteAsync("UPDATE acad.AttendanceCheckins SET ClosesUtc = SYSUTCDATETIME() WHERE LectureDate = @d AND TimeSlotId = @TimeSlotId AND DivisionId = @DivisionId AND ClosesUtc > SYSUTCDATETIME()",
                new { d = lecture!.Date, i.TimeSlotId, i.DivisionId });
            return Results.NoContent();
        }).RequireAnyPermission("attendance.mark", "academic.manage");
        g.MapGet("/attendance/checkin/code", async (string? date, int? timeSlotId, int? divisionId, Db db, IClock clock, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var (lecture, error) = await TeacherLectureAsync(c, ctx, clock, date, timeSlotId, divisionId);
            if (error is not null) return error;
            var s = await c.QuerySingleOrDefaultAsync<(byte[] Secret, DateTime ClosesUtc)>(
                "SELECT Secret, ClosesUtc FROM acad.AttendanceCheckins WHERE LectureDate = @d AND TimeSlotId = @timeSlotId AND DivisionId = @divisionId",
                new { d = lecture!.Date, timeSlotId, divisionId });
            if (s.Secret is null || s.ClosesUtc <= clock.UtcNow) return Results.Ok(new { open = false });
            var window = Window(clock.UtcNow);
            var checkedIn = await c.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM acad.AttendanceRecords WHERE LectureDate = @d AND TimeSlotId = @timeSlotId AND DivisionId = @divisionId AND Source = 'CHECKIN'",
                new { d = lecture.Date, timeSlotId, divisionId });
            return Results.Ok(new
            {
                open = true, code = Code(s.Secret, window), secondsLeft = CodeWindowSeconds - (int)(ToUnix(clock.UtcNow) % CodeWindowSeconds),
                closesUtc = DateTime.SpecifyKind(s.ClosesUtc, DateTimeKind.Utc), checkedIn,
            });
        }).RequireAnyPermission("attendance.mark", "academic.manage");
        g.MapPost("/attendance/checkin", CheckIn).RequireSession();
        g.MapGet("/attendance/summary", async (int? divisionId, string? from, string? to, Db db, IClock clock, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var me = await Acad.MeAsync(c, ctx);
            if (me is null) return Acad.NotLinked();
            if (divisionId is null) return Problems.Create(400, "VALIDATION", "Choose the class.");
            if (!await CanSeeClassAsync(c, ctx, me, divisionId.Value)) return Acad.Forbidden("You can see attendance only for classes you teach.");
            return Results.Ok(await SummaryAsync(c, clock, divisionId.Value, from, to));
        }).RequireAnyPermission("attendance.mark", "attendance.view.all", "academic.manage");
        g.MapGet("/attendance/defaulters", async (decimal? threshold, Db db, IClock clock, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var me = await Acad.MeAsync(c, ctx);
            if (me is null) return Acad.NotLinked();
            var all = ctx.User.Can("attendance.view.all") || ctx.User.Can("academic.manage");
            var thr = threshold ?? await Acad.SettingAsync(c, "ATTENDANCE_MIN_PERCENT", 75);
            var (from, to) = await TermRangeAsync(c, clock, null, null);
            var rows = await c.QueryAsync<(int StudentId, string RollNo, string Name, int DivisionId, string Division, int Attended, int Total)>($"""
                SELECT s.StudentId, s.RollNo, e.DisplayName AS Name, d.DivisionId, {Acad.DivisionLabelSql} AS Division,
                       SUM(CASE WHEN a.Status IN ('PRESENT', 'LATE') THEN 1 ELSE 0 END) AS Attended, SUM(CASE WHEN a.Status <> 'EXCUSED' THEN 1 ELSE 0 END) AS Total
                FROM acad.AttendanceRecords a JOIN acad.Students s ON s.StudentId = a.StudentId AND s.IsActive = 1
                JOIN org.Employees e ON e.EmployeeId = s.EmployeeId JOIN acad.Divisions d ON d.DivisionId = s.DivisionId JOIN acad.Courses co ON co.CourseId = d.CourseId
                WHERE a.LectureDate BETWEEN @from AND @to
                  AND (@all = 1 OR EXISTS (SELECT 1 FROM acad.SubjectAssignments x JOIN acad.Terms t ON t.TermId = x.TermId AND t.IsCurrent = 1 WHERE x.EmployeeId = @emp AND x.DivisionId = s.DivisionId))
                GROUP BY s.StudentId, s.RollNo, e.DisplayName, d.DivisionId, co.Code, d.YearOfStudy, d.Code
                """, new { from, to, all, emp = me.EmployeeId });
            var list = rows.Where(r => r.Total > 0).Select(r => new { r.StudentId, rollNo = r.RollNo, name = r.Name, divisionId = r.DivisionId, division = r.Division, attended = r.Attended, total = r.Total, percent = Pct(r.Attended, r.Total) })
                .Where(r => r.percent < thr).OrderBy(r => r.percent).ToList();
            return Results.Ok(new { threshold = thr, from = from.ToString("yyyy-MM-dd"), to = to.ToString("yyyy-MM-dd"), students = list });
        }).RequireAnyPermission("attendance.mark", "attendance.view.all", "academic.manage");
        g.MapPost("/attendance/alerts", async (AlertInput i, Db db, ChatPush push, IClock clock, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var me = await Acad.MeAsync(c, ctx);
            if (me is null) return Acad.NotLinked();
            if (i.DivisionId is null) return Problems.Create(400, "VALIDATION", "Choose the class.");
            if (!await CanSeeClassAsync(c, ctx, me, i.DivisionId.Value)) return Acad.Forbidden("You can alert only classes you teach.");
            var sum = await SummaryAsync(c, clock, i.DivisionId.Value, null, null);
            var low = sum.Students.Where(s => s.Total > 0 && s.Percent < sum.Threshold).ToList();
            var sent = 0;
            foreach (var s in low)
                sent += await Acad.NotifyAsync(c, push, clock, await UserOfStudentAsync(c, s.StudentId), "ATTENDANCE", $"Your attendance is {s.Percent}% (minimum {sum.Threshold}%)",
                    "Attend your lectures regularly. Speak to your class teacher if you have a valid reason.", "/academic/attendance");
            await Audit.WriteAsync(c, "USER", me.UserId, "ATTENDANCE_ALERTS_SENT", "Division", i.DivisionId.ToString(), $"Low-attendance alerts sent to {sent} student(s)", ClientInfo.From(ctx).Ip);
            return Results.Ok(new { sent });
        }).RequireAnyPermission("attendance.mark", "attendance.view.all", "academic.manage");
        g.MapGet("/attendance/export", async (int? divisionId, string? from, string? to, string? format, Db db, IClock clock, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var me = await Acad.MeAsync(c, ctx);
            if (me is null) return Acad.NotLinked();
            if (divisionId is null) return Problems.Create(400, "VALIDATION", "Choose the class.");
            if (!await CanSeeClassAsync(c, ctx, me, divisionId.Value)) return Acad.Forbidden("You can export only classes you teach.");
            var s = await SummaryAsync(c, clock, divisionId.Value, from, to);
            var header = new[] { "Roll no", "Name" }.Concat(s.Subjects.Select(x => $"{x.Code} %")).Concat(["Attended", "Total", "Overall %", "Below minimum"]).ToArray();
            var rows = s.Students.Select(st => new object?[] { st.RollNo, st.Name }
                .Concat(s.Subjects.Select(x => st.BySubject.TryGetValue(x.SubjectId, out var v) && v.Total > 0 ? (object?)v.Percent : null))
                .Concat([st.Attended, st.Total, st.Total > 0 ? st.Percent : null, st.Total > 0 && st.Percent < s.Threshold ? "YES" : ""]).ToArray()).ToList();
            await Audit.WriteAsync(c, "USER", me.UserId, "ATTENDANCE_EXPORTED", "Division", divisionId.ToString(), $"Attendance exported ({format ?? "csv"})", ClientInfo.From(ctx).Ip);
            return Export($"attendance-{s.Division}-{s.From}-{s.To}", format, [("Attendance", header, rows)]);
        }).RequireAnyPermission("attendance.mark", "attendance.view.all", "academic.manage");
        g.MapGet("/my/attendance", async (Db db, IClock clock, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var me = await Acad.MeAsync(c, ctx);
            if (me is null) return Acad.NotLinked();
            if (await Acad.StudentOfAsync(c, me.EmployeeId) is not { } st) return Results.Ok(new { student = false });
            var sum = await SummaryAsync(c, clock, st.DivisionId, null, null, st.StudentId);
            var mine = sum.Students.FirstOrDefault();
            var recent = await c.QueryAsync("""
                SELECT TOP (30) CONVERT(char(10), a.LectureDate, 23) AS date, ts.Label AS slot, sb.Code AS subjectCode, sb.Name AS subjectName, a.Status AS status, a.Source AS source
                FROM acad.AttendanceRecords a JOIN acad.TimeSlots ts ON ts.TimeSlotId = a.TimeSlotId JOIN acad.Subjects sb ON sb.SubjectId = a.SubjectId
                WHERE a.StudentId = @sid ORDER BY a.LectureDate DESC, ts.SortOrder DESC
                """, new { sid = st.StudentId });
            var open = await c.QueryAsync("""
                SELECT sb.Code AS subjectCode, sb.Name AS subjectName, ts.Label AS slot, k.ClosesUtc AS closesUtc,
                       CAST(CASE WHEN a.AttendanceId IS NULL THEN 0 ELSE 1 END AS BIT) AS done
                FROM acad.AttendanceCheckins k JOIN acad.Subjects sb ON sb.SubjectId = k.SubjectId JOIN acad.TimeSlots ts ON ts.TimeSlotId = k.TimeSlotId
                LEFT JOIN acad.AttendanceRecords a ON a.LectureDate = k.LectureDate AND a.TimeSlotId = k.TimeSlotId AND a.StudentId = @sid
                WHERE k.DivisionId = @div AND k.ClosesUtc > SYSUTCDATETIME()
                """, new { sid = st.StudentId, div = st.DivisionId });
            return Results.Ok(new
            {
                student = true, threshold = sum.Threshold, from = sum.From, to = sum.To, subjects = sum.Subjects,
                overall = mine is null ? null : new { mine.Attended, mine.Total, mine.Percent },
                bySubject = mine?.BySubject.Select(kv => new { subjectId = kv.Key, kv.Value.Attended, kv.Value.Total, kv.Value.Percent }),
                recent, openCheckins = open,
            });
        }).RequireSession();

        // ---- Assessments and marks -----------------------------------------------------------------------------------
        g.MapGet("/my/teaching", async (Db db, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var me = await Acad.MeAsync(c, ctx);
            if (me is null) return Acad.NotLinked();
            var all = ctx.User.Can("academic.manage");
            return Results.Ok(await c.QueryAsync($"""
                SELECT a.DivisionId AS divisionId, {Acad.DivisionLabelSql} AS division, a.SubjectId AS subjectId, sb.Code AS subjectCode, sb.Name AS subjectName,
                       e.DisplayName AS facultyName, CAST(CASE WHEN a.EmployeeId = @emp THEN 1 ELSE 0 END AS BIT) AS mine
                FROM acad.SubjectAssignments a JOIN acad.Terms t ON t.TermId = a.TermId AND t.IsCurrent = 1 JOIN acad.Subjects sb ON sb.SubjectId = a.SubjectId
                JOIN acad.Divisions d ON d.DivisionId = a.DivisionId JOIN acad.Courses co ON co.CourseId = d.CourseId JOIN org.Employees e ON e.EmployeeId = a.EmployeeId
                WHERE @all = 1 OR a.EmployeeId = @emp
                ORDER BY co.Code, d.YearOfStudy, d.Code, sb.Code
                """, new { emp = me.EmployeeId, all }));
        }).RequireAnyPermission("marks.enter", "attendance.mark", "results.view.all", "academic.manage");
        g.MapGet("/assessments", async (int? divisionId, int? subjectId, int? termId, Db db, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var me = await Acad.MeAsync(c, ctx);
            if (me is null) return Acad.NotLinked();
            var all = ctx.User.Can("results.view.all") || ctx.User.Can("academic.manage");
            return Results.Ok(await c.QueryAsync($"""
                SELECT a.PublicId AS id, a.DivisionId AS divisionId, {Acad.DivisionLabelSql} AS division, a.SubjectId AS subjectId, sb.Code AS subjectCode, sb.Name AS subjectName,
                       a.TermId AS termId, a.Name AS name, a.Kind AS kind, a.MaxMarks AS maxMarks, CONVERT(char(10), a.AssessmentDate, 23) AS date, a.Status AS status,
                       a.PublishedUtc AS publishedUtc,
                       (SELECT COUNT(*) FROM acad.Marks m WHERE m.AssessmentId = a.AssessmentId) AS entered,
                       (SELECT COUNT(*) FROM acad.Students s WHERE s.DivisionId = a.DivisionId AND s.IsActive = 1) AS students,
                       (SELECT AVG(CASE WHEN m.IsAbsent = 1 THEN NULL ELSE m.Marks END) FROM acad.Marks m WHERE m.AssessmentId = a.AssessmentId) AS average
                FROM acad.Assessments a JOIN acad.Subjects sb ON sb.SubjectId = a.SubjectId
                JOIN acad.Divisions d ON d.DivisionId = a.DivisionId JOIN acad.Courses co ON co.CourseId = d.CourseId
                WHERE (@divisionId IS NULL OR a.DivisionId = @divisionId) AND (@subjectId IS NULL OR a.SubjectId = @subjectId) AND (@termId IS NULL OR a.TermId = @termId)
                  AND (@all = 1 OR EXISTS (SELECT 1 FROM acad.SubjectAssignments x WHERE x.EmployeeId = @emp AND x.DivisionId = a.DivisionId AND x.SubjectId = a.SubjectId AND x.TermId = a.TermId))
                ORDER BY a.AssessmentDate DESC, a.AssessmentId DESC
                """, new { divisionId, subjectId, termId, all, emp = me.EmployeeId }));
        }).RequireAnyPermission("marks.enter", "results.view.all", "academic.manage");
        g.MapPost("/assessments", (AssessmentInput i, Db db, HttpContext ctx) => SaveAssessment(null, i, db, ctx)).RequireAnyPermission("marks.enter", "academic.manage");
        g.MapPut("/assessments/{id:guid}", (Guid id, AssessmentInput i, Db db, HttpContext ctx) => SaveAssessment(id, i, db, ctx)).RequireAnyPermission("marks.enter", "academic.manage");
        g.MapDelete("/assessments/{id:guid}", async (Guid id, Db db, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var (a, error) = await OwnAssessmentAsync(c, ctx, id);
            if (error is not null) return error;
            if (a!.Status == "PUBLISHED") return Db_.Conflict("A published assessment cannot be deleted.");
            await c.ExecuteAsync("DELETE FROM acad.Assessments WHERE AssessmentId = @AssessmentId", new { a.AssessmentId });
            await Audit.WriteAsync(c, "USER", ctx.User.UserId(), "ASSESSMENT_DELETED", "Assessment", id.ToString(), $"Assessment deleted: {a.Name}", ClientInfo.From(ctx).Ip);
            return Results.NoContent();
        }).RequireAnyPermission("marks.enter", "academic.manage");
        g.MapGet("/assessments/{id:guid}/marks", async (Guid id, Db db, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var (a, error) = await OwnAssessmentAsync(c, ctx, id, viewOnly: true);
            if (error is not null) return error;
            var students = await c.QueryAsync("""
                SELECT s.StudentId AS studentId, s.RollNo AS rollNo, e.DisplayName AS name, m.Marks AS marks, ISNULL(m.IsAbsent, 0) AS absent, m.Remark AS remark
                FROM acad.Students s JOIN org.Employees e ON e.EmployeeId = s.EmployeeId
                LEFT JOIN acad.Marks m ON m.AssessmentId = @AssessmentId AND m.StudentId = s.StudentId
                WHERE s.DivisionId = @DivisionId AND (s.IsActive = 1 OR m.StudentId IS NOT NULL) ORDER BY s.RollNo
                """, new { a!.AssessmentId, a.DivisionId });
            return Results.Ok(new { id, a.Name, a.Status, a.MaxMarks, canEdit = !a.ViewOnly, students });
        }).RequireAnyPermission("marks.enter", "results.view.all", "academic.manage");
        g.MapPut("/assessments/{id:guid}/marks", SaveMarks).RequireAnyPermission("marks.enter", "academic.manage");
        g.MapPost("/assessments/{id:guid}/publish", async (Guid id, Db db, ChatPush push, IClock clock, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var (a, error) = await OwnAssessmentAsync(c, ctx, id);
            if (error is not null) return error;
            if (a!.Status == "PUBLISHED") return Db_.Conflict("Already published.");
            var missing = await c.ExecuteScalarAsync<int>("""
                SELECT COUNT(*) FROM acad.Students s WHERE s.DivisionId = @DivisionId AND s.IsActive = 1
                  AND NOT EXISTS (SELECT 1 FROM acad.Marks m WHERE m.AssessmentId = @AssessmentId AND m.StudentId = s.StudentId)
                """, new { a.DivisionId, a.AssessmentId });
            if (missing > 0) return Db_.Conflict($"Marks are missing for {missing} student(s). Enter marks or mark them absent before publishing.");
            await c.ExecuteAsync("UPDATE acad.Assessments SET Status = 'PUBLISHED', PublishedUtc = SYSUTCDATETIME() WHERE AssessmentId = @AssessmentId", new { a.AssessmentId });
            await Audit.WriteAsync(c, "USER", ctx.User.UserId(), "ASSESSMENT_PUBLISHED", "Assessment", id.ToString(), $"Marks published: {a.SubjectCode} {a.Name}", ClientInfo.From(ctx).Ip);
            await Acad.NotifyAsync(c, push, clock, await Acad.StudentUserIdsAsync(c, a.DivisionId), "RESULT", $"Marks published: {a.SubjectCode} {a.Name}", null, "/academic/results");
            return Results.NoContent();
        }).RequireAnyPermission("marks.enter", "academic.manage");

        // ---- Results ---------------------------------------------------------------------------------------------------
        g.MapGet("/results", async (int? divisionId, int? termId, bool? includeDraft, Db db, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var me = await Acad.MeAsync(c, ctx);
            if (me is null) return Acad.NotLinked();
            if (divisionId is null) return Problems.Create(400, "VALIDATION", "Choose the class.");
            var all = ctx.User.Can("results.view.all") || ctx.User.Can("academic.manage");
            if (!all && !await Acad.TeachesAsync(c, me.EmployeeId, divisionId.Value)) return Acad.Forbidden("You can see results only for classes you teach.");
            var term = termId ?? await CurrentTermAsync(c);
            if (term is null) return Problems.Create(400, "VALIDATION", "No current term.");
            return Results.Ok(await ResultsAsync(c, divisionId.Value, term.Value, !(includeDraft ?? false), null));
        }).RequireAnyPermission("marks.enter", "results.view.all", "academic.manage");
        g.MapGet("/results/export", async (int? divisionId, int? termId, string? format, Db db, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var me = await Acad.MeAsync(c, ctx);
            if (me is null) return Acad.NotLinked();
            if (divisionId is null) return Problems.Create(400, "VALIDATION", "Choose the class.");
            var all = ctx.User.Can("results.view.all") || ctx.User.Can("academic.manage");
            if (!all && !await Acad.TeachesAsync(c, me.EmployeeId, divisionId.Value)) return Acad.Forbidden("You can export only classes you teach.");
            var term = termId ?? await CurrentTermAsync(c);
            if (term is null) return Problems.Create(400, "VALIDATION", "No current term.");
            var r = await ResultsAsync(c, divisionId.Value, term.Value, true, null);
            var header = new[] { "Rank", "Roll no", "Name" }.Concat(r.Subjects.SelectMany(s => new[] { $"{s.Code} marks", $"{s.Code} grade" })).Concat(["Overall %", "Grade", "Backlogs"]).ToArray();
            var rows = r.Students.Select(st => new object?[] { st.Rank, st.RollNo, st.Name }
                .Concat(r.Subjects.SelectMany(s => st.Subjects.TryGetValue(s.SubjectId, out var v) ? new object?[] { $"{v.Obtained}/{v.Max}", v.Grade } : [null, null]))
                .Concat([st.Percent, st.Grade, st.Backlogs]).ToArray()).ToList();
            await Audit.WriteAsync(c, "USER", me.UserId, "RESULTS_EXPORTED", "Division", divisionId.ToString(), $"Results exported ({format ?? "csv"})", ClientInfo.From(ctx).Ip);
            return Export($"results-{r.Division}", format, [("Results", header, rows)]);
        }).RequireAnyPermission("marks.enter", "results.view.all", "academic.manage");
        g.MapGet("/my/results", async (int? termId, Db db, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var me = await Acad.MeAsync(c, ctx);
            if (me is null) return Acad.NotLinked();
            if (await Acad.StudentOfAsync(c, me.EmployeeId) is not { } st) return Results.Ok(new { student = false });
            var term = termId ?? await CurrentTermAsync(c);
            if (term is null) return Results.Ok(new { student = true, result = (object?)null });
            var r = await ResultsAsync(c, st.DivisionId, term.Value, true, st.StudentId);
            var assessments = await c.QueryAsync("""
                SELECT a.SubjectId AS subjectId, a.Name AS name, a.Kind AS kind, a.MaxMarks AS maxMarks, CONVERT(char(10), a.AssessmentDate, 23) AS date,
                       m.Marks AS marks, ISNULL(m.IsAbsent, 0) AS absent, m.Remark AS remark
                FROM acad.Assessments a LEFT JOIN acad.Marks m ON m.AssessmentId = a.AssessmentId AND m.StudentId = @sid
                WHERE a.DivisionId = @div AND a.TermId = @term AND a.Status = 'PUBLISHED' ORDER BY a.SubjectId, a.AssessmentDate, a.AssessmentId
                """, new { sid = st.StudentId, div = st.DivisionId, term });
            var termName = await c.QuerySingleOrDefaultAsync<string>("SELECT CONCAT(y.Name, N' — ', t.Name) FROM acad.Terms t JOIN acad.AcademicYears y ON y.AcademicYearId = t.AcademicYearId WHERE t.TermId = @term", new { term });
            var info = await c.QuerySingleAsync($"""
                SELECT e.DisplayName AS name, s.RollNo AS rollNo, {Acad.DivisionLabelSql} AS division, co.Name AS course
                FROM acad.Students s JOIN org.Employees e ON e.EmployeeId = s.EmployeeId JOIN acad.Divisions d ON d.DivisionId = s.DivisionId JOIN acad.Courses co ON co.CourseId = d.CourseId
                WHERE s.StudentId = @sid
                """, new { sid = st.StudentId });
            return Results.Ok(new { student = true, term = termName, info, result = r, assessments, classSize = r.ClassSize });
        }).RequireSession();

        return g;
    }

    // ---- Attendance helpers --------------------------------------------------------------------------------------------
    sealed record LectureRef(DateTime Date, int TimeSlotId, int DivisionId, int SubjectId, string SubjectCode, string SlotLabel, string StartTime, long TeacherEmployeeId,
        bool IsSubstitution, int? RoomId, string? LogStatus, string Division);

    static async Task<LectureRef?> LectureAsync(IDbConnection c, DateTime d, int timeSlotId, int divisionId)
    {
        var l = (await TimetableEndpoints.LecturesOnAsync(c, d, null, divisionId)).FirstOrDefault(x => (int)x.timeSlotId == timeSlotId);
        if (l is null) return null;
        var teacher = await c.QuerySingleAsync<long>("SELECT EmployeeId FROM org.Employees WHERE PublicId = @id", new { id = (Guid)l.employeeId });
        return new LectureRef(d, timeSlotId, divisionId, (int)l.subjectId, (string)l.subjectCode, (string)l.slotLabel, (string)l.startTime, teacher, (bool)l.isSubstitution,
            (int?)l.roomId, (string?)l.logStatus, (string)l.division);
    }

    /// <summary>The lecture, if the caller is the faculty member taking it (or an academic manager) and it may be marked now.</summary>
    static async Task<(LectureRef? Lecture, IResult? Error)> TeacherLectureAsync(IDbConnection c, HttpContext ctx, IClock clock, string? date, int? timeSlotId, int? divisionId)
    {
        var d = Acad.ParseDate(date);
        if (d is null || timeSlotId is null || divisionId is null) return (null, Problems.Create(400, "VALIDATION", "Choose the lecture."));
        var me = await Acad.MeAsync(c, ctx);
        if (me is null) return (null, Acad.NotLinked());
        var manage = ctx.User.Can("academic.manage");
        var today = Acad.TodayLocal(clock);
        if (d > today) return (null, Problems.Create(400, "VALIDATION", "Attendance cannot be taken for a future lecture."));
        if (d < today.AddDays(-EditDays) && !manage) return (null, Db_.Conflict($"Attendance can be taken or changed for {EditDays} days. Ask the College Admin."));
        var l = await LectureAsync(c, d.Value, timeSlotId.Value, divisionId.Value);
        if (l is null) return (null, Db_.NotFound("Lecture of this class at that period on that date"));
        if (l.TeacherEmployeeId != me.EmployeeId && !manage) return (null, Acad.Forbidden("Only the faculty member taking the lecture can take attendance."));
        if (l.LogStatus is "CANCELLED" or "RESCHEDULED") return (null, Db_.Conflict($"This lecture was marked {l.LogStatus.ToLowerInvariant()}."));
        return (l, null);
    }

    static async Task<IResult> Sheet(string? date, int? timeSlotId, int? divisionId, Db db, IClock clock, HttpContext ctx)
    {
        var d = Acad.ParseDate(date);
        if (d is null || timeSlotId is null || divisionId is null) return Problems.Create(400, "VALIDATION", "Choose the lecture.");
        using var c = await db.OpenAsync();
        var me = await Acad.MeAsync(c, ctx);
        if (me is null) return Acad.NotLinked();
        var l = await LectureAsync(c, d.Value, timeSlotId.Value, divisionId.Value);
        if (l is null) return Db_.NotFound("Lecture of this class at that period on that date");
        var manage = ctx.User.Can("academic.manage");
        var isTeacher = l.TeacherEmployeeId == me.EmployeeId;
        if (!isTeacher && !manage && !ctx.User.Can("attendance.view.all")) return Acad.Forbidden("Only the faculty member taking the lecture can see this sheet.");
        var today = Acad.TodayLocal(clock);
        var problem = d > today ? "Attendance cannot be taken for a future lecture."
            : d < today.AddDays(-EditDays) && !manage ? $"Attendance can be changed only for {EditDays} days."
            : l.LogStatus is "CANCELLED" or "RESCHEDULED" ? $"This lecture was marked {l.LogStatus.ToLowerInvariant()}." : null;
        var students = await c.QueryAsync("""
            SELECT s.StudentId AS studentId, s.RollNo AS rollNo, e.DisplayName AS name, a.Status AS status, a.Source AS source
            FROM acad.Students s JOIN org.Employees e ON e.EmployeeId = s.EmployeeId
            LEFT JOIN acad.AttendanceRecords a ON a.StudentId = s.StudentId AND a.LectureDate = @d AND a.TimeSlotId = @timeSlotId
            WHERE s.DivisionId = @divisionId AND s.IsActive = 1 ORDER BY s.RollNo
            """, new { d, timeSlotId, divisionId });
        var closes = await c.QuerySingleOrDefaultAsync<DateTime?>(
            "SELECT ClosesUtc FROM acad.AttendanceCheckins WHERE LectureDate = @d AND TimeSlotId = @timeSlotId AND DivisionId = @divisionId AND ClosesUtc > SYSUTCDATETIME()", new { d, timeSlotId, divisionId });
        return Results.Ok(new
        {
            date = l.Date.ToString("yyyy-MM-dd"), l.TimeSlotId, l.DivisionId, division = l.Division, l.SubjectId, subjectCode = l.SubjectCode, slot = l.SlotLabel, startTime = l.StartTime,
            isSubstitution = l.IsSubstitution, canEdit = (isTeacher || manage) && problem is null && ctx.User.Can("attendance.mark") || manage && problem is null,
            problem, students, checkinOpenUntil = closes is null ? (DateTime?)null : DateTime.SpecifyKind(closes.Value, DateTimeKind.Utc),
        });
    }

    static async Task<IResult> SaveSheet(SheetInput i, Db db, ChatPush push, IClock clock, HttpContext ctx)
    {
        if (i.Entries is null || i.Entries.Length == 0) return Problems.Create(400, "VALIDATION", "Mark at least one student.");
        if (i.Entries.Any(e => !Statuses.Contains((e.Status ?? "").ToUpperInvariant()))) return Problems.Create(400, "VALIDATION", "Status must be present, absent, late or excused.");
        using var c = await db.OpenAsync();
        var (l, error) = await TeacherLectureAsync(c, ctx, clock, i.Date, i.TimeSlotId, i.DivisionId);
        if (error is not null) return error;
        var me = (await Acad.MeAsync(c, ctx))!;
        var roster = (await c.QueryAsync<int>("SELECT StudentId FROM acad.Students WHERE DivisionId = @DivisionId AND IsActive = 1", new { l!.DivisionId })).ToHashSet();
        if (i.Entries.Any(e => !roster.Contains(e.StudentId))) return Problems.Create(400, "VALIDATION", "A student is not in this class.");
        using (var tx = c.BeginTransaction())
        {
            foreach (var e in i.Entries.DistinctBy(e => e.StudentId))
                await c.ExecuteAsync("""
                    MERGE acad.AttendanceRecords WITH (HOLDLOCK) AS t
                    USING (SELECT @Date AS LectureDate, @TimeSlotId AS TimeSlotId, @StudentId AS StudentId) AS s
                    ON t.LectureDate = s.LectureDate AND t.TimeSlotId = s.TimeSlotId AND t.StudentId = s.StudentId
                    WHEN MATCHED AND t.Status <> @status THEN UPDATE SET Status = @status, Source = 'FACULTY', MarkedByUserId = @user, MarkedUtc = SYSUTCDATETIME()
                    WHEN NOT MATCHED THEN INSERT (LectureDate, TimeSlotId, DivisionId, SubjectId, StudentId, Status, Source, MarkedByUserId)
                         VALUES (@Date, @TimeSlotId, @DivisionId, @SubjectId, @StudentId, @status, 'FACULTY', @user);
                    """, new { l.Date, l.TimeSlotId, l.DivisionId, l.SubjectId, e.StudentId, status = e.Status!.ToUpperInvariant(), user = me.UserId }, tx);
            // Taking attendance means the lecture took place: log it as completed unless it is already logged.
            await c.ExecuteAsync("""
                IF NOT EXISTS (SELECT 1 FROM acad.LectureLog WITH (UPDLOCK, HOLDLOCK) WHERE LectureDate = @Date AND TimeSlotId = @TimeSlotId AND DivisionId = @DivisionId)
                    INSERT acad.LectureLog (LectureDate, TimeSlotId, DivisionId, SubjectId, EmployeeId, RoomId, Source, Status, Remarks, MarkedByEmployeeId)
                    VALUES (@Date, @TimeSlotId, @DivisionId, @SubjectId, @TeacherEmployeeId, @RoomId, @source, 'COMPLETED', N'Attendance taken', @me)
                """, new { l.Date, l.TimeSlotId, l.DivisionId, l.SubjectId, l.TeacherEmployeeId, l.RoomId, source = l.IsSubstitution ? "SUBSTITUTE" : "TIMETABLE", me = me.EmployeeId }, tx);
            await Audit.WriteAsync(c, "USER", me.UserId, "ATTENDANCE_MARKED", "Attendance", $"{l.Date:yyyy-MM-dd}/{l.TimeSlotId}/{l.DivisionId}",
                $"Attendance for {l.SubjectCode} {l.Division}: {i.Entries.Count(e => e.Status!.ToUpperInvariant() is "PRESENT" or "LATE")}/{i.Entries.Length} present", ClientInfo.From(ctx).Ip, tx);
            tx.Commit();
        }
        var alerted = await AutoAlertAsync(c, push, clock, l.DivisionId, i.Entries.Where(e => e.Status!.ToUpperInvariant() == "ABSENT").Select(e => e.StudentId).ToList());
        return Results.Ok(new { saved = i.Entries.Length, alerted });
    }

    /// <summary>Students who were just marked absent and are now below the minimum get an alert, at most once every 7 days, after 4+ lectures.</summary>
    static async Task<int> AutoAlertAsync(IDbConnection c, ChatPush push, IClock clock, int divisionId, List<int> studentIds)
    {
        if (studentIds.Count == 0) return 0;
        var sum = await SummaryAsync(c, clock, divisionId, null, null);
        var sent = 0;
        foreach (var s in sum.Students.Where(s => studentIds.Contains(s.StudentId) && s.Total >= 4 && s.Percent < sum.Threshold))
        {
            var users = await UserOfStudentAsync(c, s.StudentId);
            if (users.Count == 0) continue;
            var recent = await c.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM mtg.MeetingNotifications WHERE RecipientUserId = @u AND [Type] = 'ATTENDANCE' AND CreatedUtc > DATEADD(DAY, -7, SYSUTCDATETIME())",
                new { u = users[0] });
            if (recent > 0) continue;
            sent += await Acad.NotifyAsync(c, push, clock, users, "ATTENDANCE", $"Your attendance is {s.Percent}% (minimum {sum.Threshold}%)",
                "Attend your lectures regularly. Speak to your class teacher if you have a valid reason.", "/academic/attendance");
        }
        return sent;
    }

    static async Task<List<long>> UserOfStudentAsync(IDbConnection c, int studentId) =>
        (await c.QueryAsync<long>("SELECT u.UserId FROM acad.Students s JOIN auth.Users u ON u.EmployeeId = s.EmployeeId AND u.IsActive = 1 WHERE s.StudentId = @studentId", new { studentId })).ToList();

    static async Task<IResult> OpenCheckin(CheckinOpenInput i, Db db, IClock clock, HttpContext ctx)
    {
        using var c = await db.OpenAsync();
        var (l, error) = await TeacherLectureAsync(c, ctx, clock, i.Date, i.TimeSlotId, i.DivisionId);
        if (error is not null) return error;
        if (l!.Date != Acad.TodayLocal(clock)) return Problems.Create(400, "VALIDATION", "Check-in can be opened only for today's lectures.");
        var minutes = Math.Clamp(i.Minutes ?? 10, 1, 60);
        var me = (await Acad.MeAsync(c, ctx))!;
        var secret = RandomNumberGenerator.GetBytes(32);
        var closes = clock.UtcNow.AddMinutes(minutes);
        await c.ExecuteAsync("""
            MERGE acad.AttendanceCheckins WITH (HOLDLOCK) AS t
            USING (SELECT @Date AS LectureDate, @TimeSlotId AS TimeSlotId, @DivisionId AS DivisionId) AS s
            ON t.LectureDate = s.LectureDate AND t.TimeSlotId = s.TimeSlotId AND t.DivisionId = s.DivisionId
            WHEN MATCHED THEN UPDATE SET Secret = @secret, OpenedUtc = SYSUTCDATETIME(), ClosesUtc = @closes, OpenedByEmployeeId = @me
            WHEN NOT MATCHED THEN INSERT (LectureDate, TimeSlotId, DivisionId, SubjectId, OpenedByEmployeeId, Secret, ClosesUtc)
                 VALUES (@Date, @TimeSlotId, @DivisionId, @SubjectId, @me, @secret, @closes);
            """, new { l.Date, l.TimeSlotId, l.DivisionId, l.SubjectId, secret, closes, me = me.EmployeeId });
        await Audit.WriteAsync(c, "USER", me.UserId, "ATTENDANCE_CHECKIN_OPENED", "Attendance", $"{l.Date:yyyy-MM-dd}/{l.TimeSlotId}/{l.DivisionId}", $"Check-in opened for {minutes} min", ClientInfo.From(ctx).Ip);
        return Results.Ok(new { closesUtc = closes });
    }

    static async Task<IResult> CheckIn(CheckinInput i, Db db, IClock clock, HttpContext ctx)
    {
        var code = new string((i.Code ?? "").ToUpperInvariant().Where(char.IsLetterOrDigit).ToArray());
        if (code.Length != 6) return Problems.Create(400, "VALIDATION", "Enter the 6-character code shown in class.");
        var user = ctx.User.UserId();
        var now = clock.UtcNow;
        if (Failures.TryGetValue(user, out var f) && f.Count >= 10 && now - f.Since < TimeSpan.FromMinutes(10))
            return Problems.Create(429, "TOO_MANY_ATTEMPTS", "Too many wrong codes. Wait a few minutes or ask your teacher to mark you.");
        using var c = await db.OpenAsync();
        var me = await Acad.MeAsync(c, ctx);
        if (me is null) return Acad.NotLinked();
        if (await Acad.StudentOfAsync(c, me.EmployeeId) is not { } st) return Acad.Forbidden("Only students check in to lectures.");
        var sessions = await c.QueryAsync<(DateTime LectureDate, int TimeSlotId, int SubjectId, byte[] Secret, TimeSpan StartTime, string SubjectCode)>("""
            SELECT k.LectureDate, k.TimeSlotId, k.SubjectId, k.Secret, ts.StartTime, sb.Code AS SubjectCode
            FROM acad.AttendanceCheckins k JOIN acad.TimeSlots ts ON ts.TimeSlotId = k.TimeSlotId JOIN acad.Subjects sb ON sb.SubjectId = k.SubjectId
            WHERE k.DivisionId = @div AND k.ClosesUtc > SYSUTCDATETIME()
            """, new { div = st.DivisionId });
        var window = Window(now);
        foreach (var s in sessions)
        {
            if (!CryptographicOperations.FixedTimeEquals(Encoding.ASCII.GetBytes(Code(s.Secret, window)), Encoding.ASCII.GetBytes(code))
                && !CryptographicOperations.FixedTimeEquals(Encoding.ASCII.GetBytes(Code(s.Secret, window - 1)), Encoding.ASCII.GetBytes(code))) continue;
            Failures.TryRemove(user, out _);
            var lateAfter = (int)await Acad.SettingAsync(c, "CHECKIN_LATE_MINUTES", 15);
            var status = Acad.NowLocal(clock) > s.LectureDate + s.StartTime + TimeSpan.FromMinutes(lateAfter) ? "LATE" : "PRESENT";
            var inserted = await c.ExecuteAsync("""
                IF NOT EXISTS (SELECT 1 FROM acad.AttendanceRecords WITH (UPDLOCK, HOLDLOCK) WHERE LectureDate = @LectureDate AND TimeSlotId = @TimeSlotId AND StudentId = @sid)
                    INSERT acad.AttendanceRecords (LectureDate, TimeSlotId, DivisionId, SubjectId, StudentId, Status, Source, MarkedByUserId)
                    VALUES (@LectureDate, @TimeSlotId, @div, @SubjectId, @sid, @status, 'CHECKIN', @user)
                """, new { s.LectureDate, s.TimeSlotId, div = st.DivisionId, s.SubjectId, sid = st.StudentId, status, user });
            return Results.Ok(new { subject = s.SubjectCode, status = inserted > 0 ? status : "ALREADY_MARKED" });
        }
        Failures.AddOrUpdate(user, _ => (1, now), (_, old) => now - old.Since > TimeSpan.FromMinutes(10) ? (1, now) : (old.Count + 1, old.Since));
        return Problems.Create(400, "WRONG_CODE", sessions.Any() ? "That code is not right or has expired. Type the code shown now." : "No check-in is open for your class right now.");
    }

    static long ToUnix(DateTime utc) => (long)(DateTime.SpecifyKind(utc, DateTimeKind.Utc) - DateTime.UnixEpoch).TotalSeconds;
    static long Window(DateTime utc) => ToUnix(utc) / CodeWindowSeconds;

    static string Code(byte[] secret, long window)
    {
        var mac = HMACSHA256.HashData(secret, BitConverter.GetBytes(window));
        var sb = new StringBuilder(6);
        for (var k = 0; k < 6; k++) sb.Append(CodeAlphabet[mac[k] % CodeAlphabet.Length]);
        return sb.ToString();
    }

    static decimal Pct(int part, int total) => total == 0 ? 0 : Math.Round(100m * part / total, 1);

    static async Task<bool> CanSeeClassAsync(IDbConnection c, HttpContext ctx, AcadMe me, int divisionId) =>
        ctx.User.Can("attendance.view.all") || ctx.User.Can("academic.manage") || await Acad.TeachesAsync(c, me.EmployeeId, divisionId);

    static async Task<int?> CurrentTermAsync(IDbConnection c) => await c.QuerySingleOrDefaultAsync<int?>("SELECT TOP (1) TermId FROM acad.Terms WHERE IsCurrent = 1 ORDER BY StartDate DESC");

    /// <summary>The range to report: the given dates, else the current term from its start to today.</summary>
    static async Task<(DateTime From, DateTime To)> TermRangeAsync(IDbConnection c, IClock clock, string? from, string? to)
    {
        var today = Acad.TodayLocal(clock);
        var term = await c.QuerySingleOrDefaultAsync<(DateTime StartDate, DateTime EndDate)>("SELECT TOP (1) StartDate, EndDate FROM acad.Terms WHERE IsCurrent = 1 ORDER BY StartDate DESC");
        var f = Acad.ParseDate(from) ?? (term.StartDate == default ? today.AddDays(-30) : term.StartDate);
        var t = Acad.ParseDate(to) ?? (term.EndDate == default || term.EndDate > today ? today : term.EndDate);
        if (t < f) t = f;
        return (f, t);
    }

    public sealed record SubjectRef(int SubjectId, string Code, string Name);
    public sealed record AttCount(int Attended, int Total, decimal Percent);
    public sealed record StudentAttendance(int StudentId, string RollNo, string Name, int Attended, int Total, decimal Percent, Dictionary<int, AttCount> BySubject);
    public sealed record AttendanceSummary(string Division, string From, string To, decimal Threshold, List<SubjectRef> Subjects, List<StudentAttendance> Students);

    static async Task<AttendanceSummary> SummaryAsync(IDbConnection c, IClock clock, int divisionId, string? from, string? to, int? onlyStudentId = null)
    {
        var (f, t) = await TermRangeAsync(c, clock, from, to);
        var thr = await Acad.SettingAsync(c, "ATTENDANCE_MIN_PERCENT", 75);
        var division = await c.QuerySingleAsync<string>($"SELECT {Acad.DivisionLabelSql} FROM acad.Divisions d JOIN acad.Courses co ON co.CourseId = d.CourseId WHERE d.DivisionId = @divisionId", new { divisionId });
        var subjects = (await c.QueryAsync<SubjectRef>("""
            SELECT DISTINCT sb.SubjectId, sb.Code, sb.Name FROM acad.Subjects sb
            WHERE sb.SubjectId IN (SELECT a.SubjectId FROM acad.SubjectAssignments a JOIN acad.Terms tm ON tm.TermId = a.TermId AND tm.IsCurrent = 1 WHERE a.DivisionId = @divisionId
                                   UNION SELECT r.SubjectId FROM acad.AttendanceRecords r WHERE r.DivisionId = @divisionId AND r.LectureDate BETWEEN @f AND @t)
            ORDER BY sb.Code
            """, new { divisionId, f, t })).ToList();
        var students = (await c.QueryAsync<(int StudentId, string RollNo, string Name)>("""
            SELECT s.StudentId, s.RollNo, e.DisplayName AS Name FROM acad.Students s JOIN org.Employees e ON e.EmployeeId = s.EmployeeId
            WHERE s.DivisionId = @divisionId AND s.IsActive = 1 AND (@onlyStudentId IS NULL OR s.StudentId = @onlyStudentId) ORDER BY s.RollNo
            """, new { divisionId, onlyStudentId })).ToList();
        var counts = (await c.QueryAsync<(int StudentId, int SubjectId, int Attended, int Total)>("""
            SELECT StudentId, SubjectId, SUM(CASE WHEN Status IN ('PRESENT', 'LATE') THEN 1 ELSE 0 END) AS Attended, SUM(CASE WHEN Status <> 'EXCUSED' THEN 1 ELSE 0 END) AS Total
            FROM acad.AttendanceRecords WHERE DivisionId = @divisionId AND LectureDate BETWEEN @f AND @t AND (@onlyStudentId IS NULL OR StudentId = @onlyStudentId)
            GROUP BY StudentId, SubjectId
            """, new { divisionId, f, t, onlyStudentId })).ToLookup(x => x.StudentId);
        var list = students.Select(s =>
        {
            var by = counts[s.StudentId].ToDictionary(x => x.SubjectId, x => new AttCount(x.Attended, x.Total, Pct(x.Attended, x.Total)));
            var att = by.Values.Sum(x => x.Attended); var tot = by.Values.Sum(x => x.Total);
            return new StudentAttendance(s.StudentId, s.RollNo, s.Name, att, tot, Pct(att, tot), by);
        }).ToList();
        return new AttendanceSummary(division, f.ToString("yyyy-MM-dd"), t.ToString("yyyy-MM-dd"), thr, subjects, list);
    }

    // ---- Marks helpers -------------------------------------------------------------------------------------------------
    sealed record AssessmentRef(int AssessmentId, int DivisionId, int SubjectId, int TermId, string Name, string Status, decimal MaxMarks, string SubjectCode, bool ViewOnly);

    static async Task<(AssessmentRef? A, IResult? Error)> OwnAssessmentAsync(IDbConnection c, HttpContext ctx, Guid id, bool viewOnly = false)
    {
        var me = await Acad.MeAsync(c, ctx);
        if (me is null) return (null, Acad.NotLinked());
        var a = await c.QuerySingleOrDefaultAsync<(int AssessmentId, int DivisionId, int SubjectId, int TermId, string Name, string Status, decimal MaxMarks, string SubjectCode)>("""
            SELECT a.AssessmentId, a.DivisionId, a.SubjectId, a.TermId, a.Name, a.Status, a.MaxMarks, sb.Code AS SubjectCode
            FROM acad.Assessments a JOIN acad.Subjects sb ON sb.SubjectId = a.SubjectId WHERE a.PublicId = @id
            """, new { id });
        if (a.AssessmentId == 0) return (null, Db_.NotFound("Assessment"));
        var owner = ctx.User.Can("academic.manage") || await c.ExecuteScalarAsync<int>(
            "SELECT COUNT(*) FROM acad.SubjectAssignments WHERE EmployeeId = @emp AND DivisionId = @DivisionId AND SubjectId = @SubjectId AND TermId = @TermId",
            new { emp = me.EmployeeId, a.DivisionId, a.SubjectId, a.TermId }) > 0;
        if (!owner && !(viewOnly && ctx.User.Can("results.view.all"))) return (null, Acad.Forbidden("Only the faculty member teaching this subject to the class can do this."));
        return (new AssessmentRef(a.AssessmentId, a.DivisionId, a.SubjectId, a.TermId, a.Name, a.Status, a.MaxMarks, a.SubjectCode, !owner), null);
    }

    static async Task<IResult> SaveAssessment(Guid? id, AssessmentInput i, Db db, HttpContext ctx)
    {
        var v = new Validator();
        var name = v.Required("name", i.Name, 150, "Name");
        var kind = (i.Kind ?? "").Trim().ToUpperInvariant();
        if (!Kinds.Contains(kind)) v.Add("kind", "Choose the type.");
        if (i.MaxMarks is null || i.MaxMarks <= 0 || i.MaxMarks > 1000) v.Add("maxMarks", "Maximum marks must be between 1 and 1000.");
        DateTime? date = null;
        if (!string.IsNullOrWhiteSpace(i.Date)) { date = Acad.ParseDate(i.Date); if (date is null) v.Add("date", "Enter the date as yyyy-mm-dd."); }
        if (id is null && (i.DivisionId is null || i.SubjectId is null)) v.Add("subjectId", "Choose the class and subject.");
        if (!v.IsValid) return v.Problem();
        using var c = await db.OpenAsync();
        var me = await Acad.MeAsync(c, ctx);
        if (me is null) return Acad.NotLinked();
        if (id is null)
        {
            var term = i.TermId ?? await CurrentTermAsync(c);
            if (term is null) return Problems.Create(400, "VALIDATION", "No current term. Ask the College Admin to set one.");
            var assigned = await c.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM acad.SubjectAssignments WHERE EmployeeId = @emp AND DivisionId = @DivisionId AND SubjectId = @SubjectId AND TermId = @term",
                new { emp = me.EmployeeId, i.DivisionId, i.SubjectId, term }) > 0;
            if (!assigned && !ctx.User.Can("academic.manage")) return Acad.Forbidden("You can create assessments only for subjects you teach to this class.");
            var newId = await c.QuerySingleAsync<Guid>("""
                INSERT acad.Assessments (TermId, DivisionId, SubjectId, Name, Kind, MaxMarks, AssessmentDate, CreatedByUserId) OUTPUT inserted.PublicId
                VALUES (@term, @DivisionId, @SubjectId, @name, @kind, @MaxMarks, @date, @user)
                """, new { term, i.DivisionId, i.SubjectId, name, kind, i.MaxMarks, date, user = me.UserId });
            await Audit.WriteAsync(c, "USER", me.UserId, "ASSESSMENT_CREATED", "Assessment", newId.ToString(), $"Assessment created: {name}", ClientInfo.From(ctx).Ip);
            return Results.Json(new { id = newId }, statusCode: 201);
        }
        var (a, error) = await OwnAssessmentAsync(c, ctx, id.Value);
        if (error is not null) return error;
        var over = await c.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM acad.Marks WHERE AssessmentId = @AssessmentId AND Marks > @MaxMarks", new { a!.AssessmentId, i.MaxMarks });
        if (over > 0) return Db_.Conflict($"{over} student(s) already have more marks than {i.MaxMarks}. Correct their marks first.");
        await c.ExecuteAsync("UPDATE acad.Assessments SET Name = @name, Kind = @kind, MaxMarks = @MaxMarks, AssessmentDate = @date WHERE AssessmentId = @AssessmentId",
            new { name, kind, i.MaxMarks, date, a.AssessmentId });
        await Audit.WriteAsync(c, "USER", me.UserId, "ASSESSMENT_UPDATED", "Assessment", id.ToString(), $"Assessment updated: {name}", ClientInfo.From(ctx).Ip);
        return Results.NoContent();
    }

    static async Task<IResult> SaveMarks(Guid id, MarksInput i, Db db, HttpContext ctx)
    {
        if (i.Entries is null || i.Entries.Length == 0) return Problems.Create(400, "VALIDATION", "Enter marks for at least one student.");
        using var c = await db.OpenAsync();
        var (a, error) = await OwnAssessmentAsync(c, ctx, id);
        if (error is not null) return error;
        var roster = (await c.QueryAsync<int>("SELECT StudentId FROM acad.Students WHERE DivisionId = @DivisionId", new { a!.DivisionId })).ToHashSet();
        var errors = new List<string>();
        foreach (var e in i.Entries)
        {
            if (!roster.Contains(e.StudentId)) errors.Add($"Student {e.StudentId} is not in this class.");
            else if (e.Absent != true && e.Marks is null) continue;
            else if (e.Absent != true && (e.Marks < 0 || e.Marks > a.MaxMarks)) errors.Add($"Marks must be between 0 and {a.MaxMarks}.");
            else if (e.Marks is { } m && decimal.Round(m, 2) != m) errors.Add("Marks can have at most two decimals.");
        }
        if (errors.Count > 0) return Problems.Create(400, "VALIDATION", errors.Distinct().First());
        var user = ctx.User.UserId();
        var saved = 0;
        using (var tx = c.BeginTransaction())
        {
            foreach (var e in i.Entries.Where(e => e.Absent == true || e.Marks is not null).DistinctBy(e => e.StudentId))
            {
                await c.ExecuteAsync("""
                    MERGE acad.Marks WITH (HOLDLOCK) AS t
                    USING (SELECT @AssessmentId AS AssessmentId, @StudentId AS StudentId) AS s ON t.AssessmentId = s.AssessmentId AND t.StudentId = s.StudentId
                    WHEN MATCHED THEN UPDATE SET Marks = @marks, IsAbsent = @absent, Remark = @remark, EnteredByUserId = @user, EnteredUtc = SYSUTCDATETIME()
                    WHEN NOT MATCHED THEN INSERT (AssessmentId, StudentId, Marks, IsAbsent, Remark, EnteredByUserId) VALUES (@AssessmentId, @StudentId, @marks, @absent, @remark, @user);
                    """, new { a.AssessmentId, e.StudentId, marks = e.Absent == true ? null : e.Marks, absent = e.Absent == true,
                        remark = string.IsNullOrWhiteSpace(e.Remark) ? null : e.Remark.Trim()[..Math.Min(200, e.Remark.Trim().Length)], user }, tx);
                saved++;
            }
            await Audit.WriteAsync(c, "USER", user, a.Status == "PUBLISHED" ? "MARKS_CHANGED_AFTER_PUBLISH" : "MARKS_ENTERED", "Assessment", id.ToString(),
                $"Marks saved for {saved} student(s): {a.SubjectCode} {a.Name}", ClientInfo.From(ctx).Ip, tx, privileged: a.Status == "PUBLISHED");
            tx.Commit();
        }
        return Results.Ok(new { saved });
    }

    public sealed record SubjectResult(decimal Obtained, decimal Max, decimal Percent, string Grade);
    public sealed record StudentResult(int StudentId, string RollNo, string Name, Dictionary<int, SubjectResult> Subjects, decimal? Percent, string? Grade, int Backlogs, int? Rank);
    public sealed record ClassResult(string Division, int TermId, decimal PassPercent, List<SubjectRef> Subjects, List<StudentResult> Students, int ClassSize);

    /// <summary>Subject totals (marks obtained / maximum of the assessments each student has marks for; absent counts as 0), grades, backlogs and rank.</summary>
    static async Task<ClassResult> ResultsAsync(IDbConnection c, int divisionId, int termId, bool publishedOnly, int? onlyStudentId)
    {
        var pass = await Acad.SettingAsync(c, "PASS_PERCENT", 40);
        var division = await c.QuerySingleAsync<string>($"SELECT {Acad.DivisionLabelSql} FROM acad.Divisions d JOIN acad.Courses co ON co.CourseId = d.CourseId WHERE d.DivisionId = @divisionId", new { divisionId });
        var subjects = (await c.QueryAsync<SubjectRef>("""
            SELECT sb.SubjectId, sb.Code, sb.Name FROM acad.Subjects sb
            WHERE sb.SubjectId IN (SELECT SubjectId FROM acad.SubjectAssignments WHERE DivisionId = @divisionId AND TermId = @termId
                                   UNION SELECT SubjectId FROM acad.Assessments WHERE DivisionId = @divisionId AND TermId = @termId)
            ORDER BY sb.Code
            """, new { divisionId, termId })).ToList();
        var students = (await c.QueryAsync<(int StudentId, string RollNo, string Name)>("""
            SELECT s.StudentId, s.RollNo, e.DisplayName AS Name FROM acad.Students s JOIN org.Employees e ON e.EmployeeId = s.EmployeeId
            WHERE s.DivisionId = @divisionId AND s.IsActive = 1 ORDER BY s.RollNo
            """, new { divisionId })).ToList();
        var totals = (await c.QueryAsync<(int StudentId, int SubjectId, decimal Obtained, decimal Max)>("""
            SELECT m.StudentId, a.SubjectId, SUM(CASE WHEN m.IsAbsent = 1 THEN 0 ELSE ISNULL(m.Marks, 0) END) AS Obtained, SUM(a.MaxMarks) AS Max
            FROM acad.Assessments a JOIN acad.Marks m ON m.AssessmentId = a.AssessmentId
            WHERE a.DivisionId = @divisionId AND a.TermId = @termId AND (@publishedOnly = 0 OR a.Status = 'PUBLISHED')
            GROUP BY m.StudentId, a.SubjectId
            """, new { divisionId, termId, publishedOnly })).ToLookup(x => x.StudentId);
        var list = students.Select(s =>
        {
            var by = totals[s.StudentId].Where(x => x.Max > 0).ToDictionary(x => x.SubjectId, x =>
            {
                var p = Math.Round(100m * x.Obtained / x.Max, 2);
                return new SubjectResult(x.Obtained, x.Max, p, Acad.Grade(p, pass));
            });
            decimal? pct = by.Count == 0 ? null : Math.Round(100m * by.Values.Sum(x => x.Obtained) / by.Values.Sum(x => x.Max), 2);
            return new StudentResult(s.StudentId, s.RollNo, s.Name, by, pct, pct is null ? null : Acad.Grade(pct.Value, pass), by.Values.Count(x => x.Percent < pass), null);
        }).ToList();
        var ranked = list.Where(s => s.Percent is not null).OrderByDescending(s => s.Percent).ToList();
        list = list.Select(s => s.Percent is null ? s : s with { Rank = ranked.Count(r => r.Percent > s.Percent) + 1 }).ToList();
        if (onlyStudentId is not null) list = list.Where(s => s.StudentId == onlyStudentId).ToList();
        return new ClassResult(division, termId, pass, subjects, list, students.Count);
    }

    /// <summary>A student's standing across all published assessments of every term: overall percentage and number of failed subjects.</summary>
    internal static async Task<(decimal? Percent, int Backlogs)> StandingAsync(IDbConnection c, int studentId)
    {
        var pass = await Acad.SettingAsync(c, "PASS_PERCENT", 40);
        var rows = (await c.QueryAsync<(int TermId, int SubjectId, decimal Obtained, decimal Max)>("""
            SELECT a.TermId, a.SubjectId, SUM(CASE WHEN m.IsAbsent = 1 THEN 0 ELSE ISNULL(m.Marks, 0) END) AS Obtained, SUM(a.MaxMarks) AS Max
            FROM acad.Assessments a JOIN acad.Marks m ON m.AssessmentId = a.AssessmentId AND m.StudentId = @studentId
            WHERE a.Status = 'PUBLISHED' GROUP BY a.TermId, a.SubjectId
            """, new { studentId })).Where(r => r.Max > 0).ToList();
        if (rows.Count == 0) return (null, 0);
        return (Math.Round(100m * rows.Sum(r => r.Obtained) / rows.Sum(r => r.Max), 2), rows.Count(r => 100m * r.Obtained / r.Max < pass));
    }

    // ---- Export ------------------------------------------------------------------------------------------------------------
    internal static IResult Export(string name, string? format, List<(string Name, string[] Header, List<object?[]> Rows)> sheets)
    {
        var safe = new string(name.Select(ch => char.IsLetterOrDigit(ch) || ch is '-' or '_' ? ch : '-').ToArray());
        if (string.Equals(format, "xlsx", StringComparison.OrdinalIgnoreCase))
            return Results.File(Xlsx.Write(sheets), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", $"{safe}.xlsx");
        var sb = new StringBuilder();
        foreach (var (_, header, rows) in sheets)
        {
            sb.Append(string.Join(',', header.Select(CampusEndpoints.CsvCell))).Append("\r\n");
            foreach (var r in rows) sb.Append(string.Join(',', r.Select(v => CampusEndpoints.CsvCell(Convert.ToString(v, CultureInfo.InvariantCulture))))).Append("\r\n");
        }
        return Results.File(Encoding.UTF8.GetPreamble().Concat(Encoding.UTF8.GetBytes(sb.ToString())).ToArray(), "text/csv", $"{safe}.csv");
    }
}
