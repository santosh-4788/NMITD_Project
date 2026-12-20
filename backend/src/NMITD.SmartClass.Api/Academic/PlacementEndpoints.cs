using System.Data;
using Dapper;
using Microsoft.Extensions.Options;
using NMITD.SmartClass.Api.Auth;
using NMITD.SmartClass.Api.Chat;
using NMITD.SmartClass.Api.Infrastructure;
using NMITD.SmartClass.Api.Security;

namespace NMITD.SmartClass.Api.Academic;

/// <summary>
/// Placements (V039): the training and placement officer keeps companies and drives (role, package, location, eligible courses
/// and years, minimum percentage and maximum backlogs from published results, rounds, last date to apply). Opening a drive
/// notifies eligible students. Students keep a career profile with a PDF résumé, apply, track their status round by round,
/// and accept or decline an offer. A student who has accepted a full-time offer cannot apply to further full-time drives.
/// Statistics and applicant exports for the officer and HODs.
/// </summary>
public static class PlacementEndpoints
{
    public sealed record CompanyInput(string? Name, string? Industry, string? Website, string? ContactName, string? ContactEmail, string? ContactPhone);
    public sealed record EligibleCourse(int CourseId, int? YearOfStudy);
    public sealed record RoundInput(string? Name, string? Date);
    public sealed record DriveInput(int? CompanyId, string? RoleTitle, string? Description, string? JobType, decimal? CtcLpa, decimal? StipendPm, string? Location,
        decimal? MinPercent, int? MaxBacklogs, string? ApplyByDate, string? DriveDate, EligibleCourse[]? Courses, RoundInput[]? Rounds);
    public sealed record DriveStatusInput(string? Status);
    public sealed record ApplicationStatusInput(string? Status, int? RoundSeq, string? Remarks, decimal? OfferCtcLpa);
    public sealed record BulkStatusInput(Guid[]? ApplicationIds, string? Status, int? RoundSeq, string? Remarks);
    public sealed record RespondInput(bool? Accept);
    public sealed record ProfileInput(string? Skills, string? LinkedinUrl);

    const long MaxResumeBytes = 5L * 1024 * 1024;

