using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace MultiImageClient;

public class UiAuthSecurityTests
{
    [Fact]
    public void VersionTwoHashAuthenticatesAndProducesRevocableCookie()
    {
        WithAuthFile(
            BuildVersionTwo("alice", "correct horse battery staple"),
            auth =>
            {
                Assert.True(auth.TryLogin(
                    "alice",
                    "correct horse battery staple",
                    "127.0.0.1",
                    out var cookie,
                    out var error));
                Assert.Equal("", error);
                Assert.True(auth.TryValidateCookie(cookie, out var username));
                Assert.Equal("alice", username);
                Assert.False(auth.TryLogin(
                    "alice",
                    "wrong",
                    "127.0.0.2",
                    out _,
                    out _));
            });
    }

    [Fact]
    public void CookieDiesWhenPasswordHashChanges()
    {
        var first = BuildVersionTwo("alice", "correct horse battery staple");
        var second = BuildVersionTwo("alice", "a different passphrase");
        string cookie = "";
        WithAuthFile(first, auth =>
        {
            Assert.True(auth.TryLogin(
                "alice",
                "correct horse battery staple",
                "127.0.0.1",
                out cookie,
                out _));
        });
        WithAuthFile(second, auth =>
        {
            Assert.False(auth.TryValidateCookie(cookie, out _));
            Assert.True(auth.TryLogin(
                "alice",
                "a different passphrase",
                "127.0.0.1",
                out var next,
                out _));
            Assert.True(auth.TryValidateCookie(next, out var username));
            Assert.Equal("alice", username);
        });
    }

    [Fact]
    public void CookieDiesWhenSecretChanges()
    {
        var first = BuildVersionTwo("alice", "correct horse battery staple", "0123456789abcdef0123456789abcdef");
        var second = BuildVersionTwo("alice", "correct horse battery staple", "ffffffffffffffffffffffffffffffff");
        string cookie = "";
        WithAuthFile(first, auth =>
        {
            Assert.True(auth.TryLogin(
                "alice",
                "correct horse battery staple",
                "127.0.0.1",
                out cookie,
                out _));
        });
        WithAuthFile(second, auth =>
        {
            Assert.False(auth.TryValidateCookie(cookie, out _));
        });
    }

    [Fact]
    public void PlaintextVersionOneFileFailsClosed()
    {
        const string json = """
            {
              "enabled": true,
              "secret": "0123456789abcdef0123456789abcdef",
              "accounts": [
                { "username": "alice", "password": "plaintext" }
              ]
            }
            """;

        AssertAuthFileRejected(json);
    }

    [Fact]
    public void ConfiguredDisabledFileFailsClosed()
    {
        var json = BuildVersionTwo("alice", "password").Replace(
            "\"enabled\":true",
            "\"enabled\":false",
            StringComparison.Ordinal);

        AssertAuthFileRejected(json);
    }

    [Fact]
    public void UnknownAuthFieldsFailClosed()
    {
        var json = BuildVersionTwo("alice", "password").Replace(
            "\"version\":2",
            "\"version\":2,\"unexpected\":true",
            StringComparison.Ordinal);

        AssertAuthFileRejected(json);
    }

    [Fact]
    public void DuplicateAuthFieldsFailClosed()
    {
        var json = BuildVersionTwo("alice", "password").Replace(
            "\"version\":2",
            "\"version\":2,\"version\":2",
            StringComparison.Ordinal);

        AssertAuthFileRejected(json);
    }

    [Fact]
    public void WrongCaseAuthFieldsFailClosed()
    {
        var json = BuildVersionTwo("alice", "password").Replace(
            "\"version\":2",
            "\"Version\":2",
            StringComparison.Ordinal);

        AssertAuthFileRejected(json);
    }

    [Fact]
    public void WeakHashIterationCountFailsClosed()
    {
        var json = BuildVersionTwo("alice", "password").Replace(
            "$600000$",
            "$1$",
            StringComparison.Ordinal);

        AssertAuthFileRejected(json);
    }

    [Fact]
    public void OwnerDeviceTokenRedeemsOnceAndProducesLiveAuthBoundCookie()
    {
        var first = BuildVersionTwo(UiLoginLinks.OwnerLogin, "correct horse battery staple");
        var rotated = BuildVersionTwo(UiLoginLinks.OwnerLogin, "new owner passphrase");
        var now = new DateTime(2026, 12, 16, 18, 0, 0, DateTimeKind.Utc);
        var redeemedCookie = "";

        WithAuthFile(first, auth =>
        {
            var issued = auth.IssueOwnerDeviceToken(now);
            Assert.StartsWith(UiAuth.OwnerDeviceTokenPrefix, issued.Token, StringComparison.Ordinal);
            Assert.Equal(UiAuth.OwnerDeviceTokenPrefix.Length + 43, issued.Token.Length);
            Assert.Equal(now + UiAuth.OwnerDeviceTokenTtl, issued.ExpiresAtUtc);

            Assert.True(auth.TryRedeemOwnerDeviceToken(
                issued.Token,
                "198.51.100.10",
                out redeemedCookie,
                out var error,
                now.AddMinutes(4)));
            Assert.Equal("", error);
            Assert.True(auth.TryValidateCookie(redeemedCookie, out var username));
            Assert.Equal(UiLoginLinks.OwnerLogin, username);

            // Second redemption must fail (single-use burn).
            Assert.False(auth.TryRedeemOwnerDeviceToken(
                issued.Token,
                "198.51.100.10",
                out _,
                out var reuseError,
                now.AddMinutes(4).AddSeconds(5)));
            Assert.Contains("invalid, expired, or already used", reuseError, StringComparison.OrdinalIgnoreCase);
        });

        // Rotating the owner's password hash in auth.json invalidates the redeemed cookie.
        WithAuthFile(rotated, auth =>
        {
            Assert.False(auth.TryValidateCookie(redeemedCookie, out _));
        });
    }

