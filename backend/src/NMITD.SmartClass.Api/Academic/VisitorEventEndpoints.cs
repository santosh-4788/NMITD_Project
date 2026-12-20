using System.Data;
using System.Security.Cryptography;
using Dapper;
using Microsoft.Extensions.Options;
using NMITD.SmartClass.Api.Auth;
using NMITD.SmartClass.Api.Chat;
using NMITD.SmartClass.Api.Infrastructure;
using NMITD.SmartClass.Api.Security;

namespace NMITD.SmartClass.Api.Academic;

/// <summary>
/// Visitor gate pass (V039): staff pre-register their visitors (approved at once), or the gate desk registers a walk-in, which
/// the host approves from the app. The desk checks the pass in on the visit date (the host is told the visitor has arrived) and
/// out again. Only the last four characters of an ID document are stored. Passes are valid only on their visit date.
/// Events: staff request an event with venue, time, audience and budget; the HOD approves it, which books the room with the
/// same double-booking guard as room bookings. Checklist with assignees, photo gallery, and a post-event report.
/// </summary>
public static class VisitorEventEndpoints
{
    public sealed record VisitorInput(string? VisitorName, string? Mobile, string? Organisation, string? Purpose, int? PeopleCount, string? IdProofType,
        string? IdProofLast4, string? VehicleNo, string? VisitDate, string? ExpectedTime, Guid? HostEmployeeId);
    public sealed record DecisionInput(string? Comment);
    public sealed record CheckinInput(string? BadgeNo);
    public sealed record EventInput(string? Title, string? Description, string? Category, int? RoomId, string? Venue, string? Date, string? StartTime, string? EndTime,
        int? ExpectedAttendees, decimal? Budget, string? Audience);
    public sealed record CompleteInput(int? ActualAttendees, decimal? ActualSpend, string? ReportSummary);
    public sealed record TaskInput(string? Title, Guid? AssigneeEmployeeId, string? DueDate);

    const string CodeAlphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
    static readonly string[] Categories = ["CULTURAL", "TECHNICAL", "SEMINAR", "WORKSHOP", "SPORTS", "GUEST_LECTURE", "MEETING", "OTHER"];
    static readonly string[] IdTypes = ["AADHAAR", "PAN", "DRIVING_LICENCE", "PASSPORT", "VOTER_ID", "COLLEGE_ID", "OTHER"];
    const long MaxPhotoBytes = 8L * 1024 * 1024;
    const int MaxPhotosPerEvent = 100;