    public static RouteGroupBuilder MapPlacementEndpoints(this RouteGroupBuilder api)
    {
        var g = api.MapGroup("/acad/placements");

        // ---- Companies ---------------------------------------------------------------------------------------------------
        g.MapGet("/companies", async (Db db) =>
        {
            using var c = await db.OpenAsync();
            return Results.Ok(await c.QueryAsync("""
                SELECT co.CompanyId AS id, co.Name AS name, co.Industry AS industry, co.Website AS website, co.ContactName AS contactName, co.ContactEmail AS contactEmail,
                       co.ContactPhone AS contactPhone, (SELECT COUNT(*) FROM acad.PlacementDrives d WHERE d.CompanyId = co.CompanyId) AS drives
                FROM acad.Companies co ORDER BY co.Name
                """));
        }).RequireAnyPermission("placements.manage", "placements.view");
        g.MapPost("/companies", (CompanyInput i, Db db, HttpContext ctx) => SaveCompany(null, i, db, ctx)).RequirePermission("placements.manage");
        g.MapPut("/companies/{id:int}", (int id, CompanyInput i, Db db, HttpContext ctx) => SaveCompany(id, i, db, ctx)).RequirePermission("placements.manage");

        // ---- Drives ------------------------------------------------------------------------------------------------------
        g.MapGet("/drives", async (Db db, IClock clock, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var me = await Acad.MeAsync(c, ctx);
            if (me is null) return Acad.NotLinked();
            var staff = ctx.User.Can("placements.manage") || ctx.User.Can("placements.view");
            var drives = (await c.QueryAsync<DriveRow>(DriveSelect + " WHERE (@staff = 1 OR d.Status IN ('OPEN', 'CLOSED', 'COMPLETED')) ORDER BY CASE d.Status WHEN 'OPEN' THEN 0 WHEN 'DRAFT' THEN 1 ELSE 2 END, d.ApplyByDate DESC",
                new { staff })).ToList();
            if (staff) return Results.Ok(drives.Select(d => d.ToJson(null)));
            if (await StudentAsync(c, me.EmployeeId) is not { } st) return Results.Ok(Array.Empty<object>());
            var mine = (await c.QueryAsync<(int DriveId, string Status)>("SELECT DriveId, Status FROM acad.PlacementApplications WHERE StudentId = @StudentId", new { st.StudentId }))
                .ToDictionary(x => x.DriveId, x => x.Status);
            var result = new List<object>();
            foreach (var d in drives)
            {
                var reasons = await IneligibleReasonsAsync(c, clock, d, st);
                result.Add(d.ToJson(new { eligible = reasons.Count == 0, reasons, myStatus = mine.TryGetValue(d.DriveId, out var s) ? s : null }));
            }
            return Results.Ok(result);
        }).RequireAnyPermission("placements.manage", "placements.view", "placements.apply");
        g.MapGet("/drives/{id:guid}", async (Guid id, Db db, IClock clock, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var me = await Acad.MeAsync(c, ctx);
            if (me is null) return Acad.NotLinked();
            var staff = ctx.User.Can("placements.manage") || ctx.User.Can("placements.view");
            var d = await c.QuerySingleOrDefaultAsync<DriveRow>(DriveSelect + " WHERE d.PublicId = @id", new { id });
            if (d is null || (!staff && d.Status is "DRAFT" or "CANCELLED")) return Db_.NotFound("Drive");
            var courses = await c.QueryAsync("""
                SELECT e.CourseId AS courseId, co.Code AS courseCode, CAST(e.YearOfStudy AS INT) AS yearOfStudy FROM acad.DriveEligibility e JOIN acad.Courses co ON co.CourseId = e.CourseId WHERE e.DriveId = @DriveId
                """, new { d.DriveId });
            var rounds = await c.QueryAsync("SELECT Seq AS seq, Name AS name, CONVERT(char(10), RoundDate, 23) AS date FROM acad.DriveRounds WHERE DriveId = @DriveId ORDER BY Seq", new { d.DriveId });
            if (staff)
            {
                var apps = await ApplicantsAsync(c, d.DriveId);
                return Results.Ok(new { drive = d.ToJson(null), courses, rounds, applications = apps, canManage = ctx.User.Can("placements.manage") });
            }
            if (await StudentAsync(c, me.EmployeeId) is not { } st) return Acad.Forbidden("Only students can see drive details.");
            var reasons = await IneligibleReasonsAsync(c, clock, d, st);
            var app = await c.QuerySingleOrDefaultAsync("""
                SELECT a.PublicId AS id, a.Status AS status, a.CurrentRoundSeq AS roundSeq, a.OfferCtcLpa AS offerCtcLpa, a.Remarks AS remarks, a.AppliedUtc AS appliedUtc
                FROM acad.PlacementApplications a WHERE a.DriveId = @DriveId AND a.StudentId = @StudentId
                """, new { d.DriveId, st.StudentId });
            return Results.Ok(new { drive = d.ToJson(null), courses, rounds, eligible = reasons.Count == 0, reasons, application = app });
        }).RequireAnyPermission("placements.manage", "placements.view", "placements.apply");
        g.MapPost("/drives", (DriveInput i, Db db, HttpContext ctx) => SaveDrive(null, i, db, ctx)).RequirePermission("placements.manage");
        g.MapPut("/drives/{id:guid}", (Guid id, DriveInput i, Db db, HttpContext ctx) => SaveDrive(id, i, db, ctx)).RequirePermission("placements.manage");
        g.MapPost("/drives/{id:guid}/status", async (Guid id, DriveStatusInput i, Db db, ChatPush push, IClock clock, HttpContext ctx) =>
        {
            var status = (i.Status ?? "").Trim().ToUpperInvariant();
            if (status is not ("OPEN" or "CLOSED" or "COMPLETED" or "CANCELLED")) return Problems.Create(400, "VALIDATION", "Unknown status.");
            using var c = await db.OpenAsync();
            var d = await c.QuerySingleOrDefaultAsync<DriveRow>(DriveSelect + " WHERE d.PublicId = @id", new { id });
            if (d is null) return Db_.NotFound("Drive");
            var allowed = (d.Status, status) switch
            {
                ("DRAFT", "OPEN") or ("CLOSED", "OPEN") or ("OPEN", "CLOSED") or ("OPEN", "COMPLETED") or ("CLOSED", "COMPLETED") => true,
                ("DRAFT" or "OPEN" or "CLOSED", "CANCELLED") => true,
                _ => false,
            };
            if (!allowed) return Db_.Conflict($"A {d.Status.ToLowerInvariant()} drive cannot be changed to {status.ToLowerInvariant()}.");
            if (status == "OPEN" && d.ApplyByDate < Acad.TodayLocal(clock)) return Db_.Conflict("The last date to apply has passed. Edit the drive first.");
            await c.ExecuteAsync("UPDATE acad.PlacementDrives SET Status = @status, PublishedUtc = CASE WHEN @status = 'OPEN' AND PublishedUtc IS NULL THEN SYSUTCDATETIME() ELSE PublishedUtc END WHERE DriveId = @DriveId",
                new { status, d.DriveId });
            await Audit.WriteAsync(c, "USER", ctx.User.UserId(), "PLACEMENT_DRIVE_STATUS", "PlacementDrive", id.ToString(), $"{d.Company} {d.RoleTitle}: {status.ToLowerInvariant()}", ClientInfo.From(ctx).Ip);
            var notified = 0;
            if (status == "OPEN" && d.Status == "DRAFT")
            {
                var eligible = new List<long>();
                foreach (var st in await CandidateStudentsAsync(c, d.DriveId))
                    if ((await IneligibleReasonsAsync(c, clock, d, st)).Count == 0 && st.UserId is { } u) eligible.Add(u);
                notified = await Acad.NotifyAsync(c, push, clock, eligible, "PLACEMENT", $"New placement drive: {d.Company} — {d.RoleTitle}",
                    $"{(d.CtcLpa is null ? "" : $"{d.CtcLpa} LPA • ")}Apply by {d.ApplyByDate:dd MMM yyyy}", "/academic/placements");
            }
            else if (status == "CANCELLED")
                notified = await Acad.NotifyAsync(c, push, clock, await ApplicantUsersAsync(c, d.DriveId), "PLACEMENT", $"Placement drive cancelled: {d.Company} — {d.RoleTitle}", null, "/academic/placements");
            return Results.Ok(new { notified });
        }).RequirePermission("placements.manage");
        g.MapGet("/drives/{id:guid}/export", async (Guid id, string? format, Db db, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var d = await c.QuerySingleOrDefaultAsync<DriveRow>(DriveSelect + " WHERE d.PublicId = @id", new { id });
            if (d is null) return Db_.NotFound("Drive");
            var apps = await ApplicantsAsync(c, d.DriveId);
            var rows = apps.Select(a => new object?[] { a.RollNo, a.Name, a.Division, a.Email, a.Percent, a.Backlogs, a.Status, a.RoundSeq, a.OfferCtcLpa, a.AppliedUtc.ToString("yyyy-MM-dd") }).ToList();
            await Audit.WriteAsync(c, "USER", ctx.User.UserId(), "PLACEMENT_APPLICANTS_EXPORTED", "PlacementDrive", id.ToString(), $"Applicants exported ({format ?? "csv"})", ClientInfo.From(ctx).Ip, privileged: true);
            return AttendanceResultsEndpoints.Export($"applicants-{d.Company}-{d.RoleTitle}", format,
                [("Applicants", ["Roll no", "Name", "Class", "Email", "Percent", "Backlogs", "Status", "Round", "Offer LPA", "Applied"], rows)]);
        }).RequireAnyPermission("placements.manage", "placements.view");

        // ---- Applications ------------------------------------------------------------------------------------------------
        g.MapPost("/drives/{id:guid}/apply", async (Guid id, Db db, ChatPush push, IClock clock, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var me = await Acad.MeAsync(c, ctx);
            if (me is null) return Acad.NotLinked();
            if (await StudentAsync(c, me.EmployeeId) is not { } st) return Acad.Forbidden("Only students can apply.");
            var d = await c.QuerySingleOrDefaultAsync<DriveRow>(DriveSelect + " WHERE d.PublicId = @id", new { id });
            if (d is null || d.Status is "DRAFT" or "CANCELLED") return Db_.NotFound("Drive");
            if (d.Status != "OPEN") return Db_.Conflict("Applications for this drive are closed.");
            var reasons = await IneligibleReasonsAsync(c, clock, d, st);
            if (reasons.Count > 0) return Db_.Conflict("You are not eligible: " + string.Join("; ", reasons));
            if (!await c.ExecuteScalarAsync<bool>("SELECT CAST(CASE WHEN EXISTS (SELECT 1 FROM acad.StudentCareerProfiles WHERE StudentId = @StudentId AND ResumeStoredName IS NOT NULL) THEN 1 ELSE 0 END AS BIT)", new { st.StudentId }))
                return Db_.Conflict("Upload your résumé (PDF) in your career profile before applying.");
            Guid appId;
            using (var tx = c.BeginTransaction())
            {
                var existing = await c.QuerySingleOrDefaultAsync<(int ApplicationId, string Status)>("SELECT ApplicationId, Status FROM acad.PlacementApplications WITH (UPDLOCK, HOLDLOCK) WHERE DriveId = @DriveId AND StudentId = @StudentId",
                    new { d.DriveId, st.StudentId }, tx);
                if (existing.ApplicationId != 0 && existing.Status != "WITHDRAWN") return Db_.Conflict("You have already applied.");
                if (existing.ApplicationId != 0)
                {
                    appId = await c.QuerySingleAsync<Guid>("UPDATE acad.PlacementApplications SET Status = 'APPLIED', CurrentRoundSeq = NULL, AppliedUtc = SYSUTCDATETIME(), UpdatedUtc = SYSUTCDATETIME() OUTPUT inserted.PublicId WHERE ApplicationId = @ApplicationId",
                        new { existing.ApplicationId }, tx);
                    await History(c, tx, existing.ApplicationId, "APPLIED", null, "Applied again", me.UserId);
                }
                else
                {
                    var row = await c.QuerySingleAsync<(int ApplicationId, Guid PublicId)>("INSERT acad.PlacementApplications (DriveId, StudentId, Status) OUTPUT inserted.ApplicationId, inserted.PublicId VALUES (@DriveId, @StudentId, 'APPLIED')",
                        new { d.DriveId, st.StudentId }, tx);
                    appId = row.PublicId;
                    await History(c, tx, row.ApplicationId, "APPLIED", null, null, me.UserId);
                }
                await Audit.WriteAsync(c, "USER", me.UserId, "PLACEMENT_APPLIED", "PlacementDrive", id.ToString(), $"Applied: {d.Company} {d.RoleTitle}", ClientInfo.From(ctx).Ip, tx);
                tx.Commit();
            }
            return Results.Json(new { id = appId }, statusCode: 201);
        }).RequirePermission("placements.apply");
        g.MapPost("/drives/{id:guid}/withdraw", async (Guid id, Db db, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var me = await Acad.MeAsync(c, ctx);
            if (me is null) return Acad.NotLinked();
            if (await StudentAsync(c, me.EmployeeId) is not { } st) return Acad.Forbidden("Only students can withdraw.");
            var app = await c.QuerySingleOrDefaultAsync<(int ApplicationId, string Status)>("""
                SELECT a.ApplicationId, a.Status FROM acad.PlacementApplications a JOIN acad.PlacementDrives d ON d.DriveId = a.DriveId WHERE d.PublicId = @id AND a.StudentId = @StudentId
                """, new { id, st.StudentId });
            if (app.ApplicationId == 0) return Db_.NotFound("Application");
            if (app.Status is not ("APPLIED" or "SHORTLISTED" or "IN_PROCESS")) return Db_.Conflict("This application can no longer be withdrawn.");
            using var tx = c.BeginTransaction();
            await c.ExecuteAsync("UPDATE acad.PlacementApplications SET Status = 'WITHDRAWN', UpdatedUtc = SYSUTCDATETIME() WHERE ApplicationId = @ApplicationId", new { app.ApplicationId }, tx);
            await History(c, tx, app.ApplicationId, "WITHDRAWN", null, null, me.UserId);
            tx.Commit();
            return Results.NoContent();
        }).RequirePermission("placements.apply");
        g.MapPost("/applications/{id:guid}/status", async (Guid id, ApplicationStatusInput i, Db db, ChatPush push, IClock clock, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var r = await UpdateStatusAsync(c, push, clock, ctx, [id], i.Status, i.RoundSeq, i.Remarks, i.OfferCtcLpa);
            return r.Error ?? Results.Ok(new { updated = r.Updated });
        }).RequirePermission("placements.manage");
        g.MapPost("/applications/bulk-status", async (BulkStatusInput i, Db db, ChatPush push, IClock clock, HttpContext ctx) =>
        {
            if (i.ApplicationIds is null || i.ApplicationIds.Length == 0) return Problems.Create(400, "VALIDATION", "Choose applicants.");
            if (i.ApplicationIds.Length > 500) return Problems.Create(400, "VALIDATION", "At most 500 applicants at a time.");
            using var c = await db.OpenAsync();
            var r = await UpdateStatusAsync(c, push, clock, ctx, i.ApplicationIds, i.Status, i.RoundSeq, i.Remarks, null);
            return r.Error ?? Results.Ok(new { updated = r.Updated });
        }).RequirePermission("placements.manage");
        g.MapPost("/applications/{id:guid}/respond", async (Guid id, RespondInput i, Db db, ChatPush push, IClock clock, HttpContext ctx) =>
        {
            if (i.Accept is null) return Problems.Create(400, "VALIDATION", "Accept or decline the offer.");
            using var c = await db.OpenAsync();
            var me = await Acad.MeAsync(c, ctx);
            if (me is null) return Acad.NotLinked();
            if (await StudentAsync(c, me.EmployeeId) is not { } st) return Acad.Forbidden("Only the student can respond to the offer.");
            var app = await c.QuerySingleOrDefaultAsync<(int ApplicationId, string Status, string Company, string RoleTitle, string JobType)>("""
                SELECT a.ApplicationId, a.Status, co.Name AS Company, d.RoleTitle, d.JobType FROM acad.PlacementApplications a JOIN acad.PlacementDrives d ON d.DriveId = a.DriveId
                JOIN acad.Companies co ON co.CompanyId = d.CompanyId WHERE a.PublicId = @id AND a.StudentId = @StudentId
                """, new { id, st.StudentId });
            if (app.ApplicationId == 0) return Db_.NotFound("Application");
            if (app.Status != "SELECTED") return Db_.Conflict("There is no offer waiting for your answer.");
            if (i.Accept.Value && app.JobType == "FULL_TIME" && await AcceptedFullTimeAsync(c, st.StudentId))
                return Db_.Conflict("You have already accepted a full-time offer.");
            var status = i.Accept.Value ? "OFFER_ACCEPTED" : "OFFER_DECLINED";
            using (var tx = c.BeginTransaction())
            {
                await c.ExecuteAsync("UPDATE acad.PlacementApplications SET Status = @status, UpdatedUtc = SYSUTCDATETIME() WHERE ApplicationId = @ApplicationId", new { status, app.ApplicationId }, tx);
                await History(c, tx, app.ApplicationId, status, null, null, me.UserId);
                await Audit.WriteAsync(c, "USER", me.UserId, "PLACEMENT_OFFER_" + (i.Accept.Value ? "ACCEPTED" : "DECLINED"), "PlacementApplication", id.ToString(), $"{app.Company} {app.RoleTitle}", ClientInfo.From(ctx).Ip, tx);
                tx.Commit();
            }
            await Acad.NotifyAsync(c, push, clock, await Acad.UsersWithPermissionAsync(c, "placements.manage"), "PLACEMENT",
                $"{me.Name} {(i.Accept.Value ? "accepted" : "declined")} the offer from {app.Company}", app.RoleTitle, "/academic/placements", exceptUserId: me.UserId);
            return Results.NoContent();
        }).RequirePermission("placements.apply");
        g.MapGet("/applications/{id:guid}/resume", async (Guid id, Db db, IOptions<ChatOptions> o, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var r = await c.QuerySingleOrDefaultAsync<(string? Stored, string? Name)>("""
                SELECT p.ResumeStoredName AS Stored, p.ResumeFileName AS Name FROM acad.PlacementApplications a JOIN acad.StudentCareerProfiles p ON p.StudentId = a.StudentId WHERE a.PublicId = @id
                """, new { id });
            if (r.Stored is null) return Db_.NotFound("Résumé");
            await Audit.WriteAsync(c, "USER", ctx.User.UserId(), "PLACEMENT_RESUME_VIEWED", "PlacementApplication", id.ToString(), "Résumé downloaded", ClientInfo.From(ctx).Ip);
            var path = ChatFileEndpoints.Resolve(CampusEndpoints.Root(o.Value), r.Stored);
            return File.Exists(path) ? Results.File(path, "application/pdf", r.Name) : Db_.NotFound("Résumé");
        }).RequireAnyPermission("placements.manage", "placements.view");

        // ---- Student profile ---------------------------------------------------------------------------------------------
        g.MapGet("/my", async (Db db, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var me = await Acad.MeAsync(c, ctx);
            if (me is null) return Acad.NotLinked();
            if (await StudentAsync(c, me.EmployeeId) is not { } st) return Results.Ok(new { student = false });
            var profile = await c.QuerySingleOrDefaultAsync("""
                SELECT Skills AS skills, LinkedinUrl AS linkedinUrl, ResumeFileName AS resumeFileName, ResumeUploadedUtc AS resumeUploadedUtc FROM acad.StudentCareerProfiles WHERE StudentId = @StudentId
                """, new { st.StudentId });
            var apps = await c.QueryAsync("""
                SELECT a.PublicId AS id, d.PublicId AS driveId, co.Name AS company, d.RoleTitle AS roleTitle, d.JobType AS jobType, a.Status AS status, a.CurrentRoundSeq AS roundSeq,
                       (SELECT r.Name FROM acad.DriveRounds r WHERE r.DriveId = d.DriveId AND r.Seq = a.CurrentRoundSeq) AS roundName,
                       a.OfferCtcLpa AS offerCtcLpa, a.Remarks AS remarks, a.AppliedUtc AS appliedUtc, a.UpdatedUtc AS updatedUtc
                FROM acad.PlacementApplications a JOIN acad.PlacementDrives d ON d.DriveId = a.DriveId JOIN acad.Companies co ON co.CompanyId = d.CompanyId
                WHERE a.StudentId = @StudentId ORDER BY a.UpdatedUtc DESC
                """, new { st.StudentId });
            return Results.Ok(new { student = true, percent = st.Percent, backlogs = st.Backlogs, profile, applications = apps });
        }).RequirePermission("placements.apply");
        g.MapPut("/profile", async (ProfileInput i, Db db, HttpContext ctx) =>
        {
            var v = new Validator();
            var skills = v.Optional("skills", i.Skills, 500, "Skills");
            var linkedin = v.Optional("linkedinUrl", i.LinkedinUrl, 200, "LinkedIn link");
            if (linkedin is not null && !(Uri.TryCreate(linkedin, UriKind.Absolute, out var u) && u.Scheme == Uri.UriSchemeHttps)) v.Add("linkedinUrl", "Enter a full https:// link.");
            if (!v.IsValid) return v.Problem();
            using var c = await db.OpenAsync();
            var me = await Acad.MeAsync(c, ctx);
            if (me is null) return Acad.NotLinked();
            if (await Acad.StudentOfAsync(c, me.EmployeeId) is not { } st) return Acad.Forbidden("Only students have a career profile.");
            await c.ExecuteAsync("""
                MERGE acad.StudentCareerProfiles WITH (HOLDLOCK) AS t USING (SELECT @StudentId AS StudentId) AS s ON t.StudentId = s.StudentId
                WHEN MATCHED THEN UPDATE SET Skills = @skills, LinkedinUrl = @linkedin, ModifiedUtc = SYSUTCDATETIME()
                WHEN NOT MATCHED THEN INSERT (StudentId, Skills, LinkedinUrl) VALUES (@StudentId, @skills, @linkedin);
                """, new { st.StudentId, skills, linkedin });
            return Results.NoContent();
        }).RequirePermission("placements.apply");
        g.MapPost("/profile/resume", async (HttpRequest req, Db db, IOptions<ChatOptions> o, HttpContext ctx) =>
        {
            if (!req.HasFormContentType) return Problems.Create(400, "VALIDATION", "Choose your résumé.");
            var form = await req.ReadFormAsync(ctx.RequestAborted);
            if (form.Files.GetFile("file") is not { } file) return Problems.Create(400, "VALIDATION", "Choose your résumé.");
            if (!string.Equals(Path.GetExtension(file.FileName), ".pdf", StringComparison.OrdinalIgnoreCase)) return Problems.Create(400, "VALIDATION", "Upload the résumé as a PDF.");
            using var c = await db.OpenAsync();
            var me = await Acad.MeAsync(c, ctx);
            if (me is null) return Acad.NotLinked();
            if (await Acad.StudentOfAsync(c, me.EmployeeId) is not { } st) return Acad.Forbidden("Only students have a career profile.");
            var stored = await CampusEndpoints.StoreAsync(file, o.Value, MaxResumeBytes, imagesOnly: false, ctx.RequestAborted);
            if (stored.Error is not null) return Problems.Create(400, "VALIDATION", stored.Error);
            var old = await c.QuerySingleOrDefaultAsync<string?>("SELECT ResumeStoredName FROM acad.StudentCareerProfiles WHERE StudentId = @StudentId", new { st.StudentId });
            await c.ExecuteAsync("""
                MERGE acad.StudentCareerProfiles WITH (HOLDLOCK) AS t USING (SELECT @StudentId AS StudentId) AS s ON t.StudentId = s.StudentId
                WHEN MATCHED THEN UPDATE SET ResumeFileName = @name, ResumeStoredName = @StoredName, ResumeUploadedUtc = SYSUTCDATETIME(), ModifiedUtc = SYSUTCDATETIME()
                WHEN NOT MATCHED THEN INSERT (StudentId, ResumeFileName, ResumeStoredName, ResumeUploadedUtc) VALUES (@StudentId, @name, @StoredName, SYSUTCDATETIME());
                """, new { st.StudentId, name = CampusEndpoints.CleanName(file.FileName), stored.StoredName });
            if (old is not null) try { File.Delete(ChatFileEndpoints.Resolve(CampusEndpoints.Root(o.Value), old)); } catch (IOException) { } catch (InvalidOperationException) { }
            return Results.NoContent();
        }).RequirePermission("placements.apply");
        g.MapGet("/profile/resume", async (Db db, IOptions<ChatOptions> o, HttpContext ctx) =>
        {
            using var c = await db.OpenAsync();
            var me = await Acad.MeAsync(c, ctx);
            if (me is null) return Acad.NotLinked();
            var r = await c.QuerySingleOrDefaultAsync<(string? Stored, string? Name)>("""
                SELECT p.ResumeStoredName AS Stored, p.ResumeFileName AS Name FROM acad.StudentCareerProfiles p JOIN acad.Students s ON s.StudentId = p.StudentId WHERE s.EmployeeId = @emp
                """, new { emp = me.EmployeeId });
            if (r.Stored is null) return Db_.NotFound("Résumé");
            var path = ChatFileEndpoints.Resolve(CampusEndpoints.Root(o.Value), r.Stored);
            return File.Exists(path) ? Results.File(path, "application/pdf", r.Name) : Db_.NotFound("Résumé");
        }).RequirePermission("placements.apply");

        // ---- Statistics --------------------------------------------------------------------------------------------------
        g.MapGet("/stats", async (Db db) =>
        {
            using var c = await db.OpenAsync();
            var totals = await c.QuerySingleAsync("""
                SELECT (SELECT COUNT(*) FROM acad.PlacementDrives WHERE Status <> 'CANCELLED' AND Status <> 'DRAFT') AS drives,
                       (SELECT COUNT(*) FROM acad.PlacementDrives WHERE Status = 'OPEN') AS openDrives,
                       (SELECT COUNT(*) FROM acad.Companies) AS companies,
                       (SELECT COUNT(DISTINCT StudentId) FROM acad.PlacementApplications WHERE Status <> 'WITHDRAWN') AS studentsApplied,
                       (SELECT COUNT(*) FROM acad.PlacementApplications WHERE Status <> 'WITHDRAWN') AS applications,
                       (SELECT COUNT(DISTINCT a.StudentId) FROM acad.PlacementApplications a JOIN acad.PlacementDrives d ON d.DriveId = a.DriveId
                          WHERE a.Status IN ('SELECTED', 'OFFER_ACCEPTED') AND d.JobType = 'FULL_TIME') AS studentsPlaced,
                       (SELECT COUNT(*) FROM acad.PlacementApplications WHERE Status IN ('SELECTED', 'OFFER_ACCEPTED', 'OFFER_DECLINED')) AS offers,
                       (SELECT MAX(OfferCtcLpa) FROM acad.PlacementApplications WHERE Status IN ('SELECTED', 'OFFER_ACCEPTED')) AS highestLpa,
                       (SELECT CAST(AVG(OfferCtcLpa) AS DECIMAL(6, 2)) FROM acad.PlacementApplications WHERE Status IN ('SELECTED', 'OFFER_ACCEPTED')) AS averageLpa
                """);
            var median = (await c.QueryAsync<decimal>("SELECT OfferCtcLpa FROM acad.PlacementApplications WHERE Status IN ('SELECTED', 'OFFER_ACCEPTED') AND OfferCtcLpa IS NOT NULL ORDER BY OfferCtcLpa")).ToList();
            var byCompany = await c.QueryAsync("""
                SELECT co.Name AS company, COUNT(a.ApplicationId) AS applications, SUM(CASE WHEN a.Status IN ('SELECTED', 'OFFER_ACCEPTED') THEN 1 ELSE 0 END) AS selected,
                       MAX(CASE WHEN a.Status IN ('SELECTED', 'OFFER_ACCEPTED') THEN a.OfferCtcLpa END) AS highestLpa
                FROM acad.Companies co JOIN acad.PlacementDrives d ON d.CompanyId = co.CompanyId LEFT JOIN acad.PlacementApplications a ON a.DriveId = d.DriveId AND a.Status <> 'WITHDRAWN'
                GROUP BY co.Name ORDER BY selected DESC, applications DESC
                """);
            var byCourse = await c.QueryAsync("""
                SELECT co.Code AS course, COUNT(DISTINCT s.StudentId) AS students,
                       COUNT(DISTINCT CASE WHEN a.Status IN ('SELECTED', 'OFFER_ACCEPTED') AND d.JobType = 'FULL_TIME' THEN s.StudentId END) AS placed
                FROM acad.Students s JOIN acad.Divisions dv ON dv.DivisionId = s.DivisionId JOIN acad.Courses co ON co.CourseId = dv.CourseId
                LEFT JOIN acad.PlacementApplications a ON a.StudentId = s.StudentId LEFT JOIN acad.PlacementDrives d ON d.DriveId = a.DriveId
                WHERE s.IsActive = 1 GROUP BY co.Code ORDER BY co.Code
                """);
            return Results.Ok(new { totals, medianLpa = median.Count == 0 ? (decimal?)null : median.Count % 2 == 1 ? median[median.Count / 2] : (median[median.Count / 2 - 1] + median[median.Count / 2]) / 2, byCompany, byCourse });
        }).RequireAnyPermission("placements.manage", "placements.view");

        return g;
    }