    [Fact]
    public void OwnerDeviceTokenExpiresReplacesRevokesAndThrottles()
    {
        var now = new DateTime(2026, 12, 16, 18, 0, 0, DateTimeKind.Utc);
        WithAuthFile(BuildVersionTwo(UiLoginLinks.OwnerLogin, "passphrase"), auth =>
        {
            // Expiry after 5 minutes.
            var expired = auth.IssueOwnerDeviceToken(now);
            Assert.False(auth.TryRedeemOwnerDeviceToken(
                expired.Token,
                "198.51.100.20",
                out _,
                out _,
                now + UiAuth.OwnerDeviceTokenTtl + TimeSpan.FromSeconds(1)));

            // Minting a second token invalidates the first pending token.
            var first = auth.IssueOwnerDeviceToken(now);
            var second = auth.IssueOwnerDeviceToken(now.AddSeconds(10));
            Assert.False(auth.TryRedeemOwnerDeviceToken(first.Token, "198.51.100.21", out _, out _, now.AddSeconds(15)));
            Assert.True(auth.TryRedeemOwnerDeviceToken(second.Token, "198.51.100.22", out _, out _, now.AddSeconds(20)));

            // Explicit revocation burns the pending token.
            var toRevoke = auth.IssueOwnerDeviceToken(now);
            Assert.True(auth.RevokeOwnerDeviceToken());
            Assert.False(auth.RevokeOwnerDeviceToken());
            Assert.False(auth.TryRedeemOwnerDeviceToken(toRevoke.Token, "198.51.100.23", out _, out _, now.AddSeconds(5)));

            // Per-IP throttling blocks brute-force guesses without burning the valid token.
            var active = auth.IssueOwnerDeviceToken(now);
            const string attackerIp = "198.51.100.99";
            var wrongToken = UiAuth.OwnerDeviceTokenPrefix + new string('A', 43);
            for (var i = 0; i < 10; i++)
            {
                Assert.False(auth.TryRedeemOwnerDeviceToken(wrongToken, attackerIp, out _, out _, now.AddSeconds(i)));
            }
            Assert.False(auth.TryRedeemOwnerDeviceToken(active.Token, attackerIp, out _, out var throttleError, now.AddSeconds(20)));
            Assert.Contains("Too many failed attempts", throttleError, StringComparison.OrdinalIgnoreCase);
            // Legitimate device on another IP can still redeem the unburned token.
            Assert.True(auth.TryRedeemOwnerDeviceToken(active.Token, "198.51.100.24", out _, out _, now.AddSeconds(25)));
        });
    }

    [Fact]
    public void OwnerDeviceTokenFailsClosedWithoutOwnerAccount()
    {
        WithAuthFile(BuildVersionTwo("alice", "passphrase"), auth =>
        {
            Assert.Throws<InvalidOperationException>(() => auth.IssueOwnerDeviceToken());
        });
    }

    private static string BuildVersionTwo(
        string username,
        string password,
        string secret = "0123456789abcdef0123456789abcdef")
    {
        var salt = Enumerable.Range(0, 16).Select(value => (byte)value).ToArray();
        var hash = Rfc2898DeriveBytes.Pbkdf2(
            password,
            salt,
            UiAuth.Pbkdf2Iterations,
            HashAlgorithmName.SHA256,
            UiAuth.Pbkdf2HashBytes);
        return JsonSerializer.Serialize(new
        {
            version = 2,
            enabled = true,
            secret,
            accounts = new[]
            {
                new
                {
                    username,
                    passwordHash = $"{UiAuth.PasswordHashPrefix}${UiAuth.Pbkdf2Iterations}$"
                        + Convert.ToBase64String(salt)
                        + "$"
                        + Convert.ToBase64String(hash),
                },
            },
        });
    }

    private static void AssertAuthFileRejected(string json)
    {
        var path = WriteTemporaryAuthFile(json);
        try
        {
            Assert.Throws<InvalidOperationException>(
                () => UiAuth.CreateFromSettings(new Settings { UiAuthFilePath = path }));
        }
        finally
        {
            File.Delete(path);
        }
    }

    private static void WithAuthFile(string json, Action<UiAuth> assertion)
    {
        var path = WriteTemporaryAuthFile(json);
        try
        {
            var auth = UiAuth.CreateFromSettings(
                new Settings { UiAuthFilePath = path });
            Assert.NotNull(auth);
            assertion(auth);
        }
        finally
        {
            File.Delete(path);
        }
    }

    private static string WriteTemporaryAuthFile(string json)
    {
        var path = Path.Combine(
            Path.GetTempPath(),
            $"multi-image-client-auth-{Guid.NewGuid():N}.json");
        File.WriteAllText(path, json, Encoding.UTF8);
        return path;
    }
}