    public static RouteGroupBuilder MapVisitorEventEndpoints(this RouteGroupBuilder api)
    {
        var g = api.MapGroup("/acad");

        // ---- Visitors ------------------------------------------------------------------------------------------------
        g.MapPost("/visitors", CreatePass).RequireAnyPermission("visitors.invite", "visitors.desk");
        g.MapGet("/visitors", async (string? scope, string? date, Db db, IClock clock, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var me = await Acad.MeAsync(c, ctx);
            if (me is null) return Acad.NotLinked();
            var desk = scope == "desk" && ctx.User.Can("visitors.desk");
            var d = Acad.ParseDate(date) ?? Acad.TodayLocal(clock);
            return Results.Ok(await c.QueryAsync(PassSelect + "\n" + """
                WHERE (@desk = 1 AND (p.VisitDate = @d OR (p.Status = 'CHECKED_IN')))
                   OR (@desk = 0 AND (p.HostEmployeeId = @emp OR p.CreatedByUserId = @user) AND p.VisitDate >= DATEADD(DAY, -30, @today))
                ORDER BY p.VisitDate DESC, CASE p.Status WHEN 'REQUESTED' THEN 0 WHEN 'CHECKED_IN' THEN 1 WHEN 'APPROVED' THEN 2 ELSE 3 END, p.ExpectedTime, p.CreatedUtc DESC
                """, new { desk, d, emp = me.EmployeeId, user = me.UserId, today = Acad.TodayLocal(clock) }));
        }).RequireAnyPermission("visitors.invite", "visitors.desk");
        g.MapGet("/visitors/{code}", async (string code, Db db, IClock clock, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var (p, error) = await PassAsync(c, ctx, code, desk: true, host: true);
            if (error is not null) return error;
            return Results.Ok(await c.QuerySingleAsync(PassSelect + " WHERE p.PassId = @PassId", new { p!.PassId, today = Acad.TodayLocal(clock) }));
        }).RequireAnyPermission("visitors.invite", "visitors.desk");
        g.MapPost("/visitors/{code}/approve", (string code, DecisionInput i, Db db, ChatPush push, IClock clock, HttpContext ctx) => Decide(code, true, i, db, push, clock, ctx))
            .RequireAnyPermission("visitors.invite", "visitors.desk");
        g.MapPost("/visitors/{code}/reject", (string code, DecisionInput i, Db db, ChatPush push, IClock clock, HttpContext ctx) => Decide(code, false, i, db, push, clock, ctx))
            .RequireAnyPermission("visitors.invite", "visitors.desk");
        g.MapPost("/visitors/{code}/checkin", async (string code, CheckinInput i, Db db, ChatPush push, IClock clock, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var (p, error) = await PassAsync(c, ctx, code, desk: true, host: false);
            if (error is not null) return error;
            if (p!.Status != "APPROVED") return Db_.Conflict(p.Status == "REQUESTED" ? "The host has not approved this visit yet." : $"This pass is {p.Status.ToLowerInvariant().Replace('_', ' ')}.");
            if (p.VisitDate != Acad.TodayLocal(clock)) return Db_.Conflict($"This pass is for {p.VisitDate:dd MMM yyyy}, not today.");
            var badge = string.IsNullOrWhiteSpace(i.BadgeNo) ? null : i.BadgeNo.Trim()[..Math.Min(20, i.BadgeNo.Trim().Length)];
            await c.ExecuteAsync("UPDATE acad.VisitorPasses SET Status = 'CHECKED_IN', CheckInUtc = SYSUTCDATETIME(), CheckInByUserId = @user, BadgeNo = @badge WHERE PassId = @PassId AND Status = 'APPROVED'",
                new { user = ctx.User.UserId(), badge, p.PassId });
            await Audit.WriteAsync(c, "USER", ctx.User.UserId(), "VISITOR_CHECKED_IN", "VisitorPass", code, $"Visitor checked in: {p.VisitorName}", ClientInfo.From(ctx).Ip);
            await Acad.NotifyAsync(c, push, clock, await Acad.UserIdsOfEmployeesAsync(c, [p.HostEmployeeId]), "VISITOR", $"Your visitor {p.VisitorName} has arrived at the gate", p.Purpose, "/academic/visitors", urgent: true);
            return Results.NoContent();
        }).RequirePermission("visitors.desk");
        g.MapPost("/visitors/{code}/checkout", async (string code, Db db, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var (p, error) = await PassAsync(c, ctx, code, desk: true, host: false);
            if (error is not null) return error;
            if (p!.Status != "CHECKED_IN") return Db_.Conflict("The visitor is not checked in.");
            await c.ExecuteAsync("UPDATE acad.VisitorPasses SET Status = 'CHECKED_OUT', CheckOutUtc = SYSUTCDATETIME(), CheckOutByUserId = @user WHERE PassId = @PassId", new { user = ctx.User.UserId(), p.PassId });
            await Audit.WriteAsync(c, "USER", ctx.User.UserId(), "VISITOR_CHECKED_OUT", "VisitorPass", code, $"Visitor checked out: {p.VisitorName}", ClientInfo.From(ctx).Ip);
            return Results.NoContent();
        }).RequirePermission("visitors.desk");
        g.MapPost("/visitors/{code}/cancel", async (string code, Db db, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var (p, error) = await PassAsync(c, ctx, code, desk: false, host: true);
            if (error is not null) return error;
            if (p!.Status is not ("REQUESTED" or "APPROVED")) return Db_.Conflict($"This pass is {p.Status.ToLowerInvariant().Replace('_', ' ')}.");
            await c.ExecuteAsync("UPDATE acad.VisitorPasses SET Status = 'CANCELLED' WHERE PassId = @PassId", new { p.PassId });
            await Audit.WriteAsync(c, "USER", ctx.User.UserId(), "VISITOR_CANCELLED", "VisitorPass", code, $"Visitor pass cancelled: {p.VisitorName}", ClientInfo.From(ctx).Ip);
            return Results.NoContent();
        }).RequireAnyPermission("visitors.invite", "visitors.desk");

        // ---- Events --------------------------------------------------------------------------------------------------
        g.MapGet("/events", async (string? scope, string? from, string? to, Db db, IClock clock, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var me = await Acad.MeAsync(c, ctx);
            if (me is null) return Acad.NotLinked();
            var today = Acad.TodayLocal(clock);
            var f = Acad.ParseDate(from) ?? today.AddDays(-today.Day + 1);
            var t = Acad.ParseDate(to) ?? f.AddMonths(2);
            var approver = ctx.User.Can("events.approve");
            var admin = ctx.User.Can("academic.manage");
            var where = scope switch
            {
                "mine" => "ev.OrganiserEmployeeId = @emp OR ev.CreatedByUserId = @user",
                "pending" => "ev.Status = 'REQUESTED' AND @approver = 1 AND (@admin = 1 OR ev.DepartmentId = @dept)",
                _ => $"ev.EventDate BETWEEN @f AND @t AND ({VisibleSql})",
            };
            return Results.Ok(await c.QueryAsync(EventSelect + $" WHERE {where} ORDER BY ev.EventDate, ev.StartTime",
                new { emp = me.EmployeeId, user = me.UserId, dept = me.DepartmentId, approver, admin, f, t }));
        }).RequireAnyPermission("academic.view", "events.request", "events.approve");
        g.MapGet("/events/gallery", async (Db db, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var me = await Acad.MeAsync(c, ctx);
            if (me is null) return Acad.NotLinked();
            return Results.Ok(await c.QueryAsync($"""
                SELECT ev.PublicId AS id, ev.Title AS title, CONVERT(char(10), ev.EventDate, 23) AS date, ev.Category AS category,
                       (SELECT COUNT(*) FROM acad.EventPhotos ph WHERE ph.EventId = ev.EventId) AS photos,
                       (SELECT TOP (1) ph.PublicId FROM acad.EventPhotos ph WHERE ph.EventId = ev.EventId ORDER BY ph.PhotoId) AS coverId
                FROM acad.Events ev
                WHERE ev.Status IN ('APPROVED', 'COMPLETED') AND EXISTS (SELECT 1 FROM acad.EventPhotos ph WHERE ph.EventId = ev.EventId) AND ({VisibleSql})
                ORDER BY ev.EventDate DESC
                """, new { emp = me.EmployeeId, user = me.UserId, dept = me.DepartmentId, approver = ctx.User.Can("events.approve"), admin = ctx.User.Can("academic.manage") }));
        }).RequireAnyPermission("academic.view", "events.request", "events.approve");
        g.MapGet("/events/{id:guid}", async (Guid id, Db db, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var (ev, error) = await EventAsync(c, ctx, id, edit: false);
            if (error is not null) return error;
            var e = await c.QuerySingleAsync(EventSelect + " WHERE ev.EventId = @EventId", new { ev!.EventId });
            var tasks = await c.QueryAsync("""
                SELECT t.TaskId AS id, t.Title AS title, a.PublicId AS assigneeId, a.DisplayName AS assignee, CONVERT(char(10), t.DueDate, 23) AS dueDate, t.IsDone AS done
                FROM acad.EventTasks t LEFT JOIN org.Employees a ON a.EmployeeId = t.AssigneeEmployeeId WHERE t.EventId = @EventId ORDER BY t.IsDone, t.DueDate, t.TaskId
                """, new { ev.EventId });
            var photos = await c.QueryAsync("SELECT PublicId AS id, Caption AS caption, FileName AS fileName FROM acad.EventPhotos WHERE EventId = @EventId ORDER BY PhotoId", new { ev.EventId });
            return Results.Ok(new { e, tasks, photos, canEdit = ev.CanEdit, canApprove = ev.CanApprove });
        }).RequireAnyPermission("academic.view", "events.request", "events.approve");
        g.MapPost("/events", (EventInput i, Db db, ChatPush push, IClock clock, HttpContext ctx) => SaveEvent(null, i, db, push, clock, ctx)).RequirePermission("events.request");
        g.MapPut("/events/{id:guid}", (Guid id, EventInput i, Db db, ChatPush push, IClock clock, HttpContext ctx) => SaveEvent(id, i, db, push, clock, ctx)).RequireAnyPermission("events.request", "events.approve");
        g.MapPost("/events/{id:guid}/approve", ApproveEvent).RequirePermission("events.approve");
        g.MapPost("/events/{id:guid}/reject", async (Guid id, DecisionInput i, Db db, ChatPush push, IClock clock, HttpContext ctx) =>
        {
            if (string.IsNullOrWhiteSpace(i.Comment)) return Problems.Create(400, "VALIDATION", "Say why the event is not approved.");
            using var c = await db.OpenAsync();
            var (ev, error) = await EventAsync(c, ctx, id, edit: false);
            if (error is not null) return error;
            if (!ev!.CanApprove) return Acad.Forbidden("Only the HOD of the organising department can decide.");
            if (ev.Status != "REQUESTED") return Db_.Conflict("Only a requested event can be rejected.");
            await c.ExecuteAsync("UPDATE acad.Events SET Status = 'REJECTED', DecisionByUserId = @user, DecisionUtc = SYSUTCDATETIME(), DecisionComment = @comment WHERE EventId = @EventId",
                new { user = ctx.User.UserId(), comment = i.Comment.Trim()[..Math.Min(500, i.Comment.Trim().Length)], ev.EventId });
            await Audit.WriteAsync(c, "USER", ctx.User.UserId(), "EVENT_REJECTED", "Event", id.ToString(), $"Event rejected: {ev.Title}", ClientInfo.From(ctx).Ip);
            await Acad.NotifyAsync(c, push, clock, await Acad.UserIdsOfEmployeesAsync(c, [ev.OrganiserEmployeeId]), "EVENT", $"Event not approved: {ev.Title}", i.Comment, "/academic/events");
            return Results.NoContent();
        }).RequirePermission("events.approve");
        g.MapPost("/events/{id:guid}/cancel", async (Guid id, Db db, ChatPush push, IClock clock, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var (ev, error) = await EventAsync(c, ctx, id, edit: true);
            if (error is not null) return error;
            if (ev!.Status is not ("REQUESTED" or "APPROVED")) return Db_.Conflict("This event cannot be cancelled.");
            using (var tx = c.BeginTransaction())
            {
                await c.ExecuteAsync("UPDATE acad.Events SET Status = 'CANCELLED' WHERE EventId = @EventId", new { ev.EventId }, tx);
                if (ev.RoomBookingId is not null)
                    await c.ExecuteAsync("UPDATE acad.RoomBookings SET Status = 'CANCELLED', DecisionByUserId = @user, DecisionUtc = SYSUTCDATETIME(), DecisionComment = N'Event cancelled' WHERE BookingId = @RoomBookingId",
                        new { user = ctx.User.UserId(), ev.RoomBookingId }, tx);
                await Audit.WriteAsync(c, "USER", ctx.User.UserId(), "EVENT_CANCELLED", "Event", id.ToString(), $"Event cancelled: {ev.Title}", ClientInfo.From(ctx).Ip, tx);
                tx.Commit();
            }
            if (ev.Status == "APPROVED")
                await Acad.NotifyAsync(c, push, clock, await AudienceAsync(c, ev), "EVENT", $"Event cancelled: {ev.Title}", $"{ev.EventDate:dd MMM yyyy}", "/academic/events", exceptUserId: ctx.User.UserId());
            return Results.NoContent();
        }).RequireAnyPermission("events.request", "events.approve");
        g.MapPost("/events/{id:guid}/complete", async (Guid id, CompleteInput i, Db db, IClock clock, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var (ev, error) = await EventAsync(c, ctx, id, edit: true);
            if (error is not null) return error;
            if (ev!.Status != "APPROVED") return Db_.Conflict("Only an approved event can be completed.");
            if (ev.EventDate > Acad.TodayLocal(clock)) return Db_.Conflict("The event has not taken place yet.");
            if (i.ActualAttendees is < 0 || i.ActualSpend is < 0) return Problems.Create(400, "VALIDATION", "Numbers cannot be negative.");
            var summary = string.IsNullOrWhiteSpace(i.ReportSummary) ? null : i.ReportSummary.Trim()[..Math.Min(2000, i.ReportSummary.Trim().Length)];
            await c.ExecuteAsync("UPDATE acad.Events SET Status = 'COMPLETED', ActualAttendees = @ActualAttendees, ActualSpend = @ActualSpend, ReportSummary = @summary WHERE EventId = @EventId",
                new { i.ActualAttendees, i.ActualSpend, summary, ev.EventId });
            await Audit.WriteAsync(c, "USER", ctx.User.UserId(), "EVENT_COMPLETED", "Event", id.ToString(), $"Event report filed: {ev.Title}", ClientInfo.From(ctx).Ip);
            return Results.NoContent();
        }).RequireAnyPermission("events.request", "events.approve");
        g.MapPost("/events/{id:guid}/tasks", async (Guid id, TaskInput i, Db db, ChatPush push, IClock clock, HttpContext ctx) =>
        {
            var v = new Validator();
            var title = v.Required("title", i.Title, 200, "Task");
            DateTime? due = null;
            if (!string.IsNullOrWhiteSpace(i.DueDate)) { due = Acad.ParseDate(i.DueDate); if (due is null) v.Add("dueDate", "Enter the date as yyyy-mm-dd."); }
            if (!v.IsValid) return v.Problem();
            using var c = await db.OpenAsync();
            var (ev, error) = await EventAsync(c, ctx, id, edit: true);
            if (error is not null) return error;
            long? assignee = null;
            if (i.AssigneeEmployeeId is { } a)
            {
                assignee = await c.QuerySingleOrDefaultAsync<long?>("SELECT EmployeeId FROM org.Employees WHERE PublicId = @a AND IsActive = 1", new { a });
                if (assignee is null) return Db_.NotFound("Person");
            }
            var taskId = await c.QuerySingleAsync<int>("INSERT acad.EventTasks (EventId, Title, AssigneeEmployeeId, DueDate) OUTPUT inserted.TaskId VALUES (@EventId, @title, @assignee, @due)",
                new { ev!.EventId, title, assignee, due });
            if (assignee is not null)
                await Acad.NotifyAsync(c, push, clock, await Acad.UserIdsOfEmployeesAsync(c, [assignee.Value]), "EVENT", $"Event task for you: {title}", ev.Title, "/academic/events", exceptUserId: ctx.User.UserId());
            return Results.Json(new { id = taskId }, statusCode: 201);
        }).RequireAnyPermission("events.request", "events.approve");
        g.MapPost("/events/tasks/{taskId:int}/toggle", async (int taskId, Db db, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var t = await c.QuerySingleOrDefaultAsync<(Guid EventPublicId, long? Assignee)>(
                "SELECT ev.PublicId AS EventPublicId, t.AssigneeEmployeeId AS Assignee FROM acad.EventTasks t JOIN acad.Events ev ON ev.EventId = t.EventId WHERE t.TaskId = @taskId", new { taskId });
            if (t.EventPublicId == Guid.Empty) return Db_.NotFound("Task");
            var me = await Acad.MeAsync(c, ctx);
            if (me is null) return Acad.NotLinked();
            if (t.Assignee != me.EmployeeId)
            {
                var (_, error) = await EventAsync(c, ctx, t.EventPublicId, edit: true);
                if (error is not null) return error;
            }
            await c.ExecuteAsync("UPDATE acad.EventTasks SET IsDone = 1 - IsDone, DoneUtc = CASE WHEN IsDone = 0 THEN SYSUTCDATETIME() END WHERE TaskId = @taskId", new { taskId });
            return Results.NoContent();
        }).RequireAnyPermission("academic.view", "events.request", "events.approve");
        g.MapDelete("/events/tasks/{taskId:int}", async (int taskId, Db db, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var ev = await c.QuerySingleOrDefaultAsync<Guid?>("SELECT ev.PublicId FROM acad.EventTasks t JOIN acad.Events ev ON ev.EventId = t.EventId WHERE t.TaskId = @taskId", new { taskId });
            if (ev is null) return Db_.NotFound("Task");
            var (_, error) = await EventAsync(c, ctx, ev.Value, edit: true);
            if (error is not null) return error;
            await c.ExecuteAsync("DELETE FROM acad.EventTasks WHERE TaskId = @taskId", new { taskId });
            return Results.NoContent();
        }).RequireAnyPermission("events.request", "events.approve");
        g.MapPost("/events/{id:guid}/photos", UploadPhoto).RequireAnyPermission("events.request", "events.approve");
        g.MapGet("/events/photos/{photoId:guid}", async (Guid photoId, Db db, IOptions<ChatOptions> o, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var ph = await c.QuerySingleOrDefaultAsync<(Guid EventPublicId, string StoredName, string ContentType)>(
                "SELECT ev.PublicId AS EventPublicId, ph.StoredName, ph.ContentType FROM acad.EventPhotos ph JOIN acad.Events ev ON ev.EventId = ph.EventId WHERE ph.PublicId = @photoId", new { photoId });
            if (ph.StoredName is null) return Db_.NotFound("Photo");
            var (_, error) = await EventAsync(c, ctx, ph.EventPublicId, edit: false);
            if (error is not null) return error;
            var path = ChatFileEndpoints.Resolve(CampusEndpoints.Root(o.Value), ph.StoredName);
            return File.Exists(path) ? Results.File(path, ph.ContentType) : Db_.NotFound("Photo");
        }).RequireAnyPermission("academic.view", "events.request", "events.approve");
        g.MapDelete("/events/photos/{photoId:guid}", async (Guid photoId, Db db, IOptions<ChatOptions> o, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var ph = await c.QuerySingleOrDefaultAsync<(int PhotoId, Guid EventPublicId, string StoredName)>(
                "SELECT ph.PhotoId, ev.PublicId AS EventPublicId, ph.StoredName FROM acad.EventPhotos ph JOIN acad.Events ev ON ev.EventId = ph.EventId WHERE ph.PublicId = @photoId", new { photoId });
            if (ph.StoredName is null) return Db_.NotFound("Photo");
            var (_, error) = await EventAsync(c, ctx, ph.EventPublicId, edit: true);
            if (error is not null) return error;
            await c.ExecuteAsync("DELETE FROM acad.EventPhotos WHERE PhotoId = @PhotoId", new { ph.PhotoId });
            try { File.Delete(ChatFileEndpoints.Resolve(CampusEndpoints.Root(o.Value), ph.StoredName)); } catch (IOException) { } catch (InvalidOperationException) { }
            return Results.NoContent();
        }).RequireAnyPermission("events.request", "events.approve");

        return g;
    }

