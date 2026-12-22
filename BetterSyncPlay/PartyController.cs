using System.Reflection;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Jellyfin.Data.Enums;
using MediaBrowser.Controller.Entities;
using MediaBrowser.Controller.Entities.TV;
using MediaBrowser.Controller.Library;
using MediaBrowser.Model.Dto;
using MediaBrowser.Model.Entities;
using MediaBrowser.Model.MediaInfo;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.Mvc;

namespace BetterSyncPlay;

public record CreateRequest(Guid ItemId, double PositionMs, bool? AllowGuests, bool? EveryoneControls);

public record JoinRequest(string? Name, string? HostKey);

public record CommandRequest(string Type, double? PosMs);

public record SettingsRequest(bool? EveryoneControls, bool? WaitForAll, bool? AllowGuests);

public record ReportRequest(int Epoch, bool Ready, bool Busy, double? Drift, string? Watching);

public record CapsDto(string[] Video, string[] Audio, bool TenBit, bool Hdr);

public record PlayRequest(string VersionId, int? AudioIndex, int? BurnIndex, int? MaxBitrate, bool ForceHls, CapsDto Caps);

[ApiController]
[Route("Together")]
public partial class PartyController(
    PartyManager parties,
    OffsetFinder offsets,
    Loopback loopback,
    ILibraryManager library,
    IUserManager users,
    IMediaSourceManager sources) : ControllerBase
{
    private static readonly Dictionary<string, string> Types = new()
    {
        [".js"] = "text/javascript; charset=utf-8",
        [".css"] = "text/css; charset=utf-8",
        [".html"] = "text/html; charset=utf-8",
        [".svg"] = "image/svg+xml"
    };

    [HttpGet("assets/{name}")]
    [AllowAnonymous]
    public ActionResult Asset(string name)
    {
        var s = Assembly.GetExecutingAssembly().GetManifestResourceStream("BetterSyncPlay.Web." + name);
        if (s is null || name == "config.html" || !Types.TryGetValue(Path.GetExtension(name), out var type))
        {
            return NotFound();
        }

        Response.Headers.CacheControl = Request.Query.ContainsKey("v") ? "public, max-age=31536000, immutable" : "no-cache";
        if (name == "client.js")
        {
            using var r = new StreamReader(s);
            Response.Headers.CacheControl = "no-cache";
            var c = Plugin.Instance?.Configuration ?? new PluginConfiguration();
            return Content(r.ReadToEnd().Replace("__REPLACE__", c.ReplaceSyncPlay ? "true" : "false", StringComparison.Ordinal).Replace("__THREE__", c.ThreeD ? "true" : "false", StringComparison.Ordinal)
                .Replace("__V__", typeof(Plugin).Assembly.GetName().Version!.ToString(), StringComparison.Ordinal), type);
        }

        return File(s, type);
    }

    [HttpGet("p/{code}")]
    [AllowAnonymous]
    public ActionResult Page(string code)
    {
        using var r = new StreamReader(Assembly.GetExecutingAssembly().GetManifestResourceStream("BetterSyncPlay.Web.party.html")!);
        Response.Headers.CacheControl = "no-cache";
        Response.Headers["Referrer-Policy"] = "no-referrer";
        Response.Headers["X-Robots-Tag"] = "noindex";
        return Content(r.ReadToEnd().Replace("__V__", typeof(Plugin).Assembly.GetName().Version!.ToString(), StringComparison.Ordinal), "text/html; charset=utf-8");
    }

    [HttpGet("time")]
    [AllowAnonymous]
    public ActionResult Time()
    {
        Response.Headers.CacheControl = "no-store";
        return Ok(new { now = Clock.Now });
    }

    [HttpPost("Parties")]
    [Authorize]
    public ActionResult Create([FromBody] CreateRequest req)
    {
        var user = CurrentUser();
        if (user is null)
        {
            return Unauthorized();
        }

        var item = library.GetItemById<BaseItem>(req.ItemId, user);
        if (item is not Video video)
        {
            return BadRequest("Pick a film or an episode.");
        }

        // Asking twice for the same film gives the same link, with the position where the party stopped.
        var owner = user.Id.ToString("N");
        if (parties.All().FirstOrDefault(p => p.OwnerId == owner && p.ItemId == item.Id) is { } running)
        {
            running.Settings(req.EveryoneControls, null, req.AllowGuests);
            return Ok(new { code = running.Code, hostKey = running.HostKey });
        }

        var party = parties.Create(owner, user.Username);
        party.SetItem(item.Id, TitleOf(item), Ms(item.RunTimeTicks), Math.Max(0, req.PositionMs));
        party.Settings(req.EveryoneControls ?? true, true, req.AllowGuests ?? false);
        _ = Versions(video);
        return Ok(new { code = party.Code, hostKey = party.HostKey });
    }

    [HttpGet("Parties")]
    [Authorize]
    public ActionResult Mine()
    {
        var id = CurrentUser()?.Id.ToString("N");
        return Ok(parties.All().Where(p => id is not null && p.OwnerId == id).OrderByDescending(p => p.Members.Count).ThenByDescending(p => p.IdleSince)
            .Select(p => new { code = p.Code, title = p.Title, itemId = p.ItemId.ToString("N"), hostKey = p.HostKey, names = p.Names, allowGuests = p.AllowGuests, positionMs = p.Position(), durationMs = p.DurationMs }));
    }

    [HttpDelete("Parties/{code}")]
    [Authorize]
    public ActionResult Delete(string code)
    {
        var user = CurrentUser();
        if (user is null || parties.Get(code) is not { } p || (p.OwnerId != user.Id.ToString("N") && !User.IsInRole("Administrator")))
        {
            return NotFound();
        }

        Finish(p);
        return NoContent();
    }

    [HttpGet("p/{code}/image/{kind}")]
    [AllowAnonymous]
    public async Task<ActionResult> Image(string code, string kind)
    {
        if (parties.Get(code) is not { } p || library.GetItemById(p.ItemId) is not { } item)
        {
            return NotFound();
        }

        // An episode borrows the pictures of its series.
        BaseItem? series = item is Episode e ? e.Series : null;
        var found = kind switch
        {
            "poster" => (Item: series ?? item, Type: ImageType.Primary, Width: 480),
            "backdrop" => (Item: item.HasImage(ImageType.Backdrop) || series is null ? item : series, Type: ImageType.Backdrop, Width: 1920),
            _ => (Item: null, Type: ImageType.Primary, Width: 0)
        };
        if (found.Item is null || !found.Item.HasImage(found.Type))
        {
            return NotFound();
        }

        return await Forward($"Items/{found.Item.Id:N}/Images/{found.Type}?maxWidth={found.Width}&quality=85", "bsp-images", "public, max-age=3600").ConfigureAwait(false);
    }

    [HttpGet("p/{code}/info")]
    [AllowAnonymous]
    public ActionResult Info(string code)
    {
        var p = parties.Get(code);
if (p is null)
        {
            return NotFound();
        }

        var user = CurrentUser();
        var item = library.GetItemById(p.ItemId);
        return Ok(new
        {
            title = p.Title,
            owner = p.HostName ?? Shown(p.OwnerName) ?? "A friend",
            names = p.Names,
            guests = p.AllowGuests,
            signedIn = user is not null,
            user = Shown(user?.Username),
            durationMs = p.DurationMs,
            genres = (item is Episode e ? e.Series?.Genres : item?.Genres)?.Take(3) ?? [],
            overview = item?.Overview
        });
    }

    [HttpPost("p/{code}/join")]
    [AllowAnonymous]
    public ActionResult Join(string code, [FromBody] JoinRequest req)
    {
        var p = parties.Get(code);
        if (p is null)
        {
            return NotFound();
        }

        var user = CurrentUser();
        if (user is null && !p.AllowGuests && !(req.HostKey is not null && req.HostKey == p.HostKey))
        {
            return Unauthorized();
        }

        if (p.Members.Count >= 50)
        {
            return StatusCode(StatusCodes.Status429TooManyRequests);
        }

        var host = req.HostKey is not null && req.HostKey == p.HostKey;
        var m = p.Join(string.IsNullOrWhiteSpace(req.Name) ? Shown(user?.Username) ?? "Guest" : req.Name, host);
        return Ok(new { key = m.Key, id = m.Id, name = m.Name, host });
    }

    [HttpGet("p/{code}/{key}/events")]
    [AllowAnonymous]
    public async Task Events(string code, string key)
    {
        if (!Who(code, key, out var p, out var m))
        {
            Response.StatusCode = StatusCodes.Status404NotFound;
            return;
        }

        HttpContext.Features.Get<IHttpResponseBodyFeature>()?.DisableBuffering();
        Response.ContentType = "text/event-stream";
        Response.Headers.CacheControl = "no-cache, no-transform";
        Response.Headers["X-Accel-Buffering"] = "no";
        var reader = p.Connect(m);
        var ct = HttpContext.RequestAborted;
        try
        {
            await Response.WriteAsync("retry: 1000\n\n", ct).ConfigureAwait(false);
            await Response.Body.FlushAsync(ct).ConfigureAwait(false);
            while (!ct.IsCancellationRequested)
            {
                using var beat = CancellationTokenSource.CreateLinkedTokenSource(ct);
                beat.CancelAfter(10_000);
                try
                {
                    if (!await reader.WaitToReadAsync(beat.Token).ConfigureAwait(false))
                    {
                        break;
                    }

                    while (reader.TryRead(out var msg))
                    {
                        await Response.WriteAsync(msg, ct).ConfigureAwait(false);
                    }
                }
                catch (OperationCanceledException) when (!ct.IsCancellationRequested)
                {
                    await Response.WriteAsync(": still here\n\n", ct).ConfigureAwait(false);
                }

                await Response.Body.FlushAsync(ct).ConfigureAwait(false);
            }
        }
        catch (Exception ex) when (ex is OperationCanceledException or IOException)
        {
            // The viewer closed the page.
        }
        finally
        {
            p.Disconnect(m, reader);
        }
    }

    [HttpPost("p/{code}/{key}/cmd")]
    [AllowAnonymous]
    public ActionResult Cmd(string code, string key, [FromBody] CommandRequest req)
        => !Who(code, key, out var p, out var m) ? NotFound() : p.Command(m, req.Type, req.PosMs) ? NoContent() : StatusCode(StatusCodes.Status403Forbidden);

    [HttpPost("p/{code}/{key}/report")]
    [AllowAnonymous]
    public ActionResult Report(string code, string key, [FromBody] ReportRequest req)
    {
        if (!Who(code, key, out var p, out var m))
        {
            return NotFound();
        }

        p.Report(m, req.Epoch, req.Ready, req.Busy, req.Drift, req.Watching);
        return NoContent();
    }

    [HttpPost("p/{code}/{key}/settings")]
    [AllowAnonymous]
    public ActionResult Settings(string code, string key, [FromBody] SettingsRequest req)
    {
        if (!Who(code, key, out var p, out var m))
        {
            return NotFound();
        }

        if (!m.IsHost)
        {
            return StatusCode(StatusCodes.Status403Forbidden);
        }

        p.Settings(req.EveryoneControls, req.WaitForAll, req.AllowGuests);
        return NoContent();
    }

    [HttpPost("p/{code}/{key}/leave")]
    [AllowAnonymous]
    public ActionResult Leave(string code, string key)
    {
        if (Who(code, key, out var p, out _) && p.Leave(key) is { } m)
        {
            parties.Gone(m);
            StopEncoding(m);
        }

        return NoContent();
    }

    [HttpPost("p/{code}/{key}/end")]
    [AllowAnonymous]
    public ActionResult End(string code, string key)
    {
        if (!Who(code, key, out var p, out var m))
        {
            return NotFound();
        }

        if (!m.IsHost)
        {
            return StatusCode(StatusCodes.Status403Forbidden);
        }

        Finish(p);
        return NoContent();
    }

    [HttpPost("p/{code}/{key}/episode/{step:int}")]
    [AllowAnonymous]
    public ActionResult Step(string code, string key, int step)
    {
        if (!Who(code, key, out var p, out var m))
        {
            return NotFound();
        }

        if (!m.IsHost)
        {
            return StatusCode(StatusCodes.Status403Forbidden);
        }

        if (Neighbour(p, step) is not { } next)
        {
            return NotFound();
        }

        p.SetItem(next.Id, TitleOf(next), Ms(next.RunTimeTicks));
        return NoContent();
    }

    [HttpGet("p/{code}/{key}/media")]
    [AllowAnonymous]
    public ActionResult Media(string code, string key)
    {
        if (!Who(code, key, out var p, out _) || library.GetItemById(p.ItemId) is not Video video)
        {
            return NotFound();
        }

        var list = Versions(video);
        return Ok(new
        {
            itemId = p.ItemId.ToString("N"),
            prev = Neighbour(p, -1)?.Name,
            next = Neighbour(p, 1)?.Name,
            versions = list.Select(v => new
            {
                id = v.Source.Id,
                name = v.Source.Name,
                height = v.Source.VideoStream?.Height,
                width = v.Source.VideoStream?.Width,
                fps = v.Source.VideoStream?.RealFrameRate,
                videoTitle = v.Source.VideoStream?.Title,
                durationMs = Ms(v.Source.RunTimeTicks),
                checking = !v.Timing.IsCompleted,
                offsetMs = v.Timing.IsCompletedSuccessfully ? v.Timing.Result.OffsetMs : 0,
                speed = v.Timing.IsCompletedSuccessfully ? v.Timing.Result.Speed : 1,
                note = v.Timing.IsCompletedSuccessfully ? v.Timing.Result.Note : string.Empty,
                codec = v.Source.VideoStream?.Codec,
                bitrate = v.Source.Bitrate,
                audio = v.Source.MediaStreams.Where(s => s.Type == MediaStreamType.Audio).Select(s => new { index = s.Index, language = s.Language, title = s.DisplayTitle, isDefault = s.IsDefault }),
                subtitles = v.Source.MediaStreams.Where(s => s.Type == MediaStreamType.Subtitle).Select(s => new { index = s.Index, language = s.Language, title = s.DisplayTitle, text = s.IsTextSubtitleStream, forced = s.IsForced, codec = s.Codec })
            })
        });
    }

    [HttpPost("p/{code}/{key}/play")]
    [AllowAnonymous]
    public async Task<ActionResult> Play(string code, string key, [FromBody] PlayRequest req)
    {
        if (!Who(code, key, out var p, out var m) || library.GetItemById(p.ItemId) is not Video video)
        {
            return NotFound();
        }

        var src = Versions(video).Select(v => v.Source).FirstOrDefault(s => s.Id == req.VersionId);
        if (src is null)
        {
            return NotFound();
        }

        StopEncoding(m);
        var audio = src.MediaStreams.Where(s => s.Type == MediaStreamType.Audio).ToList();
        var first = audio.FirstOrDefault();
        var chosen = audio.FirstOrDefault(a => a.Index == req.AudioIndex) ?? audio.FirstOrDefault(a => a.Index == src.DefaultAudioStreamIndex) ?? first;

        // Browsers always play the first (or default) track of a file, so another track has to come through HLS.
        var plain = !req.ForceHls && req.BurnIndex is null && chosen == first && !(audio.Count > 1 && audio.Any(a => a != first && a.IsDefault))
            && src.Protocol == MediaProtocol.File && System.IO.File.Exists(src.Path);
        var device = "bsp-" + m.Id;
        var body = JsonSerializer.Serialize(new
        {
            UserId = Guid.Parse(p.OwnerId),   // guests get what the host is allowed to play
            MediaSourceId = src.Id,
            AudioStreamIndex = chosen?.Index,
            SubtitleStreamIndex = req.BurnIndex ?? -1,
            MaxStreamingBitrate = req.MaxBitrate ?? 200_000_000,
            EnableDirectPlay = plain,
            EnableDirectStream = plain,
            AlwaysBurnInSubtitleWhenTranscoding = req.BurnIndex is not null,
            DeviceProfile = Profile(req.Caps, req.MaxBitrate ?? 200_000_000)
        });
        using var res = await loopback.Send(HttpMethod.Post, $"Items/{p.ItemId:N}/PlaybackInfo", device, new StringContent(body, Encoding.UTF8, "application/json"), null, HttpContext.RequestAborted).ConfigureAwait(false);
        if (!res.IsSuccessStatusCode)
        {
            return StatusCode(StatusCodes.Status502BadGateway, "Jellyfin could not prepare this version.");
        }

        using var doc = JsonDocument.Parse(await res.Content.ReadAsStringAsync(HttpContext.RequestAborted).ConfigureAwait(false));
        var ms = doc.RootElement.GetProperty("MediaSources").EnumerateArray().FirstOrDefault(x => x.GetProperty("Id").GetString() == src.Id);
        if (ms.ValueKind == JsonValueKind.Undefined)
        {
            return StatusCode(StatusCodes.Status502BadGateway, "Jellyfin could not prepare this version.");
        }

        m.PlaySessionId = doc.RootElement.TryGetProperty("PlaySessionId", out var ps) ? ps.GetString() : null;
        if (plain && ms.GetProperty("SupportsDirectPlay").GetBoolean())
        {
            return Ok(new { mode = "direct", url = $"{key}/file/{src.Id}", reasons = string.Empty });
        }

        if (!ms.TryGetProperty("TranscodingUrl", out var tu) || tu.GetString() is not { } url)
        {
            return StatusCode(StatusCodes.Status502BadGateway, "This browser cannot play this version, and the server cannot convert it.");
        }

        var reasons = ReasonPattern().Match(url).Groups[1].Value;
        var at = url.IndexOf("/videos/", StringComparison.OrdinalIgnoreCase);
        return Ok(new { mode = "hls", url = $"{key}/hls{Loopback.StripKey(url[at..])}", reasons });
    }

    [HttpGet("p/{code}/{key}/file/{versionId}")]
    [HttpHead("p/{code}/{key}/file/{versionId}")]
    [AllowAnonymous]
    public ActionResult FileOf(string code, string key, string versionId)
    {
        if (!Who(code, key, out var p, out _) || library.GetItemById(p.ItemId) is not Video video)
        {
            return NotFound();
        }

        var src = Versions(video).Select(v => v.Source).FirstOrDefault(s => s.Id == versionId);
        if (src is null || src.Protocol != MediaProtocol.File || !System.IO.File.Exists(src.Path))
        {
            return NotFound();
        }

        Response.Headers.CacheControl = "private, no-store";
        return PhysicalFile(src.Path, Path.GetExtension(src.Path).ToLowerInvariant() == ".webm" ? "video/webm" : "video/mp4", true);
    }

    [HttpGet("p/{code}/{key}/hls/{**path}")]
    [AllowAnonymous]
    public async Task<ActionResult> Hls(string code, string key, string path)
    {
        if (!Who(code, key, out var p, out var m) || library.GetItemById(p.ItemId) is not Video video)
        {
            return NotFound();
        }

        var ids = Versions(video).Select(v => v.Source.Id).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var ok = HlsPattern().Match(path);
        if (!ok.Success
            || !Guid.TryParse(ok.Groups[1].Value, out var id)
            || (id != p.ItemId && !ids.Contains(id.ToString("N")))
            || !ids.Contains(Request.Query["MediaSourceId"].ToString()))
        {
            return NotFound();
        }

        var query = string.Join('&', Request.Query
            .Where(q => !q.Key.Equals("ApiKey", StringComparison.OrdinalIgnoreCase) && !q.Key.Equals("api_key", StringComparison.OrdinalIgnoreCase)
                && !q.Key.Equals("LiveStreamId", StringComparison.OrdinalIgnoreCase) && !q.Key.Equals("DeviceId", StringComparison.OrdinalIgnoreCase))
            .Select(q => Uri.EscapeDataString(q.Key) + "=" + Uri.EscapeDataString(q.Value.ToString())));
        return await Forward($"{path}?{query}&DeviceId=bsp-{m.Id}", "bsp-" + m.Id).ConfigureAwait(false);
    }

    [HttpGet("p/{code}/{key}/sub/{versionId}/{index:int}")]
    [AllowAnonymous]
    public async Task<ActionResult> Subtitle(string code, string key, string versionId, int index)
    {
        if (!Who(code, key, out var p, out var m) || library.GetItemById(p.ItemId) is not Video video)
        {
            return NotFound();
        }

        var src = Versions(video).Select(v => v.Source).FirstOrDefault(s => s.Id == versionId);
        var sub = src?.MediaStreams.FirstOrDefault(s => s.Type == MediaStreamType.Subtitle && s.Index == index);
        // Text as WebVTT. Blu-ray picture subtitles (PGS) as they are in the film: the page draws them itself.
        var format = sub is null ? null : sub.IsTextSubtitleStream ? "vtt" : string.Equals(sub.Codec, "pgssub", StringComparison.OrdinalIgnoreCase) ? "sup" : null;
        if (src is null || format is null)
        {
            return NotFound();
        }

        return await Forward($"Videos/{src.Id}/{src.Id}/Subtitles/{index}/0/Stream.{format}", "bsp-" + m.Id).ConfigureAwait(false);
    }

    [GeneratedRegex("^videos/([0-9a-f-]{32,36})/(master\\.m3u8|main\\.m3u8|hls1/[\\w-]+/-?\\d+\\.(mp4|m4s|ts))$", RegexOptions.IgnoreCase)]
    private static partial Regex HlsPattern();

    [GeneratedRegex("TranscodeReasons=([^&]*)", RegexOptions.IgnoreCase)]
    private static partial Regex ReasonPattern();

    private static double Ms(long? ticks) => (ticks ?? 0) / 10_000d;

    private static string TitleOf(BaseItem item) => item is Episode e
        ? $"{e.SeriesName} · S{e.ParentIndexNumber:00}E{e.IndexNumber:00} · {e.Name}"
        : item.ProductionYear is { } y && !item.Name.Contains($"({y})", StringComparison.Ordinal) ? $"{item.Name} ({y})" : item.Name;

    /// <summary>Many people sign in with their email address. Guests must not see it.</summary>
    private static string? Shown(string? username) => username is null ? null : username.Contains('@', StringComparison.Ordinal) ? null : username;

    private static object Profile(CapsDto caps, int bitrate)
    {
        string[] Known(string[]? asked, params string[] all) => all.Where(c => asked?.Contains(c, StringComparer.OrdinalIgnoreCase) == true).ToArray();
        var video = Known(caps.Video, "h264", "hevc", "av1", "vp9");
        var audio = Known(caps.Audio, "aac", "mp3", "ac3", "eac3", "opus", "flac");
        object Rule(string condition, string property, string value) => new { Condition = condition, Property = property, Value = value, IsRequired = false };
        var range = caps.Hdr ? "SDR|HDR10|HDR10Plus|HLG" : "SDR";
        return new
        {
            Name = "Better SyncPlay",
            MaxStreamingBitrate = bitrate,
            MaxStaticBitrate = bitrate,
            DirectPlayProfiles = new object[]
            {
                new { Container = "mp4,m4v,mov", Type = "Video", VideoCodec = string.Join(',', video.Where(v => v != "vp9")), AudioCodec = string.Join(',', audio) },
                new { Container = "webm", Type = "Video", VideoCodec = "vp8,vp9,av1", AudioCodec = "vorbis,opus" }
            },
            TranscodingProfiles = new object[]
            {
                new
                {
                    Container = "mp4", Type = "Video", Protocol = "hls", Context = "Streaming", MinSegments = 1, BreakOnNonKeyFrames = false, MaxAudioChannels = "6",
                    VideoCodec = string.Join(',', new[] { "h264" }.Concat(video.Where(v => v is "hevc" or "av1"))),
                    AudioCodec = string.Join(',', new[] { "aac" }.Concat(audio.Where(a => a is "ac3" or "eac3" or "mp3")))
                }
            },
            CodecProfiles = new object[]
            {
                new { Type = "Video", Codec = "h264", Conditions = new[] { Rule("LessThanEqual", "VideoBitDepth", "8"), Rule("EqualsAny", "VideoProfile", "high|main|baseline|constrained baseline|constrained high"), Rule("LessThanEqual", "VideoLevel", "52") } },
                new { Type = "Video", Codec = "hevc", Conditions = new[] { Rule("LessThanEqual", "VideoBitDepth", caps.TenBit ? "10" : "8"), Rule("EqualsAny", "VideoRangeType", range) } },
                new { Type = "Video", Codec = "av1", Conditions = new[] { Rule("LessThanEqual", "VideoBitDepth", "10"), Rule("EqualsAny", "VideoRangeType", range) } }
            },
            SubtitleProfiles = new object[] { new { Format = "vtt", Method = "External" } }
        };
    }

    private async Task<ActionResult> Forward(string pathAndQuery, string device, string cache = "private, no-store")
    {
        var ct = HttpContext.RequestAborted;
        try
        {
            using var res = await loopback.Send(HttpMethod.Get, pathAndQuery, device, null, Request.Headers.Range.FirstOrDefault(), ct).ConfigureAwait(false);
            if (!res.IsSuccessStatusCode)
            {
                return StatusCode((int)res.StatusCode);
            }

            var type = res.Content.Headers.ContentType?.ToString() ?? "application/octet-stream";
            Response.Headers.CacheControl = cache;
            if (type.Contains("mpegurl", StringComparison.OrdinalIgnoreCase) || type.StartsWith("text/", StringComparison.OrdinalIgnoreCase))
            {
                return Content(Loopback.StripKey(await res.Content.ReadAsStringAsync(ct).ConfigureAwait(false)), type);
            }

            Response.StatusCode = (int)res.StatusCode;
            Response.ContentType = type;
            Response.ContentLength = res.Content.Headers.ContentLength;
            if (res.Content.Headers.ContentRange is { } cr)
            {
                Response.Headers.ContentRange = cr.ToString();
            }

            await res.Content.CopyToAsync(Response.Body, ct).ConfigureAwait(false);
            return new EmptyResult();
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            return new EmptyResult();
        }
    }

    private void Finish(Party p)
    {
        foreach (var m in p.Members.Values.ToArray())
        {
            StopEncoding(m);
        }

        parties.Remove(p);
    }

    private void StopEncoding(Member m)
    {
        if (m.PlaySessionId is not { } session)
        {
            return;
        }

        m.PlaySessionId = null;
        _ = Task.Run(async () =>
        {
            try
            {
                using var _ = await loopback.Send(HttpMethod.Delete, $"Videos/ActiveEncodings?deviceId=bsp-{m.Id}&playSessionId={Uri.EscapeDataString(session)}", "bsp-" + m.Id, null, null, CancellationToken.None).ConfigureAwait(false);
            }
            catch (Exception)
            {
                // Jellyfin stops unused conversions by itself after a minute.
            }
        });
    }

    private bool Who(string code, string key, out Party party, out Member member)
    {
        party = parties.Get(code)!;
        member = party?.Find(key)!;
        return member is not null;
    }

    private Jellyfin.Database.Implementations.Entities.User? CurrentUser()
        => Guid.TryParse(User.FindFirst("Jellyfin-UserId")?.Value, out var id) && id != Guid.Empty ? users.GetUserById(id) : null;

    private List<(MediaSourceInfo Source, Task<Timing> Timing)> Versions(Video video)
    {
        var all = sources.GetStaticMediaSources(video, false).Where(s => s.Type != MediaSourceType.Placeholder).ToList();

        // The film's own file is the reference: the party's clock runs in its time.
        var own = video.Id.ToString("N");
        var reference = all.FirstOrDefault(s => s.Id == own) ?? all.FirstOrDefault();
        static int Channels(MediaSourceInfo s) => s.MediaStreams.FirstOrDefault(x => x.Type == MediaStreamType.Audio)?.Channels ?? 0;
        return all.Select(s => (s, s == reference || reference is null || s.Protocol != MediaProtocol.File || reference.Protocol != MediaProtocol.File || Channels(s) == 0 || Channels(reference) == 0
            ? Task.FromResult(Timing.Same)
            : offsets.Find(reference.Path, Channels(reference), s.Path, Channels(s), Math.Min(Ms(reference.RunTimeTicks), Ms(s.RunTimeTicks))))).ToList();
    }

    private Episode? Neighbour(Party p, int step)
    {
        if (library.GetItemById(p.ItemId) is not Episode now || now.SeriesId == Guid.Empty)
        {
            return null;
        }

        var list = library.GetItemList(new InternalItemsQuery { AncestorIds = [now.SeriesId], IncludeItemTypes = [BaseItemKind.Episode], IsVirtualItem = false, Recursive = true })
            .OfType<Episode>().OrderBy(e => e.ParentIndexNumber ?? 0).ThenBy(e => e.IndexNumber ?? 0).ToList();
        var at = list.FindIndex(e => e.Id == now.Id) + step;
        return at >= 0 && at < list.Count ? list[at] : null;
    }
}
