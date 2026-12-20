using System.Data;
using System.IO.Compression;
using System.Net.Http.Json;
using System.Security;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Dapper;
using Microsoft.Extensions.Options;
using NMITD.SmartClass.Api.Auth;
using NMITD.SmartClass.Api.Chat;
using NMITD.SmartClass.Api.Infrastructure;
using NMITD.SmartClass.Api.Security;

namespace NMITD.SmartClass.Api.Academic;

/// <summary>
/// Campus modules (phases P4, P5, P8): maintenance tickets with photo and history, resource library (folders, files with
/// ALL/DEPARTMENT/DIVISION visibility), notice board, exams and events (rooms, invigilators, alternating-division seating),
/// analytics with CSV and Excel export (Excel written as plain Office Open XML, no extra library), notification preferences,
/// reporting of group-chat messages with a moderation queue (one-to-one chats are never shown to moderators), and an optional
/// read-only assistant that talks to a local Ollama server when one is configured and running.
/// </summary>
public static class CampusEndpoints
{
    public sealed record AssignInput(Guid? EmployeeId);
    public sealed record TicketStatusInput(string? Status, string? Remarks);
    public sealed record FolderInput(string? Name, int? ParentFolderId, int? SubjectId, string? DepartmentCode);
    public sealed record NoticeInput(string? Category, string? Title, string? Body, string? DepartmentCode, string? ExpiresDate);
    public sealed record ExamInput(string? Name, string? Kind, string? Date, string? StartTime, string? EndTime, int[]? DivisionIds, int[]? RoomIds);
    public sealed record PrefsInput(bool? TimetableOn, bool? MeetingsOn, bool? ChatGroupsOn, bool? ApprovalsOn, bool? MaintenanceOn, bool? QuietEnabled, string? QuietStart, string? QuietEnd);
    public sealed record ReportInput(string? Reason);
    public sealed record AskInput(string? Question);