    // ---- Visitors helpers ----------------------------------------------------------------------------------------------
    const string PassSelect = """
        SELECT p.PassCode AS code, p.VisitorName AS visitorName, p.Mobile AS mobile, p.Organisation AS organisation, p.Purpose AS purpose, p.PeopleCount AS peopleCount,
               p.IdProofType AS idProofType, p.IdProofLast4 AS idProofLast4, p.VehicleNo AS vehicleNo, h.PublicId AS hostId, h.DisplayName AS hostName, hd.Name AS hostDepartment,
               CONVERT(char(10), p.VisitDate, 23) AS visitDate, CONVERT(char(5), p.ExpectedTime, 108) AS expectedTime, p.Source AS source, p.Status AS status,
               CASE WHEN p.Status IN ('REQUESTED', 'APPROVED') AND p.VisitDate < @today THEN 'EXPIRED' ELSE p.Status END AS displayStatus,
               p.DecisionComment AS decisionComment, p.BadgeNo AS badgeNo, p.CheckInUtc AS checkInUtc, p.CheckOutUtc AS checkOutUtc, p.CreatedUtc AS createdUtc
        FROM acad.VisitorPasses p JOIN org.Employees h ON h.EmployeeId = p.HostEmployeeId LEFT JOIN org.Departments hd ON hd.DepartmentId = h.DepartmentId
        """;

