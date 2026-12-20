using Dapper;
using OneInsure.Connect.Api.Infrastructure;
using OneInsure.Connect.Api.Security;

namespace OneInsure.Connect.Api.Auth;

/// <summary>
/// Portal and chat appearance (25 Nov 2026, V036). Each person reads and changes only their own look; it is kept in
/// auth.UserAppearance so it follows them to every device. Values outside the fixed lists are refused.
/// GET returns 204 when the person has never changed it (the browser then keeps the standard look).
/// </summary>
public static class AppearanceEndpoints
{
    public static readonly string[] Modes = ["light", "dark", "system"];
    public static readonly string[] Accents = ["blue", "teal", "purple", "green", "rose", "orange"];
    public static readonly string[] Wallpapers = ["plain", "doodle", "sky", "mint", "sand", "lavender", "night"];
    public static readonly string[] Bubbles = ["blue", "green", "teal", "purple", "pink", "graphite"];
    public static readonly string[] TextSizes = ["small", "medium", "large"];

    public sealed record AppearanceDto(string Mode, string Accent, string Wallpaper, string Bubble, string Text);
    sealed record Row(string Mode, string Accent, string Wallpaper, string Bubble, string ChatTextSize);

    public static RouteGroupBuilder MapAppearanceEndpoints(this RouteGroupBuilder api)
    {
        var account = api.MapGroup("/account").RequireSession();
        account.MapGet("/appearance", Get);
        account.MapPut("/appearance", Put);
        return api;
    }

    static async Task<IResult> Get(Db db, HttpContext ctx)
    {
        using var c = await db.OpenAsync();
        var r = await c.QuerySingleOrDefaultAsync<Row>(
            "SELECT Mode, Accent, Wallpaper, Bubble, ChatTextSize FROM auth.UserAppearance WHERE UserId = @u", new { u = ctx.User.UserId() });
        return r is null ? Results.NoContent() : Results.Ok(new AppearanceDto(r.Mode, r.Accent, r.Wallpaper, r.Bubble, r.ChatTextSize));
    }

    static async Task<IResult> Put(AppearanceDto? input, Db db, HttpContext ctx)
    {
        if (input is null
            || !Modes.Contains(input.Mode) || !Accents.Contains(input.Accent) || !Wallpapers.Contains(input.Wallpaper)
            || !Bubbles.Contains(input.Bubble) || !TextSizes.Contains(input.Text))
            return Results.BadRequest(new { code = "VALIDATION", message = "That theme choice is not available." });
        using var c = await db.OpenAsync();
        await c.ExecuteAsync("""
            MERGE auth.UserAppearance WITH (HOLDLOCK) AS t
            USING (SELECT @u AS UserId) AS s ON t.UserId = s.UserId
            WHEN MATCHED THEN UPDATE SET Mode = @Mode, Accent = @Accent, Wallpaper = @Wallpaper, Bubble = @Bubble, ChatTextSize = @Text, UpdatedUtc = SYSUTCDATETIME()
            WHEN NOT MATCHED THEN INSERT (UserId, Mode, Accent, Wallpaper, Bubble, ChatTextSize) VALUES (@u, @Mode, @Accent, @Wallpaper, @Bubble, @Text);
            """, new { u = ctx.User.UserId(), input.Mode, input.Accent, input.Wallpaper, input.Bubble, input.Text });
        return Results.Ok(input);
    }
}