    // ---- Helpers -----------------------------------------------------------------------------------------------------------
    const string DriveSelect = """
        SELECT d.DriveId, d.PublicId, d.CompanyId, co.Name AS Company, d.RoleTitle, d.Description, d.JobType, d.CtcLpa, d.StipendPm, d.Location, d.MinPercent, d.MaxBacklogs,
               d.ApplyByDate, d.DriveDate, d.Status,
               (SELECT COUNT(*) FROM acad.PlacementApplications a WHERE a.DriveId = d.DriveId AND a.Status <> 'WITHDRAWN') AS Applicants,
               (SELECT COUNT(*) FROM acad.PlacementApplications a WHERE a.DriveId = d.DriveId AND a.Status IN ('SELECTED', 'OFFER_ACCEPTED')) AS Selected,
               (SELECT STRING_AGG(CONCAT(c2.Code, CASE WHEN e.YearOfStudy IS NULL THEN N'' ELSE CONCAT(N' Y', e.YearOfStudy) END), N', ')
                  FROM acad.DriveEligibility e JOIN acad.Courses c2 ON c2.CourseId = e.CourseId WHERE e.DriveId = d.DriveId) AS Courses
        FROM acad.PlacementDrives d JOIN acad.Companies co ON co.CompanyId = d.CompanyId
        """;