    sealed record PassRef(int PassId, string Status, long HostEmployeeId, DateTime VisitDate, string VisitorName, string Purpose, long CreatedByUserId);

    static async Task<(PassRef? Pass, IResult? Error)> PassAsync(IDbConnection c, HttpContext ctx, string code, bool desk, bool host)
    {
        var me = await Acad.MeAsync(c, ctx);
        if (me is null) return (null, Acad.NotLinked());
        var p = await c.QuerySingleOrDefaultAsync<PassRef>(
            "SELECT PassId, Status, HostEmployeeId, VisitDate, VisitorName, Purpose, CreatedByUserId FROM acad.VisitorPasses WHERE PassCode = @code", new { code = code.Trim().ToUpperInvariant() });
        if (p is null) return (null, Db_.NotFound("Visitor pass"));
        var ok = (desk && ctx.User.Can("visitors.desk")) || (host && (p.HostEmployeeId == me.EmployeeId || p.CreatedByUserId == me.UserId));
        return ok ? (p, null) : (null, Acad.Forbidden("This visitor pass belongs to someone else."));
    }

    static async Task<IResult> CreatePass(VisitorInput i, Db db, ChatPush push, IClock clock, HttpContext ctx)
    {
        var v = new Validator();
        var name = v.Required("visitorName", i.VisitorName, 150, "Visitor name");
        var mobile = v.Mobile("mobile", i.Mobile);
        if (mobile is null) v.Add("mobile", "Enter the visitor's mobile number.");
        var org = v.Optional("organisation", i.Organisation, 150, "Organisation");
        var purpose = v.Required("purpose", i.Purpose, 300, "Purpose");
        var people = i.PeopleCount ?? 1;
        if (people is < 1 or > 50) v.Add("peopleCount", "Between 1 and 50 people.");
        var idType = string.IsNullOrWhiteSpace(i.IdProofType) ? null : i.IdProofType.Trim().ToUpperInvariant();
        if (idType is not null && !IdTypes.Contains(idType)) v.Add("idProofType", "Unknown ID type.");
        var last4 = string.IsNullOrWhiteSpace(i.IdProofLast4) ? null : new string(i.IdProofLast4.Where(char.IsLetterOrDigit).ToArray()).ToUpperInvariant();
        if (last4 is not null && last4.Length != 4) v.Add("idProofLast4", "Enter only the last 4 characters of the ID.");
        var vehicle = v.Optional("vehicleNo", i.VehicleNo, 20, "Vehicle number");
        var date = Acad.ParseDate(i.VisitDate);
        var today = Acad.TodayLocal(clock);
        if (date is null) v.Add("visitDate", "Choose the visit date.");
        else if (date < today) v.Add("visitDate", "The visit date is in the past.");
        else if (date > today.AddDays(60)) v.Add("visitDate", "Visits can be registered up to 60 days ahead.");
        TimeSpan? time = null;
        if (!string.IsNullOrWhiteSpace(i.ExpectedTime)) { time = Acad.ParseTime(i.ExpectedTime); if (time is null) v.Add("expectedTime", "Enter the time as hh:mm."); }
        if (!v.IsValid) return v.Problem();
        using var c = await db.OpenAsync();
        var me = await Acad.MeAsync(c, ctx);
        if (me is null) return Acad.NotLinked();
        if (me.PersonType == "STUDENT") return Acad.Forbidden("Only staff can register visitors.");
        long hostId = me.EmployeeId;
        var source = "INVITE";
        if (i.HostEmployeeId is { } h)
        {
            var host = await c.QuerySingleOrDefaultAsync<long?>("SELECT EmployeeId FROM org.Employees WHERE PublicId = @h AND IsActive = 1 AND PersonType = 'STAFF'", new { h });
            if (host is null) return Db_.NotFound("Staff member to meet");
            if (host != me.EmployeeId)
            {
                if (!ctx.User.Can("visitors.desk")) return Acad.Forbidden("You can register visitors only for yourself.");
                (hostId, source) = (host.Value, "DESK");
            }
        }
        else if (!ctx.User.Can("visitors.invite")) return Problems.Create(400, "VALIDATION", "Choose the staff member the visitor wants to meet.");
        var status = source == "INVITE" ? "APPROVED" : "REQUESTED";
        string code = "";
        for (var attempt = 0; attempt < 5; attempt++)
        {
            code = "VP" + new string(Enumerable.Range(0, 6).Select(_ => CodeAlphabet[RandomNumberGenerator.GetInt32(CodeAlphabet.Length)]).ToArray());
            try
            {
                await c.ExecuteAsync("""
                    INSERT acad.VisitorPasses (PassCode, VisitorName, Mobile, Organisation, Purpose, PeopleCount, IdProofType, IdProofLast4, VehicleNo, HostEmployeeId, VisitDate,
                        ExpectedTime, Source, Status, CreatedByUserId, DecisionByUserId, DecisionUtc)
                    VALUES (@code, @name, @mobile, @org, @purpose, @people, @idType, @last4, @vehicle, @hostId, @date, @time, @source, @status, @user,
                        CASE WHEN @status = 'APPROVED' THEN @user END, CASE WHEN @status = 'APPROVED' THEN SYSUTCDATETIME() END)
                    """, new { code, name, mobile, org, purpose, people, idType, last4, vehicle, hostId, date, time, source, status, user = me.UserId });
                break;
            }
            catch (Microsoft.Data.SqlClient.SqlException e) when (e.IsUniqueViolation() && attempt < 4) { }
        }
        await Audit.WriteAsync(c, "USER", me.UserId, source == "INVITE" ? "VISITOR_INVITED" : "VISITOR_REQUESTED", "VisitorPass", code, $"Visitor {name} for {date:yyyy-MM-dd}", ClientInfo.From(ctx).Ip);
        if (source == "DESK")
            await Acad.NotifyAsync(c, push, clock, await Acad.UserIdsOfEmployeesAsync(c, [hostId]), "VISITOR", $"Visitor at the gate: {name}{(org is null ? "" : $" ({org})")}",
                $"{purpose} — approve or reject in Visitors", "/academic/visitors", urgent: date == today);
        return Results.Json(new { code, status }, statusCode: 201);
    }

