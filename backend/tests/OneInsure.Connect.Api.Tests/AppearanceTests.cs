using System.Net;
using System.Net.Http.Json;
using System.Text.Json;

namespace OneInsure.Connect.Api.Tests;

/// <summary>25 Nov 2026 (V036): portal and chat theme saved to the account; each person sees and changes only their own.</summary>
[Collection(ApiCollection.Name)]
public sealed class AppearanceTests(ApiFixture fx)
{
    async Task<TestClient> SignedIn(string email)
    {
        var c = await fx.NewClientAsync();
        Assert.Equal(HttpStatusCode.OK, (await c.LoginAsync(email, ApiFixture.Password)).StatusCode);
        return c;
    }

    static async Task<HttpResponseMessage> Put(TestClient c, object body)
    {
        var req = new HttpRequestMessage(HttpMethod.Put, "/api/v1/account/appearance") { Content = JsonContent.Create(body) };
        req.Headers.Add("X-XSRF-TOKEN", c.Cookie("XSRF-TOKEN"));
        return await c.Http.SendAsync(req);
    }

    [Fact]
    public async Task Theme_is_saved_per_account_follows_to_a_second_device_and_rejects_unknown_values()
    {
        var laptop = await SignedIn("cana@test.invalid");
        var other = await SignedIn("cben@test.invalid");

        // Signed out: no access.
        var anon = await fx.NewClientAsync();
        Assert.Equal(HttpStatusCode.Unauthorized, (await anon.Http.GetAsync("/api/v1/account/appearance")).StatusCode);

        var look = new { mode = "dark", accent = "purple", wallpaper = "doodle", bubble = "green", text = "large" };
        Assert.Equal(HttpStatusCode.OK, (await Put(laptop, look)).StatusCode);
        // Changing it again updates the same row.
        var look2 = look with { accent = "teal" };
        Assert.Equal(HttpStatusCode.OK, (await Put(laptop, look2)).StatusCode);

        // A second device of the same person gets the same look.
        var phone = await SignedIn("cana@test.invalid");
        var got = await (await phone.Http.GetAsync("/api/v1/account/appearance")).Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("dark", got.GetProperty("mode").GetString());
        Assert.Equal("teal", got.GetProperty("accent").GetString());
        Assert.Equal("doodle", got.GetProperty("wallpaper").GetString());
        Assert.Equal("green", got.GetProperty("bubble").GetString());
        Assert.Equal("large", got.GetProperty("text").GetString());

        // Someone else does not see it (they have not chosen one: 204, the standard look) ...
        var ben = await other.Http.GetAsync("/api/v1/account/appearance");
        Assert.True(ben.StatusCode is HttpStatusCode.NoContent or HttpStatusCode.OK);
        if (ben.StatusCode == HttpStatusCode.OK)
            Assert.NotEqual("teal", (await ben.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("accent").GetString());

        // ... and unknown values or missing parts are refused.
        Assert.Equal(HttpStatusCode.BadRequest, (await Put(laptop, look with { mode = "neon" })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await Put(laptop, look with { wallpaper = "<script>" })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await Put(laptop, new { mode = "dark" })).StatusCode);

        // Without the anti-forgery header the change is refused.
        var noXsrf = await laptop.Http.PutAsJsonAsync("/api/v1/account/appearance", look);
        Assert.NotEqual(HttpStatusCode.OK, noXsrf.StatusCode);
    }
}