    sealed class DriveRow
    {
        public int DriveId { get; init; }
        public Guid PublicId { get; init; }
        public int CompanyId { get; init; }
        public string Company { get; init; } = "";
        public string RoleTitle { get; init; } = "";
        public string? Description { get; init; }
        public string JobType { get; init; } = "";
        public decimal? CtcLpa { get; init; }
        public decimal? StipendPm { get; init; }
        public string? Location { get; init; }
        public decimal? MinPercent { get; init; }
        public int? MaxBacklogs { get; init; }
        public DateTime ApplyByDate { get; init; }
        public DateTime? DriveDate { get; init; }
        public string Status { get; init; } = "";
        public int Applicants { get; init; }
        public int Selected { get; init; }
        public string? Courses { get; init; }

        public object ToJson(object? student) => new
        {
            id = PublicId, companyId = CompanyId, company = Company, roleTitle = RoleTitle, description = Description, jobType = JobType, ctcLpa = CtcLpa, stipendPm = StipendPm,
            location = Location, minPercent = MinPercent, maxBacklogs = MaxBacklogs, applyByDate = ApplyByDate.ToString("yyyy-MM-dd"), driveDate = DriveDate?.ToString("yyyy-MM-dd"),
            status = Status, applicants = Applicants, selected = Selected, courses = Courses, student,
        };
    }

