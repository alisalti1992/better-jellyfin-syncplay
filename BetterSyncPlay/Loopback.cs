using System.Net;
using System.Net.Http.Headers;
using System.Text.RegularExpressions;
using MediaBrowser.Controller;
using MediaBrowser.Controller.Security;

namespace BetterSyncPlay;

/// <summary>
/// Calls this same Jellyfin server over the loopback interface. The API key stays here: it is added on the way in
/// and removed from every playlist on the way out, so people in a party never see it.
/// </summary>
public sealed partial class Loopback(IServerApplicationHost host, IAuthenticationManager auth) : IDisposable
{
    private const string KeyName = "Better SyncPlay";
    private readonly SemaphoreSlim _gate = new(1, 1);
    private readonly HttpClient _http = new(new SocketsHttpHandler
    {
        AutomaticDecompression = DecompressionMethods.None,
        PooledConnectionLifetime = TimeSpan.FromMinutes(10),
        SslOptions = { RemoteCertificateValidationCallback = (_, _, _, _) => true }
    })
    { Timeout = TimeSpan.FromMinutes(3) };

    private string? _key;

    public static string StripKey(string text) => KeyPattern().Replace(text, string.Empty);

    public async Task<HttpResponseMessage> Send(HttpMethod method, string pathAndQuery, string deviceId, HttpContent? body, string? range, CancellationToken ct)
    {
        var res = await SendOnce(method, pathAndQuery, deviceId, body, range, ct).ConfigureAwait(false);
        if (res.StatusCode == HttpStatusCode.Unauthorized && body is null)
        {
            // The key was deleted in the dashboard: make a new one.
            _key = null;
            res.Dispose();
            res = await SendOnce(method, pathAndQuery, deviceId, body, range, ct).ConfigureAwait(false);
        }

        return res;
    }

    public void Dispose()
    {
        _http.Dispose();
        _gate.Dispose();
    }

    [GeneratedRegex("(?i)(?<=[?&])(api_?key)=[^&\\s\"]*&?")]
    private static partial Regex KeyPattern();

    private async Task<HttpResponseMessage> SendOnce(HttpMethod method, string pathAndQuery, string deviceId, HttpContent? body, string? range, CancellationToken ct)
    {
        var key = await Key().ConfigureAwait(false);
        var root = host.GetApiUrlForLocalAccess(IPAddress.Loopback, false).TrimEnd('/');
        var req = new HttpRequestMessage(method, root + "/" + pathAndQuery.TrimStart('/')) { Content = body };
        req.Headers.TryAddWithoutValidation("Authorization", $"MediaBrowser Client=\"Better SyncPlay\", Device=\"Watch party\", DeviceId=\"{deviceId}\", Version=\"1\", Token=\"{key}\"");
        if (range is not null && RangeHeaderValue.TryParse(range, out var r))
        {
            req.Headers.Range = r;
        }

        return await _http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ct).ConfigureAwait(false);
    }

    private async Task<string> Key()
    {
        if (_key is not null)
        {
            return _key;
        }

        await _gate.WaitAsync().ConfigureAwait(false);
        try
        {
            var found = (await auth.GetApiKeys().ConfigureAwait(false)).FirstOrDefault(k => k.AppName == KeyName);
            if (found is null)
            {
                await auth.CreateApiKey(KeyName).ConfigureAwait(false);
                found = (await auth.GetApiKeys().ConfigureAwait(false)).First(k => k.AppName == KeyName);
            }

            return _key = found.AccessToken;
        }
        finally
        {
            _gate.Release();
        }
    }
}