    internal static readonly Dictionary<string, (string Signature, string ContentType)> AllowedFiles = new(StringComparer.OrdinalIgnoreCase)
    {
        [".pdf"] = ("PDF", "application/pdf"), [".png"] = ("PNG", "image/png"), [".jpg"] = ("JPEG", "image/jpeg"), [".jpeg"] = ("JPEG", "image/jpeg"),
        [".webp"] = ("WEBP", "image/webp"), [".txt"] = ("TEXT", "text/plain"), [".csv"] = ("TEXT", "text/csv"), [".zip"] = ("ZIP", "application/zip"),
        [".docx"] = ("OOXML", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
        [".xlsx"] = ("OOXML", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
        [".pptx"] = ("OOXML", "application/vnd.openxmlformats-officedocument.presentationml.presentation"),
    };
    const long MaxResourceBytes = 25L * 1024 * 1024;
    const long MaxPhotoBytes = 8L * 1024 * 1024;

    public static RouteGroupBuilder MapCampusEndpoints(this RouteGroupBuilder api)
    {
        var g = api.MapGroup("/acad");

        // ---- Maintenance ---------------------------------------------------------------------------------------------
        g.MapPost("/maintenance", CreateTicket).RequirePermission("maintenance.report");
        g.MapGet("/maintenance", async (string? scope, string? status, Db db, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var me = await Acad.MeAsync(c, ctx);
            var manage = ctx.User.Can("maintenance.manage");
            var resolver = ctx.User.Can("maintenance.resolve");
            return Results.Ok(await c.QueryAsync("""
                SELECT TOP (300) t.Code AS code, r.Code AS roomCode, r.Name AS roomName, t.Category AS category, t.Priority AS priority, t.Description AS description,
                       t.Status AS status, rep.DisplayName AS reportedBy, asg.DisplayName AS assignedTo, asg.PublicId AS assignedToId, t.Remarks AS remarks,
                       CAST(CASE WHEN t.PhotoStoredName IS NULL THEN 0 ELSE 1 END AS BIT) AS hasPhoto, t.CreatedUtc AS createdUtc, t.ResolvedUtc AS resolvedUtc
                FROM acad.MaintenanceTickets t JOIN acad.Rooms r ON r.RoomId = t.RoomId JOIN org.Employees rep ON rep.EmployeeId = t.ReportedByEmployeeId
                LEFT JOIN org.Employees asg ON asg.EmployeeId = t.AssignedToEmployeeId
                WHERE (@status IS NULL OR t.Status = @status)
                  AND ((@scope = 'all' AND @manage = 1) OR (@scope = 'assigned' AND t.AssignedToEmployeeId = @mine)
                       OR (@scope NOT IN ('all', 'assigned') AND (t.ReportedByEmployeeId = @mine OR (@resolver = 1 AND t.AssignedToEmployeeId = @mine))))
                ORDER BY CASE t.Status WHEN 'OPEN' THEN 0 WHEN 'ASSIGNED' THEN 1 WHEN 'IN_PROGRESS' THEN 2 ELSE 3 END,
                         CASE t.Priority WHEN 'HIGH' THEN 0 WHEN 'MEDIUM' THEN 1 ELSE 2 END, t.CreatedUtc DESC
                """, new { scope = scope ?? "mine", status = string.IsNullOrWhiteSpace(status) ? null : status, manage, resolver, mine = me?.EmployeeId ?? -1 }));
        }).RequireAnyPermission("maintenance.report", "maintenance.resolve", "maintenance.manage");
        g.MapGet("/maintenance/{code}/history", async (string code, Db db) =>
        {
            using var c = await db.OpenAsync();
            return Results.Ok(await c.QueryAsync("""
                SELECT h.Status AS status, h.Remarks AS remarks, e.DisplayName AS byName, h.Utc AS utc
                FROM acad.MaintenanceTicketHistory h JOIN acad.MaintenanceTickets t ON t.TicketId = h.TicketId JOIN org.Employees e ON e.EmployeeId = h.ByEmployeeId
                WHERE t.Code = @code ORDER BY h.Utc
                """, new { code }));
        }).RequireAnyPermission("maintenance.report", "maintenance.resolve", "maintenance.manage");
        g.MapGet("/maintenance/{code}/photo", async (string code, Db db, IOptions<ChatOptions> o) =>
        {
            using var c = await db.OpenAsync();
            var t = await c.QuerySingleOrDefaultAsync<(string? Stored, string? Name)>("SELECT PhotoStoredName AS Stored, PhotoFileName AS Name FROM acad.MaintenanceTickets WHERE Code = @code", new { code });
            if (t.Stored is null) return Db_.NotFound("Photo");
            var path = ChatFileEndpoints.Resolve(Root(o.Value), t.Stored);
            if (!File.Exists(path)) return Db_.NotFound("Photo");
            var ext = Path.GetExtension(t.Name ?? ".jpg");
            return Results.File(path, AllowedFiles.TryGetValue(ext, out var f) ? f.ContentType : "application/octet-stream");
        }).RequireAnyPermission("maintenance.report", "maintenance.resolve", "maintenance.manage");
        g.MapPost("/maintenance/{code}/assign", async (string code, AssignInput i, Db db, ChatPush push, IClock clock, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var me = await Acad.MeAsync(c, ctx);
            if (me is null) return Acad.NotLinked();
            var emp = await c.QuerySingleOrDefaultAsync<long?>("SELECT EmployeeId FROM org.Employees WHERE PublicId = @id AND IsActive = 1 AND PersonType = 'STAFF'", new { id = i.EmployeeId });
            if (emp is null) return Db_.NotFound("Staff member");
            using var tx = c.BeginTransaction();
            var id = await c.QuerySingleOrDefaultAsync<int?>("""
                UPDATE acad.MaintenanceTickets SET AssignedToEmployeeId = @emp, Status = CASE WHEN Status = 'OPEN' THEN 'ASSIGNED' ELSE Status END, ModifiedUtc = SYSUTCDATETIME()
                OUTPUT inserted.TicketId WHERE Code = @code AND Status NOT IN ('CLOSED')
                """, new { emp, code }, tx);
            if (id is null) return Db_.NotFound("Open ticket");
            await c.ExecuteAsync("INSERT acad.MaintenanceTicketHistory (TicketId, Status, Remarks, ByEmployeeId) VALUES (@id, 'ASSIGNED', N'Assigned', @me)", new { id, me = me.EmployeeId }, tx);
            await Audit.WriteAsync(c, "USER", me.UserId, "MAINTENANCE_ASSIGNED", "MaintenanceTicket", code, "Ticket assigned", ClientInfo.From(ctx).Ip, tx);
            tx.Commit();
            await Acad.NotifyAsync(c, push, clock, await Acad.UserIdsOfEmployeesAsync(c, [emp.Value]), "MAINTENANCE", $"Maintenance ticket {code} assigned to you", null, "/academic/maintenance");
            return Results.NoContent();
        }).RequirePermission("maintenance.manage");
        g.MapPost("/maintenance/{code}/status", async (string code, TicketStatusInput i, Db db, ChatPush push, IClock clock, HttpContext ctx) =>
        {
            var status = (i.Status ?? "").Trim().ToUpperInvariant();
            if (status is not ("IN_PROGRESS" or "RESOLVED" or "CLOSED" or "OPEN")) return Problems.Create(400, "VALIDATION", "Unknown status.");
            using var c = await db.OpenAsync();
            var me = await Acad.MeAsync(c, ctx);
            if (me is null) return Acad.NotLinked();
            var t = await c.QuerySingleOrDefaultAsync<(int TicketId, long? AssignedTo, long ReportedBy, string Status)>(
                "SELECT TicketId, AssignedToEmployeeId AS AssignedTo, ReportedByEmployeeId AS ReportedBy, Status FROM acad.MaintenanceTickets WHERE Code = @code", new { code });
            if (t.TicketId == 0) return Db_.NotFound("Ticket");
            var manage = ctx.User.Can("maintenance.manage");
            if (!manage && t.AssignedTo != me.EmployeeId && !(status == "CLOSED" && t.ReportedBy == me.EmployeeId && t.Status == "RESOLVED"))
                return Acad.Forbidden("Only the assigned staff member or the maintenance manager can change this ticket.");
            var remarks = string.IsNullOrWhiteSpace(i.Remarks) ? null : i.Remarks.Trim()[..Math.Min(1000, i.Remarks.Trim().Length)];
            using var tx = c.BeginTransaction();
            await c.ExecuteAsync("""
                UPDATE acad.MaintenanceTickets SET Status = @status, Remarks = COALESCE(@remarks, Remarks), ModifiedUtc = SYSUTCDATETIME(),
                    ResolvedUtc = CASE WHEN @status = 'RESOLVED' THEN SYSUTCDATETIME() WHEN @status = 'OPEN' THEN NULL ELSE ResolvedUtc END
                WHERE TicketId = @TicketId
                """, new { status, remarks, t.TicketId }, tx);
            await c.ExecuteAsync("INSERT acad.MaintenanceTicketHistory (TicketId, Status, Remarks, ByEmployeeId) VALUES (@TicketId, @status, @remarks, @me)", new { t.TicketId, status, remarks, me = me.EmployeeId }, tx);
            await Audit.WriteAsync(c, "USER", me.UserId, "MAINTENANCE_STATUS", "MaintenanceTicket", code, $"Ticket {status.ToLowerInvariant()}", ClientInfo.From(ctx).Ip, tx);
            tx.Commit();
            await Acad.NotifyAsync(c, push, clock, await Acad.UserIdsOfEmployeesAsync(c, [t.ReportedBy]), "MAINTENANCE", $"Maintenance ticket {code}: {status.Replace('_', ' ').ToLowerInvariant()}",
                remarks, "/academic/maintenance", exceptUserId: me.UserId);
            return Results.NoContent();
        }).RequireAnyPermission("maintenance.report", "maintenance.resolve", "maintenance.manage");

        // ---- Resource library ----------------------------------------------------------------------------------------
        g.MapGet("/resources/folders", async (Db db) =>
        {
            using var c = await db.OpenAsync();
            return Results.Ok(await c.QueryAsync("""
                SELECT f.FolderId AS id, f.ParentFolderId AS parentFolderId, f.Name AS name, s.Code AS subjectCode, dp.Code AS departmentCode,
                       (SELECT COUNT(*) FROM acad.ResourceFiles x WHERE x.FolderId = f.FolderId AND x.DeletedUtc IS NULL) AS fileCount
                FROM acad.ResourceFolders f LEFT JOIN acad.Subjects s ON s.SubjectId = f.SubjectId LEFT JOIN org.Departments dp ON dp.DepartmentId = f.DepartmentId
                ORDER BY f.Name
                """));
        }).RequirePermission("resources.view");
        g.MapPost("/resources/folders", async (FolderInput i, Db db, HttpContext ctx) =>
        {
            var name = string.IsNullOrWhiteSpace(i.Name) ? null : i.Name.Trim();
            if (name is null || name.Length > 150) return Problems.Create(400, "VALIDATION", "Give the folder a name (up to 150 characters).");
            using var c = await db.OpenAsync();
            var dept = string.IsNullOrWhiteSpace(i.DepartmentCode) ? null : await c.QuerySingleOrDefaultAsync<long?>("SELECT DepartmentId FROM org.Departments WHERE Code = @code", new { code = i.DepartmentCode });
            var id = await c.QuerySingleAsync<int>("""
                INSERT acad.ResourceFolders (ParentFolderId, SubjectId, DepartmentId, Name, CreatedByUserId) OUTPUT inserted.FolderId VALUES (@ParentFolderId, @SubjectId, @dept, @name, @user)
                """, new { i.ParentFolderId, i.SubjectId, dept, name, user = ctx.User.UserId() });
            await Audit.WriteAsync(c, "USER", ctx.User.UserId(), "RESOURCE_FOLDER_CREATED", "ResourceFolder", id.ToString(), $"Folder {name} created", ClientInfo.From(ctx).Ip);
            return Results.Json(new { id }, statusCode: 201);
        }).RequirePermission("resources.manage");
        g.MapGet("/resources/files", async (int? folderId, Db db, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var me = await Acad.MeAsync(c, ctx);
            return Results.Ok(await c.QueryAsync($"""
                SELECT f.PublicId AS id, f.FolderId AS folderId, f.FileName AS fileName, f.ContentType AS contentType, f.SizeBytes AS sizeBytes, f.Visibility AS visibility,
                       dp.Code AS departmentCode, CASE WHEN d.DivisionId IS NULL THEN NULL ELSE {Acad.DivisionLabelSql} END AS division, f.UploadedUtc AS uploadedUtc,
                       CAST(CASE WHEN f.UploadedByUserId = @user THEN 1 ELSE 0 END AS BIT) AS isMine
                FROM acad.ResourceFiles f LEFT JOIN org.Departments dp ON dp.DepartmentId = f.DepartmentId
                LEFT JOIN acad.Divisions d ON d.DivisionId = f.DivisionId LEFT JOIN acad.Courses co ON co.CourseId = d.CourseId
                WHERE f.DeletedUtc IS NULL AND (@folderId IS NULL OR f.FolderId = @folderId) AND ({VisibleSql})
                ORDER BY f.UploadedUtc DESC
                """, new { folderId, user = ctx.User.UserId(), emp = me?.EmployeeId ?? -1, dept = me?.DepartmentId ?? -1, manage = ctx.User.Can("resources.manage") }));
        }).RequirePermission("resources.view");
        g.MapPost("/resources/files", UploadResource).RequirePermission("resources.manage");
        g.MapGet("/resources/files/{id:guid}/download", async (Guid id, Db db, IOptions<ChatOptions> o, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var me = await Acad.MeAsync(c, ctx);
            var f = await c.QuerySingleOrDefaultAsync<(string FileName, string StoredName, string ContentType)>($"""
                SELECT f.FileName, f.StoredName, f.ContentType FROM acad.ResourceFiles f WHERE f.PublicId = @id AND f.DeletedUtc IS NULL AND ({VisibleSql})
                """, new { id, user = ctx.User.UserId(), emp = me?.EmployeeId ?? -1, dept = me?.DepartmentId ?? -1, manage = ctx.User.Can("resources.manage") });
            if (f.StoredName is null) return Db_.NotFound("File");
            var path = ChatFileEndpoints.Resolve(Root(o.Value), f.StoredName);
            return File.Exists(path) ? Results.File(path, f.ContentType, f.FileName) : Db_.NotFound("File");
        }).RequirePermission("resources.view");
        g.MapDelete("/resources/files/{id:guid}", async (Guid id, Db db, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var n = await c.ExecuteAsync("UPDATE acad.ResourceFiles SET DeletedUtc = SYSUTCDATETIME() WHERE PublicId = @id AND DeletedUtc IS NULL AND (UploadedByUserId = @user OR @admin = 1)",
                new { id, user = ctx.User.UserId(), admin = ctx.User.Can("academic.manage") });
            if (n == 0) return Db_.NotFound("File of yours");
            await Audit.WriteAsync(c, "USER", ctx.User.UserId(), "RESOURCE_FILE_DELETED", "ResourceFile", id.ToString(), "Resource file removed", ClientInfo.From(ctx).Ip);
            return Results.NoContent();
        }).RequirePermission("resources.manage");

        // ---- Notice board --------------------------------------------------------------------------------------------
        g.MapGet("/notices", async (string? category, bool? includeArchived, Db db, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var me = await Acad.MeAsync(c, ctx);
            return Results.Ok(await c.QueryAsync("""
                SELECT TOP (200) n.PublicId AS id, n.Category AS category, n.Title AS title, n.Body AS body, dp.Code AS departmentCode, dp.Name AS departmentName,
                       n.PublishedUtc AS publishedUtc, n.ExpiresUtc AS expiresUtc, n.ArchivedUtc AS archivedUtc, ISNULL(e.DisplayName, u.Email) AS publishedBy,
                       CAST(CASE WHEN n.PublishedByUserId = @user THEN 1 ELSE 0 END AS BIT) AS isMine
                FROM acad.Notices n LEFT JOIN org.Departments dp ON dp.DepartmentId = n.DepartmentId
                JOIN auth.Users u ON u.UserId = n.PublishedByUserId LEFT JOIN org.Employees e ON e.EmployeeId = u.EmployeeId
                WHERE (@category IS NULL OR n.Category = @category) AND (n.DepartmentId IS NULL OR n.DepartmentId = @dept OR @publisher = 1)
                  AND (@archived = 1 OR (n.ArchivedUtc IS NULL AND (n.ExpiresUtc IS NULL OR n.ExpiresUtc > SYSUTCDATETIME())))
                ORDER BY CASE WHEN n.Category = 'EMERGENCY' AND n.ArchivedUtc IS NULL THEN 0 ELSE 1 END, n.PublishedUtc DESC
                """, new { category = string.IsNullOrWhiteSpace(category) ? null : category, dept = me?.DepartmentId ?? -1, user = ctx.User.UserId(),
                    publisher = ctx.User.Can("notices.publish"), archived = includeArchived == true }));
        }).RequireSession();
        g.MapPost("/notices", (NoticeInput i, Db db, ChatPush push, IClock clock, HttpContext ctx) => SaveNotice(null, i, db, push, clock, ctx)).RequirePermission("notices.publish");
        g.MapPut("/notices/{id:guid}", (Guid id, NoticeInput i, Db db, ChatPush push, IClock clock, HttpContext ctx) => SaveNotice(id, i, db, push, clock, ctx)).RequirePermission("notices.publish");
        g.MapPost("/notices/{id:guid}/archive", async (Guid id, Db db, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            if (await c.ExecuteAsync("UPDATE acad.Notices SET ArchivedUtc = SYSUTCDATETIME() WHERE PublicId = @id AND ArchivedUtc IS NULL", new { id }) == 0) return Db_.NotFound("Notice");
            await Audit.WriteAsync(c, "USER", ctx.User.UserId(), "NOTICE_ARCHIVED", "Notice", id.ToString(), "Notice archived", ClientInfo.From(ctx).Ip);
            return Results.NoContent();
        }).RequirePermission("notices.publish");

        // ---- Exams and events ----------------------------------------------------------------------------------------
        g.MapGet("/exams", async (Db db) =>
        {
            using var c = await db.OpenAsync();
            return Results.Ok(await c.QueryAsync("""
                SELECT x.ExamId AS id, x.PublicId AS publicId, x.Name AS name, x.Kind AS kind, CONVERT(char(10), x.ExamDate, 23) AS date,
                       CONVERT(char(5), x.StartTime, 108) AS startTime, CONVERT(char(5), x.EndTime, 108) AS endTime, x.Status AS status,
                       (SELECT COUNT(*) FROM acad.ExamRooms r WHERE r.ExamId = x.ExamId) AS roomCount,
                       (SELECT COUNT(*) FROM acad.ExamSeats s JOIN acad.ExamRooms r ON r.ExamRoomId = s.ExamRoomId WHERE r.ExamId = x.ExamId) AS seated,
                       (SELECT COUNT(*) FROM acad.ExamDivisions d JOIN acad.Students st ON st.DivisionId = d.DivisionId AND st.IsActive = 1 WHERE d.ExamId = x.ExamId) AS students
                FROM acad.Exams x ORDER BY x.ExamDate DESC, x.StartTime
                """));
        }).RequirePermission("exams.manage");
        g.MapPost("/exams", (ExamInput i, Db db, HttpContext ctx) => CreateExam(i, db, ctx)).RequirePermission("exams.manage");
        g.MapGet("/exams/{id:int}", (int id, Db db) => ExamDetail(id, db)).RequirePermission("exams.manage");
        g.MapPost("/exams/{id:int}/seating", (int id, Db db, HttpContext ctx) => Seat(id, db, ctx)).RequirePermission("exams.manage");
        g.MapPost("/exams/{id:int}/{action:regex(^(publish|cancel)$)}", (int id, string action, Db db, ChatPush push, IClock clock, HttpContext ctx) => ExamAction(id, action, db, push, clock, ctx))
            .RequirePermission("exams.manage");
        g.MapGet("/my/exams", async (Db db, IClock clock, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var me = await Acad.MeAsync(c, ctx);
            if (me is null) return Acad.NotLinked();
            return Results.Ok(await c.QueryAsync("""
                SELECT x.Name AS name, x.Kind AS kind, CONVERT(char(10), x.ExamDate, 23) AS date, CONVERT(char(5), x.StartTime, 108) AS startTime, CONVERT(char(5), x.EndTime, 108) AS endTime,
                       r.Code AS roomCode, s.RowNo AS rowNo, s.ColNo AS colNo, CAST(0 AS BIT) AS isInvigilation
                FROM acad.ExamSeats s JOIN acad.ExamRooms er ON er.ExamRoomId = s.ExamRoomId JOIN acad.Exams x ON x.ExamId = er.ExamId AND x.Status = 'PUBLISHED'
                JOIN acad.Rooms r ON r.RoomId = er.RoomId JOIN acad.Students st ON st.StudentId = s.StudentId
                WHERE st.EmployeeId = @emp AND x.ExamDate >= @today
                UNION ALL
                SELECT x.Name, x.Kind, CONVERT(char(10), x.ExamDate, 23), CONVERT(char(5), x.StartTime, 108), CONVERT(char(5), x.EndTime, 108), r.Code, NULL, NULL, CAST(1 AS BIT)
                FROM acad.ExamRooms er JOIN acad.Exams x ON x.ExamId = er.ExamId AND x.Status = 'PUBLISHED' JOIN acad.Rooms r ON r.RoomId = er.RoomId
                WHERE er.InvigilatorEmployeeId = @emp AND x.ExamDate >= @today
                ORDER BY date, startTime
                """, new { emp = me.EmployeeId, today = Acad.TodayLocal(clock) }));
        }).RequireSession();

        // ---- Analytics -----------------------------------------------------------------------------------------------
        g.MapGet("/analytics", async (string? from, string? to, Db db, IClock clock) =>
        {
            using var c = await db.OpenAsync();
            return Results.Ok(await AnalyticsAsync(c, from, to, clock));
        }).RequirePermission("analytics.view");
        g.MapGet("/analytics/export", async (string? from, string? to, string? format, Db db, IClock clock, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var a = await AnalyticsAsync(c, from, to, clock);
            var sheets = new List<(string Name, string[] Header, List<object?[]> Rows)>
            {
                ("Summary", ["Metric", "Value"], [["From", a.From], ["To", a.To], ["Planned lectures", a.Planned], ["Completed", a.Completed], ["Cancelled", a.Cancelled],
                    ["Rescheduled", a.Rescheduled], ["Not marked", a.NotMarked], ["Completion %", a.CompletionRate], ["Room utilisation %", a.RoomUtilisation],
                    ["Online classes", a.OnlineClasses], ["Open maintenance tickets", a.MaintenanceOpen]]),
                ("Faculty workload", ["Faculty", "Department", "Weekly lectures", "Completed in range", "Substitutions taken"],
                    a.Workload.Select(w => new object?[] { w.Faculty, w.Department, w.WeeklyLectures, w.Completed, w.SubstitutionsTaken }).ToList()),
                ("Rooms", ["Room", "Weekly periods used", "Utilisation %", "Bookings in range"],
                    a.Rooms.Select(r => new object?[] { r.Room, r.WeeklyUsed, r.Utilisation, r.Bookings }).ToList()),
                ("Substitutions", ["Status", "Count"], a.Substitutions.Select(s => new object?[] { s.Status, s.Count }).ToList()),
                ("Bookings", ["Status", "Count"], a.Bookings.Select(s => new object?[] { s.Status, s.Count }).ToList()),
            };
            await Audit.WriteAsync(c, "USER", ctx.User.UserId(), "ANALYTICS_EXPORTED", "Analytics", null, $"Analytics exported ({format ?? "csv"})", ClientInfo.From(ctx).Ip);
            if (string.Equals(format, "xlsx", StringComparison.OrdinalIgnoreCase))
                return Results.File(Xlsx.Write(sheets), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", $"smartclass-analytics-{a.From}-{a.To}.xlsx");
            var sb = new StringBuilder();
            foreach (var (name, header, rows) in sheets)
            {
                sb.Append(CsvCell(name)).Append("\r\n").Append(string.Join(',', header.Select(CsvCell))).Append("\r\n");
                foreach (var r in rows) sb.Append(string.Join(',', r.Select(v => CsvCell(Convert.ToString(v, System.Globalization.CultureInfo.InvariantCulture))))).Append("\r\n");
                sb.Append("\r\n");
            }
            return Results.File(Encoding.UTF8.GetPreamble().Concat(Encoding.UTF8.GetBytes(sb.ToString())).ToArray(), "text/csv", $"smartclass-analytics-{a.From}-{a.To}.csv");
        }).RequirePermission("analytics.view");

        // ---- Notification preferences --------------------------------------------------------------------------------
        g.MapGet("/notification-preferences", async (Db db, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var p = await c.QuerySingleOrDefaultAsync("""
                SELECT TimetableOn AS timetableOn, MeetingsOn AS meetingsOn, ChatGroupsOn AS chatGroupsOn, ApprovalsOn AS approvalsOn, MaintenanceOn AS maintenanceOn,
                       QuietEnabled AS quietEnabled, CONVERT(char(5), QuietStart, 108) AS quietStart, CONVERT(char(5), QuietEnd, 108) AS quietEnd
                FROM acad.NotificationPreferences WHERE UserId = @user
                """, new { user = ctx.User.UserId() });
            return Results.Ok((object?)p ?? new { timetableOn = true, meetingsOn = true, chatGroupsOn = true, approvalsOn = true, maintenanceOn = true, quietEnabled = false, quietStart = "22:00", quietEnd = "07:00" });
        }).RequireSession();
        g.MapPut("/notification-preferences", async (PrefsInput i, Db db, HttpContext ctx) =>
        {
            var qs = Acad.ParseTime(i.QuietStart ?? "22:00"); var qe = Acad.ParseTime(i.QuietEnd ?? "07:00");
            if (qs is null || qe is null) return Problems.Create(400, "VALIDATION", "Quiet hours must be HH:mm.");
            using var c = await db.OpenAsync();
            await c.ExecuteAsync("""
                MERGE acad.NotificationPreferences WITH (HOLDLOCK) AS t USING (SELECT @user AS UserId) AS s ON t.UserId = s.UserId
                WHEN MATCHED THEN UPDATE SET TimetableOn = @tt, MeetingsOn = @mt, ChatGroupsOn = @cg, ApprovalsOn = @ap, MaintenanceOn = @mn, QuietEnabled = @qen, QuietStart = @qs, QuietEnd = @qe
                WHEN NOT MATCHED THEN INSERT (UserId, TimetableOn, MeetingsOn, ChatGroupsOn, ApprovalsOn, MaintenanceOn, QuietEnabled, QuietStart, QuietEnd)
                     VALUES (@user, @tt, @mt, @cg, @ap, @mn, @qen, @qs, @qe);
                """, new { user = ctx.User.UserId(), tt = i.TimetableOn ?? true, mt = i.MeetingsOn ?? true, cg = i.ChatGroupsOn ?? true, ap = i.ApprovalsOn ?? true, mn = i.MaintenanceOn ?? true,
                    qen = i.QuietEnabled ?? false, qs, qe });
            return Results.NoContent();
        }).RequireSession();
        g.MapGet("/notifications/delivery", async (int? days, Db db) =>
        {
            using var c = await db.OpenAsync();
            return Results.Ok(await c.QueryAsync("""
                SELECT [Type] AS type, COUNT(*) AS sent, SUM(CASE WHEN IsRead = 1 THEN 1 ELSE 0 END) AS [read], MAX(CreatedUtc) AS lastUtc
                FROM mtg.MeetingNotifications WHERE CreatedUtc >= DATEADD(DAY, -@days, SYSUTCDATETIME()) GROUP BY [Type] ORDER BY sent DESC
                """, new { days = Math.Clamp(days ?? 7, 1, 90) }));
        }).RequireAnyPermission("analytics.view", "academic.manage");

        // ---- Chat: report and moderation (group conversations only) --------------------------------------------------
        g.MapPost("/chat/messages/{id:guid}/report", async (Guid id, ReportInput i, Db db, ChatPush push, IClock clock, HttpContext ctx) =>
        {
            var reason = string.IsNullOrWhiteSpace(i.Reason) ? null : i.Reason.Trim()[..Math.Min(500, i.Reason.Trim().Length)];
            if (reason is null) return Problems.Create(400, "VALIDATION", "Say why you are reporting this message.");
            using var c = await db.OpenAsync();
            var user = ctx.User.UserId();
            var msg = await c.QuerySingleOrDefaultAsync<(long MessageId, string Type, long? SenderUserId)>("""
                SELECT m.MessageId, cv.[Type], m.SenderUserId FROM chat.TRN_ChatMessage m JOIN chat.TRN_ChatConversation cv ON cv.ConversationId = m.ConversationId AND cv.IsActive = 1
                JOIN chat.TRN_ChatConversationParticipant p ON p.ConversationId = m.ConversationId AND p.UserId = @user AND p.LeftUtc IS NULL
                WHERE m.PublicId = @id AND m.MessageId > p.VisibleFromMessageId AND m.DeletedUtc IS NULL AND m.Kind IN ('TEXT', 'FILE')
                """, new { id, user });
            if (msg.MessageId == 0) return Db_.NotFound("Message");
            if (msg.Type != "GROUP") return Db_.Conflict("Private one-to-one chats are not shown to moderators. Block or mute the person instead, or tell the College Admin directly.");
            if (msg.SenderUserId == user) return Db_.Conflict("You cannot report your own message.");
            try
            {
                await c.ExecuteAsync("INSERT chat.TRN_ChatMessageReport (MessageId, ReportedByUserId, Reason) VALUES (@MessageId, @user, @reason)", new { msg.MessageId, user, reason });
            }
            catch (Microsoft.Data.SqlClient.SqlException e) when (e.IsUniqueViolation()) { return Db_.Conflict("You already reported this message."); }
            await Audit.WriteAsync(c, "USER", user, "CHAT_MESSAGE_REPORTED", "ChatMessage", id.ToString(), "Group message reported", ClientInfo.From(ctx).Ip);
            await Acad.NotifyAsync(c, push, clock, await Acad.UsersWithPermissionAsync(c, "chat.moderate"), "MODERATION", "A chat message was reported", null, "/academic/moderation", exceptUserId: user);
            return Results.NoContent();
        }).RequireSession();
        g.MapGet("/moderation/reports", async (string? status, Db db) =>
        {
            using var c = await db.OpenAsync();
            return Results.Ok(await c.QueryAsync("""
                SELECT TOP (200) r.ReportId AS id, r.Reason AS reason, r.Status AS status, r.CreatedUtc AS createdUtc, cv.[Name] AS conversationName,
                       m.Body AS body, m.Kind AS kind, m.CreatedUtc AS messageUtc, m.DeletedUtc AS deletedUtc, se.DisplayName AS senderName, re.DisplayName AS reportedBy,
                       (SELECT COUNT(*) FROM chat.TRN_ChatMessageReport r2 WHERE r2.MessageId = r.MessageId) AS reportCount
                FROM chat.TRN_ChatMessageReport r JOIN chat.TRN_ChatMessage m ON m.MessageId = r.MessageId JOIN chat.TRN_ChatConversation cv ON cv.ConversationId = m.ConversationId
                LEFT JOIN auth.Users su ON su.UserId = m.SenderUserId LEFT JOIN org.Employees se ON se.EmployeeId = su.EmployeeId
                JOIN auth.Users ru ON ru.UserId = r.ReportedByUserId LEFT JOIN org.Employees re ON re.EmployeeId = ru.EmployeeId
                WHERE cv.[Type] = 'GROUP' AND (@status IS NULL OR r.Status = @status)
                ORDER BY CASE r.Status WHEN 'OPEN' THEN 0 ELSE 1 END, r.CreatedUtc DESC
                """, new { status = string.IsNullOrWhiteSpace(status) ? null : status }));
        }).RequirePermission("chat.moderate");
        g.MapPost("/moderation/reports/{id:int}/{action:regex(^(hide|dismiss)$)}", async (int id, string action, Db db, ChatPush push, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var user = ctx.User.UserId();
            var r = await c.QuerySingleOrDefaultAsync<(long MessageId, long ConversationId, Guid MessagePublicId)>("""
                SELECT m.MessageId, m.ConversationId, m.PublicId AS MessagePublicId FROM chat.TRN_ChatMessageReport r JOIN chat.TRN_ChatMessage m ON m.MessageId = r.MessageId
                JOIN chat.TRN_ChatConversation cv ON cv.ConversationId = m.ConversationId AND cv.[Type] = 'GROUP' WHERE r.ReportId = @id
                """, new { id });
            if (r.MessageId == 0) return Db_.NotFound("Report");
            using (var tx = c.BeginTransaction())
            {
                var status = action == "hide" ? "HIDDEN" : "DISMISSED";
                await c.ExecuteAsync("UPDATE chat.TRN_ChatMessageReport SET Status = @status, ReviewedByUserId = @user, ReviewedUtc = SYSUTCDATETIME() WHERE MessageId = @MessageId AND Status = 'OPEN'",
                    new { status, user, r.MessageId }, tx);
                if (action == "hide")
                    await c.ExecuteAsync("UPDATE chat.TRN_ChatMessage SET Body = NULL, DeletedUtc = SYSUTCDATETIME(), DeletedByUserId = @user WHERE MessageId = @MessageId AND DeletedUtc IS NULL",
                        new { user, r.MessageId }, tx);
                await Audit.WriteAsync(c, "USER", user, action == "hide" ? "CHAT_MESSAGE_HIDDEN" : "CHAT_REPORT_DISMISSED", "ChatMessage", r.MessagePublicId.ToString(),
                    action == "hide" ? "Reported message hidden by a moderator" : "Report dismissed", ClientInfo.From(ctx).Ip, tx, privileged: true);
                tx.Commit();
            }
            if (action == "hide")
                await push.ToUsersAsync(await ChatAccess.MemberUserIdsAsync(c, r.ConversationId), "message.updated", await ChatEndpoints.LoadMessageAsync(c, r.MessageId));
            return Results.NoContent();
        }).RequirePermission("chat.moderate");

        // ---- Optional assistant (local Ollama, read-only context) ----------------------------------------------------
        g.MapGet("/assistant/status", async (IConfiguration cfg, IHttpClientFactory http) => Results.Ok(await AssistantStatusAsync(cfg, http))).RequireSession();
        g.MapPost("/assistant/ask", (AskInput i, Db db, IConfiguration cfg, IHttpClientFactory http, IClock clock, HttpContext ctx) => AskAsync(i, db, cfg, http, clock, ctx))
            .RequirePermission("assistant.use");

        return g;
    }

    /// <summary>Visibility of resource files for the caller (parameters @user, @emp, @dept, @manage).</summary>
    const string VisibleSql = """
        @manage = 1 OR f.Visibility = 'ALL' OR (f.Visibility = 'DEPARTMENT' AND f.DepartmentId = @dept)
        OR (f.Visibility = 'DIVISION' AND (EXISTS (SELECT 1 FROM acad.Students st WHERE st.EmployeeId = @emp AND st.DivisionId = f.DivisionId AND st.IsActive = 1)
                                        OR EXISTS (SELECT 1 FROM acad.SubjectAssignments a WHERE a.EmployeeId = @emp AND a.DivisionId = f.DivisionId)))
        """;

    internal static string Root(ChatOptions o) => Path.GetFullPath(Path.Combine(o.ResolvedStorageRoot(), "..", "academic"));

    /// <summary>Stores an upload under the academic storage root after checking extension, size and content signature.</summary>
    internal static async Task<(string? StoredName, string? ContentType, long Size, string? Error)> StoreAsync(IFormFile file, ChatOptions o, long maxBytes, bool imagesOnly, CancellationToken ct)
    {
        var ext = Path.GetExtension(file.FileName);
        if (!AllowedFiles.TryGetValue(ext, out var kind) || (imagesOnly && kind.Signature is not ("PNG" or "JPEG" or "WEBP")))
            return (null, null, 0, imagesOnly ? "Attach a PNG, JPEG or WebP photo." : "This file type is not allowed. Use PDF, Office (docx/xlsx/pptx), images, text, CSV or ZIP.");
        if (file.Length == 0 || file.Length > maxBytes) return (null, null, 0, $"The file must be smaller than {maxBytes / 1024 / 1024} MB.");
        var root = Root(o);
        var now = DateTime.UtcNow;
        var key = $"{now:yyyy}/{now:MM}/{Convert.ToHexString(RandomNumberGenerator.GetBytes(16)).ToLowerInvariant()}";
        var full = ChatFileEndpoints.Resolve(root, key);
        Directory.CreateDirectory(Path.GetDirectoryName(full)!);
        await using (var output = new FileStream(full, FileMode.CreateNew, FileAccess.Write, FileShare.None, 81920, useAsync: true))
            await file.CopyToAsync(output, ct);
        if (FileInspector.Check(full, kind.Signature) is { } problem)
        {
            try { File.Delete(full); } catch (IOException) { }
            return (null, null, 0, problem);
        }
        return (key, kind.ContentType, file.Length, null);
    }

    internal static string CleanName(string name)
    {
        var n = Path.GetFileName(name).Replace("\"", "").Trim();
        n = new string(n.Where(ch => !char.IsControl(ch)).ToArray());
        return n.Length == 0 ? "file" : n.Length > 200 ? n[^200..] : n;
    }

    static async Task<IResult> CreateTicket(HttpRequest req, Db db, ChatPush push, IClock clock, IOptions<ChatOptions> o, HttpContext ctx)
    {
        if (!req.HasFormContentType) return Problems.Create(400, "VALIDATION", "Send the ticket as a form.");
        var form = await req.ReadFormAsync(ctx.RequestAborted);
        var v = new Validator();
        var category = form["category"].ToString().Trim().ToUpperInvariant();
        var priority = form["priority"].ToString().Trim().ToUpperInvariant();
        if (category is not ("AC" or "FAN" or "PROJECTOR" or "SMART_BOARD" or "COMPUTER" or "FURNITURE" or "NETWORK" or "ELECTRICAL" or "OTHER")) v.Add("category", "Choose the problem category.");
        if (priority is not ("LOW" or "MEDIUM" or "HIGH")) v.Add("priority", "Choose the priority.");
        var description = v.Required("description", form["description"].ToString(), 1000, "Description");
        if (!int.TryParse(form["roomId"], out var roomId)) v.Add("roomId", "Choose the room.");
        if (!v.IsValid) return v.Problem();
        using var c = await db.OpenAsync();
        var me = await Acad.MeAsync(c, ctx);
        if (me is null) return Acad.NotLinked();
        var room = await c.QuerySingleOrDefaultAsync<string?>("SELECT Code FROM acad.Rooms WHERE RoomId = @roomId", new { roomId });
        if (room is null) return Db_.NotFound("Room");
        string? photoName = null, photoStored = null;
        if (form.Files.GetFile("photo") is { } photo)
        {
            var stored = await StoreAsync(photo, o.Value, MaxPhotoBytes, imagesOnly: true, ctx.RequestAborted);
            if (stored.Error is not null) return Problems.Create(400, "VALIDATION", stored.Error);
            (photoName, photoStored) = (CleanName(photo.FileName), stored.StoredName);
        }
        var code = $"MT-{clock.UtcNow:yyMMdd}-{Convert.ToHexString(RandomNumberGenerator.GetBytes(2))}";
        using (var tx = c.BeginTransaction())
        {
            var id = await c.QuerySingleAsync<int>("""
                INSERT acad.MaintenanceTickets (Code, RoomId, Category, Priority, Description, PhotoFileName, PhotoStoredName, ReportedByEmployeeId) OUTPUT inserted.TicketId
                VALUES (@code, @roomId, @category, @priority, @description, @photoName, @photoStored, @emp)
                """, new { code, roomId, category, priority, description, photoName, photoStored, emp = me.EmployeeId }, tx);
            await c.ExecuteAsync("INSERT acad.MaintenanceTicketHistory (TicketId, Status, Remarks, ByEmployeeId) VALUES (@id, 'OPEN', N'Reported', @emp)", new { id, emp = me.EmployeeId }, tx);
            await Audit.WriteAsync(c, "USER", me.UserId, "MAINTENANCE_REPORTED", "MaintenanceTicket", code, $"{category} problem reported in {room}", ClientInfo.From(ctx).Ip, tx);
            tx.Commit();
        }
        await Acad.NotifyAsync(c, push, clock, await Acad.UsersWithPermissionAsync(c, "maintenance.manage"), "MAINTENANCE", $"New {priority.ToLowerInvariant()} priority ticket {code} in {room}",
            description, "/academic/maintenance", urgent: priority == "HIGH", exceptUserId: me.UserId);
        return Results.Json(new { code }, statusCode: 201);
    }

    static async Task<IResult> UploadResource(HttpRequest req, Db db, IOptions<ChatOptions> o, HttpContext ctx)
    {
        if (!req.HasFormContentType) return Problems.Create(400, "VALIDATION", "Choose a file.");
        var form = await req.ReadFormAsync(ctx.RequestAborted);
        if (form.Files.GetFile("file") is not { } file) return Problems.Create(400, "VALIDATION", "Choose a file.");
        if (!int.TryParse(form["folderId"], out var folderId)) return Problems.Create(400, "VALIDATION", "Choose the folder.");
        var visibility = form["visibility"].ToString().Trim().ToUpperInvariant();
        if (visibility is not ("ALL" or "DEPARTMENT" or "DIVISION")) visibility = "ALL";
        int? divisionId = int.TryParse(form["divisionId"], out var dv) ? dv : null;
        if (visibility == "DIVISION" && divisionId is null) return Problems.Create(400, "VALIDATION", "Choose the class that may see the file.");
        using var c = await db.OpenAsync();
        var me = await Acad.MeAsync(c, ctx);
        if (await c.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM acad.ResourceFolders WHERE FolderId = @folderId", new { folderId }) == 0) return Db_.NotFound("Folder");
        var stored = await StoreAsync(file, o.Value, MaxResourceBytes, imagesOnly: false, ctx.RequestAborted);
        if (stored.Error is not null) return Problems.Create(400, "VALIDATION", stored.Error);
        var id = await c.QuerySingleAsync<Guid>("""
            INSERT acad.ResourceFiles (FolderId, FileName, StoredName, ContentType, SizeBytes, Visibility, DepartmentId, DivisionId, UploadedByUserId) OUTPUT inserted.PublicId
            VALUES (@folderId, @name, @StoredName, @ContentType, @Size, @visibility, @dept, @divisionId, @user)
            """, new { folderId, name = CleanName(file.FileName), stored.StoredName, stored.ContentType, stored.Size, visibility,
                dept = visibility == "DEPARTMENT" ? me?.DepartmentId : null, divisionId = visibility == "DIVISION" ? divisionId : null, user = ctx.User.UserId() });
        await Audit.WriteAsync(c, "USER", ctx.User.UserId(), "RESOURCE_FILE_UPLOADED", "ResourceFile", id.ToString(), $"File uploaded ({visibility})", ClientInfo.From(ctx).Ip);
        return Results.Json(new { id }, statusCode: 201);
    }

    static async Task<IResult> SaveNotice(Guid? id, NoticeInput i, Db db, ChatPush push, IClock clock, HttpContext ctx)
    {
        var v = new Validator();
        var category = (i.Category ?? "COLLEGE").Trim().ToUpperInvariant();
        if (category is not ("COLLEGE" or "DEPARTMENT" or "EXAM" or "TIMETABLE" or "EMERGENCY" or "EVENT")) v.Add("category", "Unknown category.");
        var title = v.Required("title", i.Title, 200, "Title");
        var body = v.Required("body", i.Body, 4000, "Notice");
        DateTime? expires = null;
        if (!string.IsNullOrWhiteSpace(i.ExpiresDate))
        {
            var d = Acad.ParseDate(i.ExpiresDate);
            if (d is null) v.Add("expiresDate", "Enter the date as yyyy-mm-dd."); else expires = Acad.LocalToUtc(d.Value.AddDays(1), TimeSpan.Zero);
        }
        if (!v.IsValid) return v.Problem();
        using var c = await db.OpenAsync();
        long? dept = null;
        if (!string.IsNullOrWhiteSpace(i.DepartmentCode))
        {
            dept = await c.QuerySingleOrDefaultAsync<long?>("SELECT DepartmentId FROM org.Departments WHERE Code = @code", new { code = i.DepartmentCode.Trim().ToUpperInvariant() });
            if (dept is null) return Problems.Create(400, "VALIDATION", "Department not found.");
        }
        var user = ctx.User.UserId();
        Guid publicId;
        if (id is null)
            publicId = await c.QuerySingleAsync<Guid>("""
                INSERT acad.Notices (Category, Title, Body, DepartmentId, PublishedByUserId, ExpiresUtc) OUTPUT inserted.PublicId VALUES (@category, @title, @body, @dept, @user, @expires)
                """, new { category, title, body, dept, user, expires });
        else
        {
            if (await c.ExecuteAsync("UPDATE acad.Notices SET Category = @category, Title = @title, Body = @body, DepartmentId = @dept, ExpiresUtc = @expires, ModifiedUtc = SYSUTCDATETIME() WHERE PublicId = @id",
                new { category, title, body, dept, expires, id }) == 0) return Db_.NotFound("Notice");
            publicId = id.Value;
        }
        await Audit.WriteAsync(c, "USER", user, id is null ? "NOTICE_PUBLISHED" : "NOTICE_UPDATED", "Notice", publicId.ToString(), $"{category}: {title}", ClientInfo.From(ctx).Ip);
        if (id is null)
        {
            var recipients = await c.QueryAsync<long>("""
                SELECT u.UserId FROM auth.Users u JOIN org.Employees e ON e.EmployeeId = u.EmployeeId AND e.IsActive = 1 WHERE u.IsActive = 1 AND (@dept IS NULL OR e.DepartmentId = @dept)
                """, new { dept });
            await Acad.NotifyAsync(c, push, clock, recipients, "NOTICE", $"{(category == "EMERGENCY" ? "EMERGENCY: " : "Notice: ")}{title}", body!.Length > 200 ? body[..200] : body,
                "/notices", urgent: category == "EMERGENCY", exceptUserId: user);
        }
        return id is null ? Results.Json(new { id = publicId }, statusCode: 201) : Results.NoContent();
    }

    // ---- Exams ---------------------------------------------------------------------------------------------------------
    static async Task<IResult> CreateExam(ExamInput i, Db db, HttpContext ctx)
    {
        var v = new Validator();
        var name = v.Required("name", i.Name, 200, "Name");
        var kind = (i.Kind ?? "EXAM").Trim().ToUpperInvariant();
        if (kind is not ("EXAM" or "SEMINAR" or "WORKSHOP" or "EVENT")) v.Add("kind", "Unknown kind.");
        var d = Acad.ParseDate(i.Date); var s = Acad.ParseTime(i.StartTime); var e = Acad.ParseTime(i.EndTime);
        if (d is null) v.Add("date", "Choose the date.");
        if (s is null || e is null || e <= s) v.Add("endTime", "Choose a start time before the end time.");
        var divisions = (i.DivisionIds ?? []).Distinct().ToArray();
        var rooms = (i.RoomIds ?? []).Distinct().ToArray();
        if (divisions.Length == 0) v.Add("divisionIds", "Choose at least one class.");
        if (rooms.Length == 0) v.Add("roomIds", "Choose at least one room.");
        if (!v.IsValid) return v.Problem();
        using var c = await db.OpenAsync();
        var busy = await c.QueryAsync<string>("""
            SELECT DISTINCT r.Code FROM acad.Rooms r WHERE r.RoomId IN @rooms AND (r.Status <> 'ACTIVE'
              OR EXISTS (SELECT 1 FROM acad.RoomBookings b WHERE b.RoomId = r.RoomId AND b.BookingDate = @d AND b.Status IN ('PENDING', 'APPROVED') AND b.StartTime < @e AND b.EndTime > @s)
              OR EXISTS (SELECT 1 FROM acad.ExamRooms er JOIN acad.Exams x ON x.ExamId = er.ExamId AND x.Status <> 'CANCELLED'
                         WHERE er.RoomId = r.RoomId AND x.ExamDate = @d AND x.StartTime < @e AND x.EndTime > @s))
            """, new { rooms, d, s, e });
        if (busy.Any()) return Db_.Conflict("These rooms are not free at that time: " + string.Join(", ", busy));
        using var tx = c.BeginTransaction();
        var id = await c.QuerySingleAsync<int>("""
            INSERT acad.Exams (Name, Kind, ExamDate, StartTime, EndTime, CreatedByUserId) OUTPUT inserted.ExamId VALUES (@name, @kind, @d, @s, @e, @user)
            """, new { name, kind, d, s, e, user = ctx.User.UserId() }, tx);
        await c.ExecuteAsync("INSERT acad.ExamDivisions (ExamId, DivisionId) SELECT @id, DivisionId FROM acad.Divisions WHERE DivisionId IN @divisions", new { id, divisions }, tx);
        await c.ExecuteAsync("INSERT acad.ExamRooms (ExamId, RoomId) SELECT @id, RoomId FROM acad.Rooms WHERE RoomId IN @rooms", new { id, rooms }, tx);
        await Audit.WriteAsync(c, "USER", ctx.User.UserId(), "EXAM_CREATED", "Exam", id.ToString(), $"{kind} {name} on {d:yyyy-MM-dd}", ClientInfo.From(ctx).Ip, tx, newValues: i);
        tx.Commit();
        return Results.Json(new { id }, statusCode: 201);
    }

    static async Task<IResult> ExamDetail(int id, Db db)
    {
        using var c = await db.OpenAsync();
        var exam = await c.QuerySingleOrDefaultAsync("""
            SELECT ExamId AS id, Name AS name, Kind AS kind, CONVERT(char(10), ExamDate, 23) AS date, CONVERT(char(5), StartTime, 108) AS startTime,
                   CONVERT(char(5), EndTime, 108) AS endTime, Status AS status FROM acad.Exams WHERE ExamId = @id
            """, new { id });
        if (exam is null) return Db_.NotFound("Exam");
        var divisions = await c.QueryAsync($"""
            SELECT d.DivisionId AS id, {Acad.DivisionLabelSql} AS label, (SELECT COUNT(*) FROM acad.Students s WHERE s.DivisionId = d.DivisionId AND s.IsActive = 1) AS students
            FROM acad.ExamDivisions x JOIN acad.Divisions d ON d.DivisionId = x.DivisionId JOIN acad.Courses co ON co.CourseId = d.CourseId WHERE x.ExamId = @id
            """, new { id });
        var rooms = await c.QueryAsync("""
            SELECT er.ExamRoomId AS id, r.Code AS roomCode, r.Capacity AS capacity, er.SeatsUsed AS seatsUsed, e.DisplayName AS invigilator
            FROM acad.ExamRooms er JOIN acad.Rooms r ON r.RoomId = er.RoomId LEFT JOIN org.Employees e ON e.EmployeeId = er.InvigilatorEmployeeId WHERE er.ExamId = @id ORDER BY r.Code
            """, new { id });
        var seats = await c.QueryAsync($"""
            SELECT s.ExamRoomId AS examRoomId, s.RowNo AS rowNo, s.ColNo AS colNo, st.RollNo AS rollNo, e.DisplayName AS name, {Acad.DivisionLabelSql} AS division
            FROM acad.ExamSeats s JOIN acad.ExamRooms er ON er.ExamRoomId = s.ExamRoomId AND er.ExamId = @id JOIN acad.Students st ON st.StudentId = s.StudentId
            JOIN org.Employees e ON e.EmployeeId = st.EmployeeId JOIN acad.Divisions d ON d.DivisionId = st.DivisionId JOIN acad.Courses co ON co.CourseId = d.CourseId
            ORDER BY s.ExamRoomId, s.RowNo, s.ColNo
            """, new { id });
        return Results.Ok(new { exam, divisions, rooms, seats });
    }

    /// <summary>
    /// Seats students so neighbours come from different classes where possible: students of each class are queued by roll number,
    /// then dealt round-robin across classes and laid out row by row (columns = ceil(sqrt(capacity))). Invigilators: staff
    /// without a timetable lecture overlapping the exam that day and not invigilating another overlapping exam, fewest duties first.
    /// </summary>
    static async Task<IResult> Seat(int id, Db db, HttpContext ctx)
    {
        using var c = await db.OpenAsync();
        var exam = await c.QuerySingleOrDefaultAsync<(string Status, DateTime Date, TimeSpan Start, TimeSpan End)>(
            "SELECT Status, ExamDate AS Date, StartTime AS Start, EndTime AS [End] FROM acad.Exams WHERE ExamId = @id", new { id });
        if (exam.Status is null) return Db_.NotFound("Exam");
        if (exam.Status != "DRAFT") return Db_.Conflict("Seating can be changed only while the exam is a draft.");
        var students = (await c.QueryAsync<(int StudentId, int DivisionId)>("""
            SELECT s.StudentId, s.DivisionId FROM acad.ExamDivisions x JOIN acad.Students s ON s.DivisionId = x.DivisionId AND s.IsActive = 1
            WHERE x.ExamId = @id ORDER BY s.DivisionId, TRY_CAST(s.RollNo AS INT), s.RollNo
            """, new { id })).ToList();
        var rooms = (await c.QueryAsync<(int ExamRoomId, int Capacity)>(
            "SELECT er.ExamRoomId, r.Capacity FROM acad.ExamRooms er JOIN acad.Rooms r ON r.RoomId = er.RoomId WHERE er.ExamId = @id ORDER BY r.Capacity DESC", new { id })).ToList();
        if (rooms.Sum(r => r.Capacity) < students.Count) return Db_.Conflict($"The rooms seat {rooms.Sum(r => r.Capacity)} but {students.Count} students sit the exam. Add a room.");
        var queues = students.GroupBy(s => s.DivisionId).Select(g => new Queue<int>(g.Select(x => x.StudentId))).ToList();
        var order = new List<int>();
        while (queues.Any(q => q.Count > 0))
            foreach (var q in queues.Where(q => q.Count > 0)) order.Add(q.Dequeue());
        var dow = Acad.Dow(exam.Date);
        var invigilators = (await c.QueryAsync<long>("""
            SELECT e.EmployeeId FROM org.Employees e
            WHERE e.IsActive = 1 AND e.PersonType = 'STAFF' AND EXISTS (SELECT 1 FROM acad.SubjectAssignments a WHERE a.EmployeeId = e.EmployeeId)
              AND NOT EXISTS (SELECT 1 FROM acad.TimetableEntries x JOIN acad.Timetables t ON t.TimetableId = x.TimetableId AND t.Status = 'PUBLISHED'
                              JOIN acad.Terms tm ON tm.TermId = t.TermId AND @d BETWEEN tm.StartDate AND tm.EndDate JOIN acad.TimeSlots ts ON ts.TimeSlotId = x.TimeSlotId
                              WHERE x.EmployeeId = e.EmployeeId AND x.DayOfWeek = @dow AND ts.StartTime < @e AND ts.EndTime > @s)
              AND NOT EXISTS (SELECT 1 FROM acad.ExamRooms er JOIN acad.Exams x ON x.ExamId = er.ExamId AND x.Status <> 'CANCELLED' AND x.ExamId <> @id
                              WHERE er.InvigilatorEmployeeId = e.EmployeeId AND x.ExamDate = @d AND x.StartTime < @e AND x.EndTime > @s)
            ORDER BY (SELECT COUNT(*) FROM acad.ExamRooms er2 WHERE er2.InvigilatorEmployeeId = e.EmployeeId), e.DisplayName
            """, new { id, d = exam.Date, dow, s = exam.Start, e = exam.End })).ToList();
        using var tx = c.BeginTransaction();
        await c.ExecuteAsync("DELETE s FROM acad.ExamSeats s JOIN acad.ExamRooms er ON er.ExamRoomId = s.ExamRoomId WHERE er.ExamId = @id", new { id }, tx);
        var next = 0;
        var noInvigilator = 0;
        for (var ri = 0; ri < rooms.Count; ri++)
        {
            var room = rooms[ri];
            var cols = (int)Math.Ceiling(Math.Sqrt(room.Capacity));
            var take = Math.Min(room.Capacity, order.Count - next);
            var seats = Enumerable.Range(0, take).Select(k => new { room.ExamRoomId, StudentId = order[next + k], RowNo = k / cols + 1, ColNo = k % cols + 1 }).ToList();
            next += take;
            await c.ExecuteAsync("INSERT acad.ExamSeats (ExamRoomId, StudentId, RowNo, ColNo) VALUES (@ExamRoomId, @StudentId, @RowNo, @ColNo)", seats, tx);
            long? inv = take > 0 && ri < invigilators.Count ? invigilators[ri] : null;
            if (take > 0 && inv is null) noInvigilator++;
            await c.ExecuteAsync("UPDATE acad.ExamRooms SET SeatsUsed = @take, InvigilatorEmployeeId = @inv WHERE ExamRoomId = @ExamRoomId", new { take, inv, room.ExamRoomId }, tx);
        }
        await Audit.WriteAsync(c, "USER", ctx.User.UserId(), "EXAM_SEATING_GENERATED", "Exam", id.ToString(), $"{order.Count} students seated", ClientInfo.From(ctx).Ip, tx);
        tx.Commit();
        return Results.Ok(new { seated = order.Count, roomsUsed = rooms.Count(r => r.Capacity > 0), roomsWithoutInvigilator = noInvigilator });
    }

    static async Task<IResult> ExamAction(int id, string action, Db db, ChatPush push, IClock clock, HttpContext ctx)
    {
        using var c = await db.OpenAsync();
        var exam = await c.QuerySingleOrDefaultAsync<(string Status, string Name, DateTime Date, TimeSpan Start, TimeSpan End)>(
            "SELECT Status, Name, ExamDate AS Date, StartTime AS Start, EndTime AS [End] FROM acad.Exams WHERE ExamId = @id", new { id });
        if (exam.Status is null) return Db_.NotFound("Exam");
        var me = await Acad.MeAsync(c, ctx);
        using (var tx = c.BeginTransaction())
        {
            if (action == "publish")
            {
                if (exam.Status != "DRAFT") return Db_.Conflict("Only a draft can be published.");
                if (await c.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM acad.ExamSeats s JOIN acad.ExamRooms er ON er.ExamRoomId = s.ExamRoomId WHERE er.ExamId = @id", new { id }, tx) == 0)
                    return Db_.Conflict("Generate the seating first.");
                await c.ExecuteAsync("UPDATE acad.Exams SET Status = 'PUBLISHED', PublishedUtc = SYSUTCDATETIME() WHERE ExamId = @id", new { id }, tx);
                // Block the rooms in the booking calendar so nobody books them for the exam slot.
                if (me is not null)
                    await c.ExecuteAsync("""
                        INSERT acad.RoomBookings (RoomId, BookingDate, StartTime, EndTime, Purpose, BookedByEmployeeId, Status, DecisionByUserId, DecisionUtc)
                        SELECT er.RoomId, @Date, @Start, @End, LEFT(CONCAT(N'Exam: ', @Name), 200), @emp, 'APPROVED', @user, SYSUTCDATETIME()
                        FROM acad.ExamRooms er WHERE er.ExamId = @id AND er.SeatsUsed > 0
                        """, new { id, exam.Date, exam.Start, exam.End, exam.Name, emp = me.EmployeeId, user = me.UserId }, tx);
            }
            else
            {
                if (exam.Status == "CANCELLED") return Results.NoContent();
                await c.ExecuteAsync("UPDATE acad.Exams SET Status = 'CANCELLED' WHERE ExamId = @id", new { id }, tx);
                await c.ExecuteAsync("""
                    UPDATE acad.RoomBookings SET Status = 'CANCELLED' WHERE BookingDate = @Date AND StartTime = @Start AND Purpose = LEFT(CONCAT(N'Exam: ', @Name), 200) AND Status = 'APPROVED'
                    """, new { exam.Date, exam.Start, exam.Name }, tx);
            }
            await Audit.WriteAsync(c, "USER", ctx.User.UserId(), action == "publish" ? "EXAM_PUBLISHED" : "EXAM_CANCELLED", "Exam", id.ToString(), $"{exam.Name} {action}", ClientInfo.From(ctx).Ip, tx);
            tx.Commit();
        }
        var people = (await c.QueryAsync<long>("""
            SELECT u.UserId FROM acad.ExamSeats s JOIN acad.ExamRooms er ON er.ExamRoomId = s.ExamRoomId AND er.ExamId = @id JOIN acad.Students st ON st.StudentId = s.StudentId
            JOIN auth.Users u ON u.EmployeeId = st.EmployeeId AND u.IsActive = 1
            UNION SELECT u.UserId FROM acad.ExamRooms er JOIN auth.Users u ON u.EmployeeId = er.InvigilatorEmployeeId AND u.IsActive = 1 WHERE er.ExamId = @id
            """, new { id })).ToList();
        await Acad.NotifyAsync(c, push, clock, people, "NOTICE", action == "publish" ? $"Exam published: {exam.Name} on {exam.Date:ddd dd MMM}" : $"Exam cancelled: {exam.Name}",
            action == "publish" ? "Open My Timetable to see your room and seat." : null, "/my-timetable");
        return Results.NoContent();
    }

    // ---- Analytics -----------------------------------------------------------------------------------------------------
    public sealed record WorkloadRow(string Faculty, string Department, int WeeklyLectures, int Completed, int SubstitutionsTaken);
    public sealed record RoomRow(string Room, int WeeklyUsed, double Utilisation, int Bookings);
    public sealed record StatusCount(string Status, int Count);
    public sealed record Analytics(string From, string To, int Planned, int Completed, int Cancelled, int Rescheduled, int NotMarked, double CompletionRate, double RoomUtilisation,
        int OnlineClasses, int MaintenanceOpen, int MaintenanceResolved, double? AvgResolutionHours, List<WorkloadRow> Workload, List<RoomRow> Rooms,
        List<StatusCount> Substitutions, List<StatusCount> Bookings, List<object> Daily);

    static async Task<Analytics> AnalyticsAsync(IDbConnection c, string? from, string? to, IClock clock)
    {
        var t = Acad.ParseDate(to) ?? Acad.TodayLocal(clock);
        var f = Acad.ParseDate(from) ?? t.AddDays(-29);
        if (f > t) (f, t) = (t, f);
        if ((t - f).TotalDays > 366) f = t.AddDays(-366);
        var entries = (await c.QueryAsync<(DateTime TermStart, DateTime TermEnd, int DayOfWeek, int DivisionId, long DepartmentId)>("""
            SELECT tm.StartDate AS TermStart, tm.EndDate AS TermEnd, CAST(e.DayOfWeek AS INT) AS DayOfWeek, t.DivisionId, co.DepartmentId
            FROM acad.TimetableEntries e JOIN acad.Timetables t ON t.TimetableId = e.TimetableId AND t.Status = 'PUBLISHED'
            JOIN acad.Terms tm ON tm.TermId = t.TermId JOIN acad.Divisions d ON d.DivisionId = t.DivisionId JOIN acad.Courses co ON co.CourseId = d.CourseId
            WHERE tm.EndDate >= @f AND tm.StartDate <= @t
            """, new { f, t })).ToList();
        var holidays = (await c.QueryAsync<(DateTime Date, long? DepartmentId)>("SELECT HolidayDate AS Date, DepartmentId FROM acad.Holidays WHERE HolidayDate BETWEEN @f AND @t", new { f, t })).ToList();
        var logs = (await c.QueryAsync<(DateTime Date, string Status)>("SELECT LectureDate AS Date, Status FROM acad.LectureLog WHERE LectureDate BETWEEN @f AND @t", new { f, t })).ToList();
        var daily = new List<object>();
        var planned = 0;
        for (var d = f; d <= t; d = d.AddDays(1))
        {
            var dow = Acad.Dow(d);
            var n = entries.Count(e => e.DayOfWeek == dow && d >= e.TermStart && d <= e.TermEnd && !holidays.Any(h => h.Date == d && (h.DepartmentId is null || h.DepartmentId == e.DepartmentId)));
            planned += n;
            daily.Add(new { date = d.ToString("yyyy-MM-dd"), planned = n, completed = logs.Count(l => l.Date == d && l.Status == "COMPLETED"), cancelled = logs.Count(l => l.Date == d && l.Status == "CANCELLED") });
        }
        var completed = logs.Count(l => l.Status == "COMPLETED");
        var cancelled = logs.Count(l => l.Status == "CANCELLED");
        var rescheduled = logs.Count(l => l.Status == "RESCHEDULED");
        var workload = (await c.QueryAsync<WorkloadRow>("""
            SELECT e.DisplayName AS Faculty, dp.Name AS Department,
                   (SELECT COUNT(*) FROM acad.TimetableEntries x JOIN acad.Timetables t ON t.TimetableId = x.TimetableId AND t.Status = 'PUBLISHED'
                      JOIN acad.Terms tm ON tm.TermId = t.TermId AND tm.IsCurrent = 1 WHERE x.EmployeeId = e.EmployeeId) AS WeeklyLectures,
                   (SELECT COUNT(*) FROM acad.LectureLog l WHERE l.EmployeeId = e.EmployeeId AND l.Status = 'COMPLETED' AND l.LectureDate BETWEEN @f AND @t) AS Completed,
                   (SELECT COUNT(*) FROM acad.Substitutions s WHERE s.SubstituteEmployeeId = e.EmployeeId AND s.Status = 'APPROVED' AND s.LectureDate BETWEEN @f AND @t) AS SubstitutionsTaken
            FROM org.Employees e JOIN org.Departments dp ON dp.DepartmentId = e.DepartmentId
            WHERE e.IsActive = 1 AND e.PersonType = 'STAFF' AND EXISTS (SELECT 1 FROM acad.SubjectAssignments a WHERE a.EmployeeId = e.EmployeeId)
            ORDER BY WeeklyLectures DESC, e.DisplayName
            """, new { f, t })).ToList();
        var periodsPerWeek = await c.ExecuteScalarAsync<int>("SELECT (SELECT COUNT(*) FROM acad.TimeSlots WHERE IsBreak = 0) * (SELECT COUNT(*) FROM acad.WorkingDays)");
        var rooms = (await c.QueryAsync<(string Room, int WeeklyUsed, int Bookings)>("""
            SELECT r.Code AS Room,
                   (SELECT COUNT(*) FROM acad.TimetableEntries x JOIN acad.Timetables t ON t.TimetableId = x.TimetableId AND t.Status = 'PUBLISHED'
                      JOIN acad.Terms tm ON tm.TermId = t.TermId AND tm.IsCurrent = 1 WHERE x.RoomId = r.RoomId) AS WeeklyUsed,
                   (SELECT COUNT(*) FROM acad.RoomBookings b WHERE b.RoomId = r.RoomId AND b.Status = 'APPROVED' AND b.BookingDate BETWEEN @f AND @t) AS Bookings
            FROM acad.Rooms r WHERE r.Status <> 'INACTIVE' ORDER BY r.Code
            """, new { f, t })).Select(r => new RoomRow(r.Room, r.WeeklyUsed, periodsPerWeek == 0 ? 0 : Math.Round(100.0 * r.WeeklyUsed / periodsPerWeek, 1), r.Bookings)).ToList();
        var subs = (await c.QueryAsync<StatusCount>("SELECT Status, COUNT(*) AS Count FROM acad.Substitutions WHERE LectureDate BETWEEN @f AND @t GROUP BY Status", new { f, t })).ToList();
        var bookings = (await c.QueryAsync<StatusCount>("SELECT Status, COUNT(*) AS Count FROM acad.RoomBookings WHERE BookingDate BETWEEN @f AND @t GROUP BY Status", new { f, t })).ToList();
        var online = await c.ExecuteScalarAsync<int>("""
            SELECT COUNT(*) FROM acad.OnlineClasses oc JOIN mtg.Meetings m ON m.MeetingId = oc.MeetingId WHERE m.ScheduledStartUtc >= @fu AND m.ScheduledStartUtc < @tu AND oc.RevokedUtc IS NULL
            """, new { fu = Acad.LocalToUtc(f, TimeSpan.Zero), tu = Acad.LocalToUtc(t.AddDays(1), TimeSpan.Zero) });
        var mt = await c.QuerySingleAsync<(int Open, int Resolved, double? AvgHours)>("""
            SELECT SUM(CASE WHEN Status IN ('OPEN', 'ASSIGNED', 'IN_PROGRESS') THEN 1 ELSE 0 END) AS [Open],
                   SUM(CASE WHEN Status IN ('RESOLVED', 'CLOSED') THEN 1 ELSE 0 END) AS Resolved,
                   AVG(CASE WHEN ResolvedUtc IS NOT NULL THEN DATEDIFF(MINUTE, CreatedUtc, ResolvedUtc) / 60.0 END) AS AvgHours
            FROM acad.MaintenanceTickets
            """);
        var roomCount = rooms.Count;
        var utilisation = roomCount == 0 || periodsPerWeek == 0 ? 0 : Math.Round(100.0 * rooms.Sum(r => r.WeeklyUsed) / (roomCount * periodsPerWeek), 1);
        var pastPlanned = planned;
        return new Analytics(f.ToString("yyyy-MM-dd"), t.ToString("yyyy-MM-dd"), planned, completed, cancelled, rescheduled, Math.Max(0, planned - completed - cancelled - rescheduled),
            pastPlanned == 0 ? 0 : Math.Round(100.0 * completed / pastPlanned, 1), utilisation, online, mt.Open, mt.Resolved, mt.AvgHours is null ? null : Math.Round(mt.AvgHours.Value, 1),
            workload, rooms, subs, bookings, daily);
    }

    internal static string CsvCell(string? s)
    {
        s ??= "";
        if (s.Length > 0 && "=+-@\t\r".Contains(s[0])) s = "'" + s; // no formula injection when opened in a spreadsheet
        return s.IndexOfAny([',', '"', '\n', '\r']) >= 0 ? "\"" + s.Replace("\"", "\"\"") + "\"" : s;
    }

    // ---- Assistant -------------------------------------------------------------------------------------------------------
    static async Task<object> AssistantStatusAsync(IConfiguration cfg, IHttpClientFactory http)
    {
        if (!cfg.GetValue("Assistant:Enabled", false)) return new { enabled = false, reason = "The AI assistant is switched off (optional feature)." };
        var url = cfg["Assistant:OllamaUrl"] ?? "http://127.0.0.1:11434";
        try
        {
            using var client = http.CreateClient();
            client.Timeout = TimeSpan.FromSeconds(2);
            var tags = await client.GetFromJsonAsync<JsonElement>($"{url.TrimEnd('/')}/api/tags");
            return new { enabled = true, model = cfg["Assistant:Model"] ?? "llama3.2", models = tags.TryGetProperty("models", out var m) ? m.GetArrayLength() : 0 };
        }
        catch (Exception) { return new { enabled = false, reason = "The local AI server (Ollama) is not running." }; }
    }

    /// <summary>
    /// Answers a question about the caller's own schedule using only facts this code reads with fixed, parameterised queries
    /// (today's lectures, upcoming exams, current notices). The model never sees other people's data and cannot run SQL.
    /// </summary>
    static async Task<IResult> AskAsync(AskInput i, Db db, IConfiguration cfg, IHttpClientFactory http, IClock clock, HttpContext ctx)
    {
        var question = string.IsNullOrWhiteSpace(i.Question) ? null : i.Question.Trim()[..Math.Min(500, i.Question.Trim().Length)];
        if (question is null) return Problems.Create(400, "VALIDATION", "Type a question.");
        if (!cfg.GetValue("Assistant:Enabled", false)) return Problems.Create(503, "ASSISTANT_OFF", "The AI assistant is switched off.");
        using var c = await db.OpenAsync();
        var me = await Acad.MeAsync(c, ctx);
        if (me is null) return Acad.NotLinked();
        var today = Acad.TodayLocal(clock);
        int? div = me.PersonType == "STUDENT" ? await c.QuerySingleOrDefaultAsync<int?>("SELECT DivisionId FROM acad.Students WHERE EmployeeId = @e", new { e = me.EmployeeId }) : null;
        var facts = new StringBuilder();
        facts.AppendLine($"Person: {me.Name} ({me.PersonType.ToLowerInvariant()}). Today is {today:dddd dd MMMM yyyy}.");
        for (var k = 0; k < 2; k++)
        {
            var day = today.AddDays(k);
            var lectures = await TimetableEndpoints.LecturesOnAsync(c, day, me.PersonType == "STUDENT" ? null : me.EmployeeId, div);
            facts.AppendLine($"Lectures on {day:dddd}:");
            foreach (var l in lectures) facts.AppendLine($"- {(string)l.startTime}-{(string)l.endTime} {(string)l.subjectName} for {(string)l.division} with {(string)l.facultyName} in {((string?)l.roomCode) ?? "online"}{((string?)l.logStatus is { } st ? $" ({st.ToLowerInvariant()})" : "")}");
        }
        foreach (var n in await c.QueryAsync<(string Title, string Category)>("SELECT TOP (5) Title, Category FROM acad.Notices WHERE ArchivedUtc IS NULL AND (ExpiresUtc IS NULL OR ExpiresUtc > SYSUTCDATETIME()) AND (DepartmentId IS NULL OR DepartmentId = @d) ORDER BY PublishedUtc DESC", new { d = me.DepartmentId }))
            facts.AppendLine($"Notice ({n.Category.ToLowerInvariant()}): {n.Title}");
        var url = (cfg["Assistant:OllamaUrl"] ?? "http://127.0.0.1:11434").TrimEnd('/');
        try
        {
            using var client = http.CreateClient();
            client.Timeout = TimeSpan.FromSeconds(60);
            var res = await client.PostAsJsonAsync($"{url}/api/chat", new
            {
                model = cfg["Assistant:Model"] ?? "llama3.2", stream = false,
                messages = new object[]
                {
                    new { role = "system", content = "You are the NMITD Smart Class assistant. Answer briefly using ONLY the facts below. If the facts do not answer the question, say so and suggest the page to open (My Timetable, Rooms, Notices). Never invent lectures, rooms or people.\n\nFACTS:\n" + facts },
                    new { role = "user", content = question },
                },
            });
            res.EnsureSuccessStatusCode();
            var json = await res.Content.ReadFromJsonAsync<JsonElement>();
            var answer = json.GetProperty("message").GetProperty("content").GetString();
            return Results.Ok(new { answer });
        }
        catch (Exception) { return Problems.Create(503, "ASSISTANT_UNAVAILABLE", "The local AI server (Ollama) did not answer. The rest of Smart Class works without it."); }
    }
}

/// <summary>Minimal .xlsx writer (Office Open XML, inline strings) so exports need no third-party spreadsheet library.</summary>
public static class Xlsx
{
    public static byte[] Write(List<(string Name, string[] Header, List<object?[]> Rows)> sheets)
    {
        using var ms = new MemoryStream();
        using (var zip = new ZipArchive(ms, ZipArchiveMode.Create, true))
        {
            void Add(string path, string xml)
            {
                using var w = new StreamWriter(zip.CreateEntry(path, CompressionLevel.Optimal).Open(), new UTF8Encoding(false));
                w.Write(xml);
            }
            var n = sheets.Count;
            Add("[Content_Types].xml", "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">"
                + "<Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/>"
                + "<Override PartName=\"/xl/workbook.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml\"/>"
                + string.Concat(Enumerable.Range(1, n).Select(k => $"<Override PartName=\"/xl/worksheets/sheet{k}.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml\"/>"))
                + "</Types>");
            Add("_rels/.rels", "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">"
                + "<Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"xl/workbook.xml\"/></Relationships>");
            Add("xl/workbook.xml", "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><workbook xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\"><sheets>"
                + string.Concat(sheets.Select((s, k) => $"<sheet name=\"{SecurityElement.Escape(s.Name.Length > 31 ? s.Name[..31] : s.Name)}\" sheetId=\"{k + 1}\" r:id=\"rId{k + 1}\"/>")) + "</sheets></workbook>");
            Add("xl/_rels/workbook.xml.rels", "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">"
                + string.Concat(Enumerable.Range(1, n).Select(k => $"<Relationship Id=\"rId{k}\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet\" Target=\"worksheets/sheet{k}.xml\"/>"))
                + "</Relationships>");
            for (var k = 0; k < n; k++)
            {
                var (_, header, rows) = sheets[k];
                var sb = new StringBuilder("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><sheetData>");
                void Row(IEnumerable<object?> cells)
                {
                    sb.Append("<row>");
                    foreach (var v in cells)
                        sb.Append(v is int or long or double or decimal
                            ? $"<c t=\"n\"><v>{Convert.ToString(v, System.Globalization.CultureInfo.InvariantCulture)}</v></c>"
                            : $"<c t=\"inlineStr\"><is><t>{SecurityElement.Escape(Convert.ToString(v, System.Globalization.CultureInfo.InvariantCulture) ?? "")}</t></is></c>");
                    sb.Append("</row>");
                }
                Row(header);
                foreach (var r in rows) Row(r);
                sb.Append("</sheetData></worksheet>");
                Add($"xl/worksheets/sheet{k + 1}.xml", sb.ToString());
            }
        }
        return ms.ToArray();
    }
}