    sealed record StudentInfo(int StudentId, int CourseId, int YearOfStudy, long? UserId, decimal? Percent, int Backlogs);

    static async Task<StudentInfo?> StudentAsync(IDbConnection c, long employeeId)
    {
        var s = await c.QuerySingleOrDefaultAsync<(int StudentId, int CourseId, int YearOfStudy, long? UserId)>("""
            SELECT s.StudentId, d.CourseId, CAST(d.YearOfStudy AS INT) AS YearOfStudy, (SELECT TOP (1) UserId FROM auth.Users u WHERE u.EmployeeId = s.EmployeeId AND u.IsActive = 1) AS UserId
            FROM acad.Students s JOIN acad.Divisions d ON d.DivisionId = s.DivisionId WHERE s.EmployeeId = @employeeId AND s.IsActive = 1
            """, new { employeeId });
        if (s.StudentId == 0) return null;
        var (pct, backlogs) = await AttendanceResultsEndpoints.StandingAsync(c, s.StudentId);
        return new StudentInfo(s.StudentId, s.CourseId, s.YearOfStudy, s.UserId, pct, backlogs);
    }

    /// <summary>Active students of the eligible courses (all students when the drive lists no course).</summary>
    static async Task<List<StudentInfo>> CandidateStudentsAsync(IDbConnection c, int driveId)
    {
        var rows = await c.QueryAsync<(int StudentId, int CourseId, int YearOfStudy, long? UserId)>("""
            SELECT s.StudentId, d.CourseId, CAST(d.YearOfStudy AS INT) AS YearOfStudy, (SELECT TOP (1) UserId FROM auth.Users u WHERE u.EmployeeId = s.EmployeeId AND u.IsActive = 1) AS UserId
            FROM acad.Students s JOIN acad.Divisions d ON d.DivisionId = s.DivisionId
            WHERE s.IsActive = 1 AND (NOT EXISTS (SELECT 1 FROM acad.DriveEligibility e WHERE e.DriveId = @driveId)
                  OR EXISTS (SELECT 1 FROM acad.DriveEligibility e WHERE e.DriveId = @driveId AND e.CourseId = d.CourseId AND (e.YearOfStudy IS NULL OR e.YearOfStudy = d.YearOfStudy)))
            """, new { driveId });
        var list = new List<StudentInfo>();
        foreach (var r in rows)
        {
            var (pct, backlogs) = await AttendanceResultsEndpoints.StandingAsync(c, r.StudentId);
            list.Add(new StudentInfo(r.StudentId, r.CourseId, r.YearOfStudy, r.UserId, pct, backlogs));
        }
        return list;
    }