    static async Task<IResult> Decide(string code, bool approve, DecisionInput i, Db db, ChatPush push, IClock clock, HttpContext ctx)
    {
        using var c = await db.OpenAsync();
        var me = await Acad.MeAsync(c, ctx);
        if (me is null) return Acad.NotLinked();
        var (p, error) = await PassAsync(c, ctx, code, desk: false, host: true);
        if (error is not null) return error;
        if (p!.HostEmployeeId != me.EmployeeId) return Acad.Forbidden("Only the person being visited can approve or reject.");
        if (p.Status != "REQUESTED") return Db_.Conflict("This visit is not waiting for a decision.");
        var comment = string.IsNullOrWhiteSpace(i.Comment) ? null : i.Comment.Trim()[..Math.Min(300, i.Comment.Trim().Length)];
        await c.ExecuteAsync("UPDATE acad.VisitorPasses SET Status = @status, DecisionByUserId = @user, DecisionUtc = SYSUTCDATETIME(), DecisionComment = @comment WHERE PassId = @PassId AND Status = 'REQUESTED'",
            new { status = approve ? "APPROVED" : "REJECTED", user = me.UserId, comment, p.PassId });
        await Audit.WriteAsync(c, "USER", me.UserId, approve ? "VISITOR_APPROVED" : "VISITOR_REJECTED", "VisitorPass", code, $"Visitor {p.VisitorName} {(approve ? "approved" : "rejected")}", ClientInfo.From(ctx).Ip);
        await Acad.NotifyAsync(c, push, clock, await Acad.UsersWithPermissionAsync(c, "visitors.desk"), "VISITOR", $"Visitor {p.VisitorName}: {(approve ? "approved — allow entry" : "not approved")}",
            comment, "/academic/visitors?tab=desk", urgent: true, exceptUserId: me.UserId);
        return Results.NoContent();
    }

