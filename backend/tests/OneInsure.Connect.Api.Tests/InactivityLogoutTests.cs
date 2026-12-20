using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Dapper;
using Microsoft.Data.SqlClient;
using Microsoft.Extensions.DependencyInjection;
using OneInsure.Connect.Api.Security;

namespace OneInsure.Connect.Api.Tests;

/// <summary>
/// 25 Nov 2026: the daily 23:30 sign-out is replaced by a 10-day inactivity sign-out, enforced by the server.
/// Activity (POST /auth/activity, sign-in) moves the deadline; background requests do not.
/// </summary>
[Collection(ApiCollection.Name)]
public sealed class InactivityLogoutTests(ApiFixture fx)
{
    static async Task<JsonElement> Json(HttpResponseMessage r) => await r.Content.ReadFromJsonAsync<JsonElement>();

    async Task<TestClient> SignedIn(string email)
    {
        var c = await fx.NewClientAsync();
        Assert.Equal(HttpStatusCode.OK, (await c.LoginAsync(email, ApiFixture.Password)).StatusCode);
        return c;
    }

    async Task<(DateTime Expires, DateTime? Activity, DateTime Absolute, string? Reason)> Latest(string email)
    {
        await using var c = new SqlConnection(fx.ConnectionString);
        return await c.QuerySingleAsync<(DateTime, DateTime?, DateTime, string?)>("""
            SELECT TOP 1 s.ExpiresUtc, s.LastActivityUtc, s.AbsoluteExpiryUtc, s.RevokedReason FROM auth.UserSessions s
            JOIN auth.Users u ON u.UserId = s.UserId WHERE u.Email = @email ORDER BY s.CreatedUtc DESC
            """, new { email });
    }

    async Task Exec(string sql, object p)
    {
        await using var c = new SqlConnection(fx.ConnectionString);
        await c.ExecuteAsync(sql, p);
    }

    [Fact]
    public async Task No_daily_cutoff_sessions_last_while_used_and_end_after_10_days_without_activity()
    {
        const string ana = "cana@test.invalid", ben = "cben@test.invalid";
        var a = await SignedIn(ana);
        var b = await SignedIn(ben);

        // Sign-in = activity: deadline 10 days ahead, no daily cutoff, persistent cookie well beyond 23:30.
        var s0 = await Latest(ana);
        Assert.NotNull(s0.Activity);
        Assert.InRange(s0.Expires, DateTime.UtcNow.AddDays(10).AddMinutes(-2), DateTime.UtcNow.AddDays(10).AddMinutes(2));
        Assert.True(s0.Absolute > DateTime.UtcNow.AddDays(300));
        var info = await Json(await a.Http.GetAsync("/api/v1/auth/session"));
        Assert.Equal(JsonValueKind.Null, info.GetProperty("dailyLogoutUtc").ValueKind);
        Assert.Equal(10, info.GetProperty("inactivityDays").GetInt32());
        Assert.Equal(10 * 1440, info.GetProperty("idleMinutes").GetInt32());

        // Background requests (polling) do not extend the deadline...
        await Exec("""
            UPDATE s SET ExpiresUtc = DATEADD(DAY, 1, SYSUTCDATETIME()), LastActivityUtc = DATEADD(DAY, -9, SYSUTCDATETIME()), LastSeenUtc = DATEADD(MINUTE, -5, SYSUTCDATETIME())
            FROM auth.UserSessions s JOIN auth.Users u ON u.UserId = s.UserId WHERE u.Email = @ana AND s.RevokedUtc IS NULL
            """, new { ana });
        Assert.Equal(HttpStatusCode.OK, (await a.Http.GetAsync("/api/v1/auth/me")).StatusCode);
        Assert.InRange((await Latest(ana)).Expires, DateTime.UtcNow.AddHours(23), DateTime.UtcNow.AddHours(25));

        // ...real activity does: a new 10-day deadline and a renewed cookie.
        var act = await a.PostAsync("/api/v1/auth/activity", new { });
        Assert.Equal(HttpStatusCode.OK, act.StatusCode);
        Assert.Contains(act.Headers.GetValues("Set-Cookie"), h => h.StartsWith("oic_session=") && h.Contains("expires=", StringComparison.OrdinalIgnoreCase));
        var s1 = await Latest(ana);
        Assert.InRange(s1.Expires, DateTime.UtcNow.AddDays(10).AddMinutes(-2), DateTime.UtcNow.AddDays(10).AddMinutes(2));
        Assert.InRange(s1.Activity!.Value, DateTime.UtcNow.AddMinutes(-2), DateTime.UtcNow.AddMinutes(2));

        // 10 days without activity: refused with the inactivity message, recorded as INACTIVITY, cookie removed.
        await Exec("""
            UPDATE s SET ExpiresUtc = DATEADD(MINUTE, -1, SYSUTCDATETIME()), LastActivityUtc = DATEADD(MINUTE, -14401, SYSUTCDATETIME())
            FROM auth.UserSessions s JOIN auth.Users u ON u.UserId = s.UserId WHERE u.Email = @ana AND s.RevokedUtc IS NULL
            """, new { ana });
        var gone = await a.Http.GetAsync("/api/v1/auth/me");
        Assert.Equal(HttpStatusCode.Unauthorized, gone.StatusCode);
        var problem = await Json(gone);
        Assert.Equal("SESSION_INACTIVE", problem.GetProperty("code").GetString());
        Assert.Contains("10 days of inactivity", problem.GetProperty("detail").GetString());
        Assert.Equal("INACTIVITY", (await Latest(ana)).Reason);
        // Every later request with that cookie gets the same reason (parallel requests, opening the portal again).
        var again1 = await a.Http.GetAsync("/api/v1/auth/session");
        Assert.Equal("SESSION_INACTIVE", (await Json(again1)).GetProperty("code").GetString());
        Assert.Equal(HttpStatusCode.Unauthorized, (await a.Http.GetAsync("/api/v1/dashboard/summary")).StatusCode);

        // Someone else is not affected, and signing in again starts a fresh 10 days.
        Assert.Equal(HttpStatusCode.OK, (await b.Http.GetAsync("/api/v1/auth/me")).StatusCode);
        var again = await SignedIn(ana);
        Assert.Equal(HttpStatusCode.OK, (await again.Http.GetAsync("/api/v1/auth/me")).StatusCode);
        Assert.InRange((await Latest(ana)).Expires, DateTime.UtcNow.AddDays(10).AddMinutes(-2), DateTime.UtcNow.AddDays(10).AddMinutes(2));

        // The background sweep records unused sessions as ended too (without waiting for a request).
        await Exec("""
            UPDATE s SET ExpiresUtc = DATEADD(MINUTE, -1, SYSUTCDATETIME())
            FROM auth.UserSessions s JOIN auth.Users u ON u.UserId = s.UserId WHERE u.Email = @ben AND s.RevokedUtc IS NULL
            """, new { ben });
        Assert.True(await fx.Factory.Services.GetRequiredService<DailyLogoutService>().RunOnceAsync(CancellationToken.None) >= 1);
        Assert.Equal("INACTIVITY", (await Latest(ben)).Reason);
        Assert.Equal(HttpStatusCode.Unauthorized, (await b.Http.GetAsync("/api/v1/auth/me")).StatusCode);
    }
}