    static async Task<bool> AcceptedFullTimeAsync(IDbConnection c, int studentId) =>
        await c.ExecuteScalarAsync<int>("""
            SELECT COUNT(*) FROM acad.PlacementApplications a JOIN acad.PlacementDrives d ON d.DriveId = a.DriveId
            WHERE a.StudentId = @studentId AND a.Status = 'OFFER_ACCEPTED' AND d.JobType = 'FULL_TIME'
            """, new { studentId }) > 0;

    static async Task<List<string>> IneligibleReasonsAsync(IDbConnection c, IClock clock, DriveRow d, StudentInfo st)
    {
        var reasons = new List<string>();
        var courses = (await c.QueryAsync<(int CourseId, int? YearOfStudy)>("SELECT CourseId, CAST(YearOfStudy AS INT) AS YearOfStudy FROM acad.DriveEligibility WHERE DriveId = @DriveId", new { d.DriveId })).ToList();
        if (courses.Count > 0 && !courses.Any(x => x.CourseId == st.CourseId && (x.YearOfStudy is null || x.YearOfStudy == st.YearOfStudy)))
            reasons.Add("Your course or year is not eligible");
        if (d.MinPercent is { } min)
        {
            if (st.Percent is null) reasons.Add($"Needs {min:0.##}% — you have no published results yet");
            else if (st.Percent < min) reasons.Add($"Needs {min:0.##}% — you have {st.Percent:0.##}%");
        }
        if (d.MaxBacklogs is { } max && st.Backlogs > max) reasons.Add($"At most {max} backlog(s) allowed — you have {st.Backlogs}");
        if (d.JobType == "FULL_TIME" && await AcceptedFullTimeAsync(c, st.StudentId)) reasons.Add("You have already accepted a full-time offer");
        if (d.Status == "OPEN" && d.ApplyByDate < Acad.TodayLocal(clock)) reasons.Add("The last date to apply has passed");
        return reasons;
    }

    sealed record Applicant(Guid Id, string RollNo, string Name, string Division, string? Email, string Status, int? RoundSeq, decimal? OfferCtcLpa, string? Remarks, DateTime AppliedUtc,
        bool HasResume, int StudentId)
    {
        public decimal? Percent { get; set; }
        public int Backlogs { get; set; }
    }

    static async Task<List<Applicant>> ApplicantsAsync(IDbConnection c, int driveId)
    {
        var list = (await c.QueryAsync<Applicant>($"""
            SELECT a.PublicId AS Id, s.RollNo, e.DisplayName AS Name, {Acad.DivisionLabelSql} AS Division, e.OfficialEmail AS Email, a.Status, a.CurrentRoundSeq AS RoundSeq, a.OfferCtcLpa, a.Remarks, a.AppliedUtc,
                   CAST(CASE WHEN p.ResumeStoredName IS NULL THEN 0 ELSE 1 END AS BIT) AS HasResume, s.StudentId
            FROM acad.PlacementApplications a JOIN acad.Students s ON s.StudentId = a.StudentId JOIN org.Employees e ON e.EmployeeId = s.EmployeeId
            JOIN acad.Divisions d ON d.DivisionId = s.DivisionId JOIN acad.Courses co ON co.CourseId = d.CourseId
            LEFT JOIN acad.StudentCareerProfiles p ON p.StudentId = s.StudentId
            WHERE a.DriveId = @driveId ORDER BY CASE a.Status WHEN 'WITHDRAWN' THEN 1 ELSE 0 END, s.RollNo
            """, new { driveId })).ToList();
        foreach (var a in list) (a.Percent, a.Backlogs) = await AttendanceResultsEndpoints.StandingAsync(c, a.StudentId);
        return list;
    }