    // ---- Events helpers -----------------------------------------------------------------------------------------------
    const string VisibleSql = """
        ev.OrganiserEmployeeId = @emp OR ev.CreatedByUserId = @user OR (@approver = 1 AND (@admin = 1 OR ev.DepartmentId = @dept))
        OR (ev.Status IN ('APPROVED', 'COMPLETED') AND (ev.Audience = 'COLLEGE' OR (ev.Audience = 'DEPARTMENT' AND ev.DepartmentId = @dept)
            OR EXISTS (SELECT 1 FROM acad.EventTasks t WHERE t.EventId = ev.EventId AND t.AssigneeEmployeeId = @emp)))
        """;

    const string EventSelect = """
        SELECT ev.PublicId AS id, ev.Title AS title, ev.Description AS description, ev.Category AS category, dp.Code AS departmentCode, dp.Name AS department,
               o.PublicId AS organiserId, o.DisplayName AS organiser, ev.RoomId AS roomId, r.Code AS roomCode, r.Name AS roomName, ev.Venue AS venue,
               CONVERT(char(10), ev.EventDate, 23) AS date, CONVERT(char(5), ev.StartTime, 108) AS startTime, CONVERT(char(5), ev.EndTime, 108) AS endTime,
               ev.ExpectedAttendees AS expectedAttendees, ev.Budget AS budget, ev.Audience AS audience, ev.Status AS status, ev.DecisionComment AS decisionComment,
               ev.ActualAttendees AS actualAttendees, ev.ActualSpend AS actualSpend, ev.ReportSummary AS reportSummary, ev.CreatedUtc AS createdUtc,
               (SELECT COUNT(*) FROM acad.EventTasks t WHERE t.EventId = ev.EventId) AS tasks, (SELECT COUNT(*) FROM acad.EventTasks t WHERE t.EventId = ev.EventId AND t.IsDone = 1) AS tasksDone,
               (SELECT COUNT(*) FROM acad.EventPhotos ph WHERE ph.EventId = ev.EventId) AS photos
        FROM acad.Events ev JOIN org.Departments dp ON dp.DepartmentId = ev.DepartmentId JOIN org.Employees o ON o.EmployeeId = ev.OrganiserEmployeeId
        LEFT JOIN acad.Rooms r ON r.RoomId = ev.RoomId
        """;

    sealed record EventRef(int EventId, string Title, string Status, long DepartmentId, long OrganiserEmployeeId, long CreatedByUserId, int? RoomId, DateTime EventDate,
        TimeSpan StartTime, TimeSpan EndTime, string Audience, int? RoomBookingId)
    {
        public bool CanEdit { get; init; }
        public bool CanApprove { get; init; }
    }