    static async Task<List<long>> ApplicantUsersAsync(IDbConnection c, int driveId) =>
        (await c.QueryAsync<long>("""
            SELECT u.UserId FROM acad.PlacementApplications a JOIN acad.Students s ON s.StudentId = a.StudentId JOIN auth.Users u ON u.EmployeeId = s.EmployeeId AND u.IsActive = 1
            WHERE a.DriveId = @driveId AND a.Status <> 'WITHDRAWN'
            """, new { driveId })).ToList();

    static Task History(IDbConnection c, IDbTransaction tx, int applicationId, string status, int? roundSeq, string? remarks, long userId) =>
        c.ExecuteAsync("INSERT acad.PlacementApplicationHistory (ApplicationId, Status, RoundSeq, Remarks, ByUserId) VALUES (@applicationId, @status, @roundSeq, @remarks, @userId)",
            new { applicationId, status, roundSeq, remarks, userId }, tx);

    static async Task<(int Updated, IResult? Error)> UpdateStatusAsync(IDbConnection c, ChatPush push, IClock clock, HttpContext ctx, Guid[] ids, string? statusIn, int? roundSeq, string? remarksIn, decimal? offer)
    {
        var status = (statusIn ?? "").Trim().ToUpperInvariant();
        if (status is not ("SHORTLISTED" or "IN_PROCESS" or "SELECTED" or "REJECTED")) return (0, Problems.Create(400, "VALIDATION", "Status must be shortlisted, in process, selected or rejected."));
        if (offer is < 0 or > 1000) return (0, Problems.Create(400, "VALIDATION", "Enter the offer in lakhs per annum."));
        var remarks = string.IsNullOrWhiteSpace(remarksIn) ? null : remarksIn.Trim()[..Math.Min(500, remarksIn.Trim().Length)];
        var apps = (await c.QueryAsync<(int ApplicationId, int DriveId, string Status, string Company, string RoleTitle, decimal? CtcLpa, long? UserId)>("""
            SELECT a.ApplicationId, a.DriveId, a.Status, co.Name AS Company, d.RoleTitle, d.CtcLpa,
                   (SELECT TOP (1) u.UserId FROM acad.Students s JOIN auth.Users u ON u.EmployeeId = s.EmployeeId AND u.IsActive = 1 WHERE s.StudentId = a.StudentId) AS UserId
            FROM acad.PlacementApplications a JOIN acad.PlacementDrives d ON d.DriveId = a.DriveId JOIN acad.Companies co ON co.CompanyId = d.CompanyId
            WHERE a.PublicId IN @ids
            """, new { ids })).ToList();
        if (apps.Count == 0) return (0, Db_.NotFound("Application"));
        if (roundSeq is not null && apps.Select(a => a.DriveId).Distinct().Any(dr =>
                c.ExecuteScalar<int>("SELECT COUNT(*) FROM acad.DriveRounds WHERE DriveId = @dr AND Seq = @roundSeq", new { dr, roundSeq }) == 0))
            return (0, Problems.Create(400, "VALIDATION", "That round does not exist for this drive."));
        var open = apps.Where(a => a.Status is "APPLIED" or "SHORTLISTED" or "IN_PROCESS" or "SELECTED" or "REJECTED").ToList();
        if (open.Count == 0) return (0, Db_.Conflict("These applications were withdrawn or the offer was already answered."));
        var user = ctx.User.UserId();
        using (var tx = c.BeginTransaction())
        {
            foreach (var a in open)
            {
                await c.ExecuteAsync("""
                    UPDATE acad.PlacementApplications SET Status = @status, CurrentRoundSeq = COALESCE(@roundSeq, CurrentRoundSeq), Remarks = COALESCE(@remarks, Remarks),
                        OfferCtcLpa = CASE WHEN @status = 'SELECTED' THEN COALESCE(@offer, OfferCtcLpa, @CtcLpa) ELSE OfferCtcLpa END, UpdatedUtc = SYSUTCDATETIME()
                    WHERE ApplicationId = @ApplicationId
                    """, new { status, roundSeq, remarks, offer, a.CtcLpa, a.ApplicationId }, tx);
                await History(c, tx, a.ApplicationId, status, roundSeq, remarks, user);
            }
            await Audit.WriteAsync(c, "USER", user, "PLACEMENT_STATUS_CHANGED", "PlacementApplication", open.Count == 1 ? ids[0].ToString() : null,
                $"{open.Count} application(s) {status.ToLowerInvariant().Replace('_', ' ')}", ClientInfo.From(ctx).Ip, tx);
            tx.Commit();
        }
        foreach (var a in open.Where(a => a.UserId is not null))
        {
            var round = roundSeq is null ? null : await c.QuerySingleOrDefaultAsync<string?>("SELECT Name FROM acad.DriveRounds WHERE DriveId = @DriveId AND Seq = @roundSeq", new { a.DriveId, roundSeq });
            var text = status switch
            {
                "SHORTLISTED" => $"You are shortlisted by {a.Company}{(round is null ? "" : $" for {round}")}",
                "IN_PROCESS" => $"{a.Company}: you have moved to {round ?? "the next round"}",
                "SELECTED" => $"Congratulations! {a.Company} has selected you — accept or decline the offer",
                _ => $"{a.Company}: your application was not taken forward",
            };
            await Acad.NotifyAsync(c, push, clock, [a.UserId!.Value], "PLACEMENT", text, $"{a.RoleTitle}{(remarks is null ? "" : $" • {remarks}")}", "/academic/placements");
        }
        return (open.Count, null);
    }

    static async Task<IResult> SaveCompany(int? id, CompanyInput i, Db db, HttpContext ctx)
    {
        var v = new Validator();
        var name = v.Required("name", i.Name, 150, "Company name");
        var industry = v.Optional("industry", i.Industry, 100, "Industry");
        var website = v.Optional("website", i.Website, 200, "Website");
        if (website is not null && !(Uri.TryCreate(website, UriKind.Absolute, out var u) && (u.Scheme == Uri.UriSchemeHttps || u.Scheme == Uri.UriSchemeHttp))) v.Add("website", "Enter a full http(s):// link.");
        var contact = v.Optional("contactName", i.ContactName, 150, "Contact name");
        var email = v.Email("contactEmail", i.ContactEmail, "Contact email", required: false);
        var phone = v.Mobile("contactPhone", i.ContactPhone);
        if (!v.IsValid) return v.Problem();
        using var c = await db.OpenAsync();
        try
        {
            if (id is null)
            {
                var newId = await c.QuerySingleAsync<int>("""
                    INSERT acad.Companies (Name, Industry, Website, ContactName, ContactEmail, ContactPhone) OUTPUT inserted.CompanyId VALUES (@name, @industry, @website, @contact, @email, @phone)
                    """, new { name, industry, website, contact, email, phone });
                await Audit.WriteAsync(c, "USER", ctx.User.UserId(), "COMPANY_CREATED", "Company", newId.ToString(), $"Company added: {name}", ClientInfo.From(ctx).Ip);
                return Results.Json(new { id = newId }, statusCode: 201);
            }
            if (await c.ExecuteAsync("UPDATE acad.Companies SET Name = @name, Industry = @industry, Website = @website, ContactName = @contact, ContactEmail = @email, ContactPhone = @phone WHERE CompanyId = @id",
                new { name, industry, website, contact, email, phone, id }) == 0) return Db_.NotFound("Company");
            return Results.NoContent();
        }
        catch (Microsoft.Data.SqlClient.SqlException e) when (e.IsUniqueViolation()) { return Db_.Conflict("A company with this name already exists."); }
    }

    static async Task<IResult> SaveDrive(Guid? id, DriveInput i, Db db, HttpContext ctx)
    {
        var v = new Validator();
        if (i.CompanyId is null) v.Add("companyId", "Choose the company.");
        var role = v.Required("roleTitle", i.RoleTitle, 150, "Role");
        var description = v.Optional("description", i.Description, 4000, "Description");
        var jobType = (i.JobType ?? "FULL_TIME").Trim().ToUpperInvariant();
        if (jobType is not ("FULL_TIME" or "INTERNSHIP")) v.Add("jobType", "Full-time or internship.");
        var location = v.Optional("location", i.Location, 150, "Location");
        if (i.CtcLpa is < 0 or > 1000) v.Add("ctcLpa", "Enter the package in lakhs per annum.");
        if (i.StipendPm is < 0) v.Add("stipendPm", "Cannot be negative.");
        if (i.MinPercent is < 0 or > 100) v.Add("minPercent", "Between 0 and 100.");
        if (i.MaxBacklogs is < 0) v.Add("maxBacklogs", "Cannot be negative.");
        var applyBy = Acad.ParseDate(i.ApplyByDate);
        if (applyBy is null) v.Add("applyByDate", "Choose the last date to apply.");
        DateTime? driveDate = null;
        if (!string.IsNullOrWhiteSpace(i.DriveDate)) { driveDate = Acad.ParseDate(i.DriveDate); if (driveDate is null) v.Add("driveDate", "Enter the date as yyyy-mm-dd."); else if (driveDate < applyBy) v.Add("driveDate", "The drive date is before the last date to apply."); }
        var rounds = (i.Rounds ?? []).Where(r => !string.IsNullOrWhiteSpace(r.Name)).Select((r, k) => (Seq: k + 1, Name: r.Name!.Trim()[..Math.Min(100, r.Name!.Trim().Length)], Date: Acad.ParseDate(r.Date))).ToList();
        if (rounds.Count > 20) v.Add("rounds", "At most 20 rounds.");
        if (!v.IsValid) return v.Problem();
        using var c = await db.OpenAsync();
        if (await c.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM acad.Companies WHERE CompanyId = @CompanyId", new { i.CompanyId }) == 0) return Db_.NotFound("Company");
        var courseIds = (i.Courses ?? []).Select(x => x.CourseId).Distinct().ToArray();
        if (courseIds.Length > 0 && await c.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM acad.Courses WHERE CourseId IN @courseIds", new { courseIds }) != courseIds.Length) return Db_.NotFound("Course");
        var user = ctx.User.UserId();
        using var tx = c.BeginTransaction();
        int driveId; Guid publicId;
        if (id is null)
        {
            (driveId, publicId) = await c.QuerySingleAsync<(int, Guid)>("""
                INSERT acad.PlacementDrives (CompanyId, RoleTitle, Description, JobType, CtcLpa, StipendPm, Location, MinPercent, MaxBacklogs, ApplyByDate, DriveDate, CreatedByUserId)
                OUTPUT inserted.DriveId, inserted.PublicId
                VALUES (@CompanyId, @role, @description, @jobType, @CtcLpa, @StipendPm, @location, @MinPercent, @MaxBacklogs, @applyBy, @driveDate, @user)
                """, new { i.CompanyId, role, description, jobType, i.CtcLpa, i.StipendPm, location, i.MinPercent, i.MaxBacklogs, applyBy, driveDate, user }, tx);
        }
        else
        {
            var cur = await c.QuerySingleOrDefaultAsync<(int DriveId, string Status)>("SELECT DriveId, Status FROM acad.PlacementDrives WHERE PublicId = @id", new { id }, tx);
            if (cur.DriveId == 0) return Db_.NotFound("Drive");
            if (cur.Status is "COMPLETED" or "CANCELLED") return Db_.Conflict("A completed or cancelled drive cannot be edited.");
            await c.ExecuteAsync("""
                UPDATE acad.PlacementDrives SET CompanyId = @CompanyId, RoleTitle = @role, Description = @description, JobType = @jobType, CtcLpa = @CtcLpa, StipendPm = @StipendPm,
                    Location = @location, MinPercent = @MinPercent, MaxBacklogs = @MaxBacklogs, ApplyByDate = @applyBy, DriveDate = @driveDate
                WHERE DriveId = @DriveId
                """, new { i.CompanyId, role, description, jobType, i.CtcLpa, i.StipendPm, location, i.MinPercent, i.MaxBacklogs, applyBy, driveDate, cur.DriveId }, tx);
            (driveId, publicId) = (cur.DriveId, id.Value);
            await c.ExecuteAsync("DELETE FROM acad.DriveEligibility WHERE DriveId = @driveId", new { driveId }, tx);
            await c.ExecuteAsync("DELETE FROM acad.DriveRounds WHERE DriveId = @driveId", new { driveId }, tx);
        }
        foreach (var co in (i.Courses ?? []).DistinctBy(x => x.CourseId))
            await c.ExecuteAsync("INSERT acad.DriveEligibility (DriveId, CourseId, YearOfStudy) VALUES (@driveId, @CourseId, @YearOfStudy)", new { driveId, co.CourseId, co.YearOfStudy }, tx);
        foreach (var r in rounds)
            await c.ExecuteAsync("INSERT acad.DriveRounds (DriveId, Seq, Name, RoundDate) VALUES (@driveId, @Seq, @Name, @Date)", new { driveId, r.Seq, r.Name, r.Date }, tx);
        await Audit.WriteAsync(c, "USER", user, id is null ? "PLACEMENT_DRIVE_CREATED" : "PLACEMENT_DRIVE_UPDATED", "PlacementDrive", publicId.ToString(), $"Drive: {role}", ClientInfo.From(ctx).Ip, tx);
        tx.Commit();
        return id is null ? Results.Json(new { id = publicId }, statusCode: 201) : Results.NoContent();
    }
}