    static async Task<(EventRef? Event, IResult? Error)> EventAsync(IDbConnection c, HttpContext ctx, Guid id, bool edit)
    {
        var me = await Acad.MeAsync(c, ctx);
        if (me is null) return (null, Acad.NotLinked());
        var ev = await c.QuerySingleOrDefaultAsync<EventRef>("""
            SELECT EventId, Title, Status, DepartmentId, OrganiserEmployeeId, CreatedByUserId, RoomId, EventDate, StartTime, EndTime, Audience, RoomBookingId
            FROM acad.Events WHERE PublicId = @id
            """, new { id });
        if (ev is null) return (null, Db_.NotFound("Event"));
        var admin = ctx.User.Can("academic.manage");
        var approver = ctx.User.Can("events.approve") && (admin || ev.DepartmentId == me.DepartmentId);
        var owner = ev.OrganiserEmployeeId == me.EmployeeId || ev.CreatedByUserId == me.UserId;
        ev = ev with { CanEdit = owner || approver, CanApprove = approver };
        if (edit && !ev.CanEdit) return (null, Acad.Forbidden("Only the organiser or the approving HOD can change this event."));
        if (!edit && !ev.CanEdit)
        {
            var visible = ev.Status is "APPROVED" or "COMPLETED" && (ev.Audience == "COLLEGE" || (ev.Audience == "DEPARTMENT" && ev.DepartmentId == me.DepartmentId)
                || await c.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM acad.EventTasks WHERE EventId = @EventId AND AssigneeEmployeeId = @emp", new { ev.EventId, emp = me.EmployeeId }) > 0);
            if (!visible) return (null, Db_.NotFound("Event"));
        }
        return (ev, null);
    }

    static async Task<List<long>> AudienceAsync(IDbConnection c, EventRef ev) =>
        ev.Audience == "INVITED"
            ? (await c.QueryAsync<long>("""
                SELECT u.UserId FROM acad.EventTasks t JOIN auth.Users u ON u.EmployeeId = t.AssigneeEmployeeId AND u.IsActive = 1 WHERE t.EventId = @EventId
                UNION SELECT u.UserId FROM auth.Users u WHERE u.EmployeeId = @OrganiserEmployeeId AND u.IsActive = 1
                """, new { ev.EventId, ev.OrganiserEmployeeId })).ToList()
            : (await c.QueryAsync<long>("""
                SELECT u.UserId FROM auth.Users u JOIN org.Employees e ON e.EmployeeId = u.EmployeeId AND e.IsActive = 1
                WHERE u.IsActive = 1 AND (@aud = 'COLLEGE' OR e.DepartmentId = @dept OR EXISTS (SELECT 1 FROM acad.Students s JOIN acad.Divisions d ON d.DivisionId = s.DivisionId
                    JOIN acad.Courses co ON co.CourseId = d.CourseId WHERE s.EmployeeId = e.EmployeeId AND s.IsActive = 1 AND co.DepartmentId = @dept))
                """, new { aud = ev.Audience, dept = ev.DepartmentId })).ToList();

    static async Task<IResult> SaveEvent(Guid? id, EventInput i, Db db, ChatPush push, IClock clock, HttpContext ctx)
    {
        var v = new Validator();
        var title = v.Required("title", i.Title, 200, "Title");
        var description = v.Optional("description", i.Description, 2000, "Description");
        var category = (i.Category ?? "").Trim().ToUpperInvariant();
        if (!Categories.Contains(category)) v.Add("category", "Choose the category.");
        var audience = (i.Audience ?? "COLLEGE").Trim().ToUpperInvariant();
        if (audience is not ("COLLEGE" or "DEPARTMENT" or "INVITED")) v.Add("audience", "Choose who the event is for.");
        var venue = v.Optional("venue", i.Venue, 150, "Venue");
        if (i.RoomId is null && venue is null) v.Add("roomId", "Choose a college room or type the venue.");
        var d = Acad.ParseDate(i.Date); var s = Acad.ParseTime(i.StartTime); var e = Acad.ParseTime(i.EndTime);
        if (d is null) v.Add("date", "Choose the date.");
        else if (d < Acad.TodayLocal(clock)) v.Add("date", "The date is in the past.");
        if (s is null) v.Add("startTime", "Choose the start time.");
        if (e is null || (s is not null && e <= s)) v.Add("endTime", "The end time must be after the start time.");
        if (i.ExpectedAttendees is < 0) v.Add("expectedAttendees", "Cannot be negative.");
        if (i.Budget is < 0) v.Add("budget", "Cannot be negative.");
        if (!v.IsValid) return v.Problem();
        using var c = await db.OpenAsync();
        var me = await Acad.MeAsync(c, ctx);
        if (me is null) return Acad.NotLinked();
        if (me.PersonType == "STUDENT") return Acad.Forbidden("Only staff can request events.");
        if (i.RoomId is { } roomId)
        {
            var room = await c.QuerySingleOrDefaultAsync<(string Code, int Capacity, string Status)>("SELECT Code, Capacity, Status FROM acad.Rooms WHERE RoomId = @roomId", new { roomId });
            if (room.Code is null) return Db_.NotFound("Room");
            if (room.Status != "ACTIVE") return Db_.Conflict($"Room {room.Code} is {room.Status.ToLowerInvariant()}.");
            if (i.ExpectedAttendees > room.Capacity) return Problems.Create(400, "VALIDATION", $"{room.Code} seats {room.Capacity}; choose a bigger venue.");
            // Early warning only; the room is booked (and re-checked under lock) when the HOD approves.
            using var tx = c.BeginTransaction(IsolationLevel.ReadCommitted);
            var clash = await ClassOpsEndpoints.RoomClashAsync(c, tx, roomId, d!.Value, s!.Value, e!.Value);
            tx.Rollback();
            if (clash is not null) return Db_.Conflict($"Room {room.Code} is already booked at that time ({clash}).");
        }
        var p = new { title, description, category, i.RoomId, venue = i.RoomId is null ? venue : null, d, s, e, i.ExpectedAttendees, i.Budget, audience };
        Guid publicId;
        if (id is null)
        {
            publicId = await c.QuerySingleAsync<Guid>("""
                INSERT acad.Events (Title, Description, Category, DepartmentId, OrganiserEmployeeId, RoomId, Venue, EventDate, StartTime, EndTime, ExpectedAttendees, Budget, Audience, Status, CreatedByUserId)
                OUTPUT inserted.PublicId
                VALUES (@title, @description, @category, @dept, @emp, @RoomId, @venue, @d, @s, @e, @ExpectedAttendees, @Budget, @audience, 'REQUESTED', @user)
                """, new { p.title, p.description, p.category, dept = me.DepartmentId, emp = me.EmployeeId, p.RoomId, p.venue, p.d, p.s, p.e, p.ExpectedAttendees, p.Budget, p.audience, user = me.UserId });
        }
        else
        {
            var (ev, error) = await EventAsync(c, ctx, id.Value, edit: true);
            if (error is not null) return error;
            if (ev!.Status is not ("REQUESTED" or "REJECTED")) return Db_.Conflict("An approved event cannot be edited. Cancel it and request again.");
            await c.ExecuteAsync("""
                UPDATE acad.Events SET Title = @title, Description = @description, Category = @category, RoomId = @RoomId, Venue = @venue, EventDate = @d, StartTime = @s, EndTime = @e,
                    ExpectedAttendees = @ExpectedAttendees, Budget = @Budget, Audience = @audience, Status = 'REQUESTED', DecisionComment = NULL
                WHERE EventId = @EventId
                """, new { p.title, p.description, p.category, p.RoomId, p.venue, p.d, p.s, p.e, p.ExpectedAttendees, p.Budget, p.audience, ev.EventId });
            publicId = id.Value;
        }
        await Audit.WriteAsync(c, "USER", me.UserId, id is null ? "EVENT_REQUESTED" : "EVENT_UPDATED", "Event", publicId.ToString(), $"Event {title} on {d:yyyy-MM-dd}", ClientInfo.From(ctx).Ip);
        await Acad.NotifyAsync(c, push, clock, await Acad.UsersWithPermissionAsync(c, "events.approve", me.DepartmentId), "EVENT", $"Event waiting for approval: {title}",
            $"{me.Name} • {d:dd MMM} {s:hh\\:mm}-{e:hh\\:mm}", "/academic/events?tab=pending", exceptUserId: me.UserId);
        return id is null ? Results.Json(new { id = publicId }, statusCode: 201) : Results.NoContent();
    }

    static async Task<IResult> ApproveEvent(Guid id, DecisionInput i, Db db, ChatPush push, IClock clock, HttpContext ctx)
    {
        using var c = await db.OpenAsync();
        var (ev, error) = await EventAsync(c, ctx, id, edit: false);
        if (error is not null) return error;
        if (!ev!.CanApprove) return Acad.Forbidden("Only the HOD of the organising department can decide.");
        if (ev.Status != "REQUESTED") return Db_.Conflict("Only a requested event can be approved.");
        if (ev.EventDate < Acad.TodayLocal(clock)) return Db_.Conflict("The event date has passed.");
        var user = ctx.User.UserId();
        using (var tx = c.BeginTransaction(IsolationLevel.Serializable))
        {
            int? bookingId = null;
            if (ev.RoomId is { } roomId)
            {
                var clash = await ClassOpsEndpoints.RoomClashAsync(c, tx, roomId, ev.EventDate, ev.StartTime, ev.EndTime);
                if (clash is not null) return Db_.Conflict($"The room is no longer free ({clash}). Ask the organiser to choose another room or time.");
                bookingId = await c.QuerySingleAsync<int>("""
                    INSERT acad.RoomBookings (RoomId, BookingDate, StartTime, EndTime, Purpose, BookedByEmployeeId, Status, DecisionByUserId, DecisionUtc, DecisionComment)
                    OUTPUT inserted.BookingId
                    VALUES (@roomId, @EventDate, @StartTime, @EndTime, @purpose, @OrganiserEmployeeId, 'APPROVED', @user, SYSUTCDATETIME(), N'Event approved')
                    """, new { roomId, ev.EventDate, ev.StartTime, ev.EndTime, purpose = ("Event: " + ev.Title)[..Math.Min(200, 7 + ev.Title.Length)], ev.OrganiserEmployeeId, user }, tx);
            }
            var comment = string.IsNullOrWhiteSpace(i.Comment) ? null : i.Comment.Trim()[..Math.Min(500, i.Comment.Trim().Length)];
            await c.ExecuteAsync("UPDATE acad.Events SET Status = 'APPROVED', RoomBookingId = @bookingId, DecisionByUserId = @user, DecisionUtc = SYSUTCDATETIME(), DecisionComment = @comment WHERE EventId = @EventId",
                new { bookingId, user, comment, ev.EventId }, tx);
            await Audit.WriteAsync(c, "USER", user, "EVENT_APPROVED", "Event", id.ToString(), $"Event approved: {ev.Title}", ClientInfo.From(ctx).Ip, tx);
            tx.Commit();
        }
        await Acad.NotifyAsync(c, push, clock, await Acad.UserIdsOfEmployeesAsync(c, [ev.OrganiserEmployeeId]), "EVENT", $"Event approved: {ev.Title}", null, "/academic/events");
        await Acad.NotifyAsync(c, push, clock, await AudienceAsync(c, ev), "EVENT", $"New event: {ev.Title}", $"{ev.EventDate:ddd dd MMM} {ev.StartTime:hh\\:mm}-{ev.EndTime:hh\\:mm}",
            "/academic/events", exceptUserId: user);
        return Results.NoContent();
    }

    static async Task<IResult> UploadPhoto(Guid id, HttpRequest req, Db db, IOptions<ChatOptions> o, HttpContext ctx)
    {
        if (!req.HasFormContentType) return Problems.Create(400, "VALIDATION", "Choose a photo.");
        var form = await req.ReadFormAsync(ctx.RequestAborted);
        if (form.Files.GetFile("file") is not { } file) return Problems.Create(400, "VALIDATION", "Choose a photo.");
        using var c = await db.OpenAsync();
        var (ev, error) = await EventAsync(c, ctx, id, edit: true);
        if (error is not null) return error;
        if (ev!.Status is not ("APPROVED" or "COMPLETED")) return Db_.Conflict("Photos can be added once the event is approved.");
        if (await c.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM acad.EventPhotos WHERE EventId = @EventId", new { ev.EventId }) >= MaxPhotosPerEvent)
            return Db_.Conflict($"An event can have at most {MaxPhotosPerEvent} photos.");
        var stored = await CampusEndpoints.StoreAsync(file, o.Value, MaxPhotoBytes, imagesOnly: true, ctx.RequestAborted);
        if (stored.Error is not null) return Problems.Create(400, "VALIDATION", stored.Error);
        var caption = form["caption"].ToString().Trim();
        var photoId = await c.QuerySingleAsync<Guid>("""
            INSERT acad.EventPhotos (EventId, FileName, StoredName, ContentType, SizeBytes, Caption, UploadedByUserId) OUTPUT inserted.PublicId
            VALUES (@EventId, @name, @StoredName, @ContentType, @Size, @caption, @user)
            """, new { ev.EventId, name = CampusEndpoints.CleanName(file.FileName), stored.StoredName, stored.ContentType, stored.Size,
                caption = caption.Length == 0 ? null : caption[..Math.Min(200, caption.Length)], user = ctx.User.UserId() });
        return Results.Json(new { id = photoId }, statusCode: 201);
    }
}
