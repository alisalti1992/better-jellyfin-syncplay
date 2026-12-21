using System.Diagnostics;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Threading.Channels;
using MediaBrowser.Common.Configuration;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace BetterSyncPlay;

/// <summary>A clock that never jumps, in milliseconds since 1970.</summary>
public static class Clock
{
    private static readonly double Start = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
    private static readonly Stopwatch Watch = Stopwatch.StartNew();

    public static double Now => Start + Watch.Elapsed.TotalMilliseconds;
}

public class Member
{
    public required string Id { get; init; }

    public required string Key { get; init; }

    public required string Name { get; set; }

    public bool IsHost { get; init; }

    /// <summary>In position and able to play right now.</summary>
    public bool Ready { get; set; }

    /// <summary>Nobody waits for this person: still loading for the first time, or too slow too often.</summary>
    public bool Skip { get; set; } = true;

    public double? Drift { get; set; }

    public string? Watching { get; set; }

    public int Connections { get; set; }

    public double LastSeen { get; set; } = Clock.Now;

    public List<double> Stalls { get; } = [];

    public double SteadySince { get; set; }

    public string? PlaySessionId { get; set; }

    public Channel<string>? Events { get; set; }
}

public class Party
{
    /// <summary>Everybody gets an order this long before it takes effect, so all browsers start on the same moment.</summary>
    private const double Lead = 400;
    private const double MaxWait = 12_000;

    private readonly Lock _lock = new();
    private double _holdSince;
    private double _lastBroadcast;
    private bool _dirty;

    public required string Code { get; init; }

    public required string HostKey { get; init; }

    public required string OwnerId { get; init; }

    public required string OwnerName { get; init; }

    public Guid ItemId { get; private set; }

    public string Title { get; private set; } = string.Empty;

    public double DurationMs { get; private set; }

    public double PosMs { get; private set; }

    public double AtMs { get; private set; }

    public bool Playing { get; private set; }

    public bool Holding { get; private set; }

    public int Epoch { get; private set; }

    public bool EveryoneControls { get; private set; } = true;

    public bool WaitForAll { get; private set; } = true;

    /// <summary>People with the link can join without a Jellyfin account.</summary>
    public bool AllowGuests { get; private set; }

    public double IdleSince { get; private set; } = Clock.Now;

    public Dictionary<string, Member> Members { get; } = [];

    /// <summary>The name the host typed, while the host is in the party.</summary>
    public string? HostName
    {
        get
        {
            lock (_lock)
            {
                return Members.Values.FirstOrDefault(m => m.IsHost)?.Name;
            }
        }
    }

    public string[] Names
    {
        get
        {
            lock (_lock)
            {
                return Members.Values.Where(m => m.Events is not null).Select(m => m.Name).ToArray();
            }
        }
    }

    private bool Running => Playing && !Holding;

    public void SetItem(Guid id, string title, double durationMs, double posMs = 0)
    {
        lock (_lock)
        {
            ItemId = id;
            Title = title;
            DurationMs = durationMs;
            PosMs = posMs;
            Playing = false;
            Holding = false;
            Epoch++;
            foreach (var m in Members.Values)
            {
                m.Ready = false;
                m.Skip = true;
            }

            Broadcast();
        }
    }

    public double Position()
    {
        var p = Running ? PosMs + Math.Max(0, Clock.Now - AtMs) : PosMs;
        return Math.Clamp(p, 0, DurationMs > 0 ? DurationMs : double.MaxValue);
    }

    public Member Join(string name, bool host)
    {
        lock (_lock)
        {
            var clean = new string(name.Where(c => !char.IsControl(c)).ToArray()).Trim();
            clean = clean.Length == 0 ? "Guest" : clean.Length > 24 ? clean[..24] : clean;
            var unique = clean;
            for (var i = 2; Members.Values.Any(m => m.Name == unique); i++)
            {
                unique = $"{clean} {i}";
            }

            var member = new Member { Id = Ids.New(6), Key = Ids.New(24), Name = unique, IsHost = host };
            Members[member.Key] = member;
            Broadcast();
            return member;
        }
    }

    public Member? Find(string? key)
    {
        lock (_lock)
        {
            return key is not null && Members.TryGetValue(key, out var m) ? m : null;
        }
    }

    public ChannelReader<string> Connect(Member m)
    {
        lock (_lock)
        {
            m.Events?.Writer.TryComplete();
            var ch = Channel.CreateBounded<string>(new BoundedChannelOptions(64) { FullMode = BoundedChannelFullMode.DropOldest });
            m.Events = ch;
            m.Connections++;
            m.LastSeen = Clock.Now;
            Broadcast();
            return ch.Reader;
        }
    }

    public void Disconnect(Member m, ChannelReader<string> reader)
    {
        lock (_lock)
        {
            m.Connections--;
            m.LastSeen = Clock.Now;
            if (m.Events?.Reader == reader)
            {
                m.Events = null;
                m.Ready = false;
                m.Skip = true;
                ReleaseIfReady();
                Broadcast();
            }
        }
    }

    public Member? Leave(string key)
    {
        lock (_lock)
        {
            if (!Members.Remove(key, out var m))
            {
                return null;
            }

            m.Events?.Writer.TryComplete();
            if (Members.Count == 0)
            {
                PosMs = Position();
                Playing = false;
                Holding = false;
                IdleSince = Clock.Now;
            }

            ReleaseIfReady();
            Broadcast();
            return m;
        }
    }

    public bool Command(Member m, string type, double? pos)
    {
        lock (_lock)
        {
            if (!EveryoneControls && !m.IsHost)
            {
                return false;
            }

            var was = Playing;
            switch (type)
            {
                case "play":
                    if (!Playing)
                    {
                        if (DurationMs > 0 && PosMs >= DurationMs - 1000)
                        {
                            Move(0);
                        }

                        Playing = true;
                        StartOrHold();
                    }

                    break;
                case "pause":
                    PosMs = Position();
                    Playing = false;
                    Holding = false;
                    break;
                case "seek" when pos is { } p && double.IsFinite(p):
                    Move(Math.Clamp(p, 0, DurationMs > 0 ? DurationMs : double.MaxValue));
                    if (Playing)
                    {
                        StartOrHold();
                    }

                    break;
                default:
                    return false;
            }

            Broadcast();
            if (type == "seek" || was != Playing)
            {
                Tell("did", new { by = m.Id, name = m.Name, what = type, posMs = PosMs });
            }

            return true;
        }
    }

    public void Settings(bool? everyoneControls, bool? waitForAll, bool? allowGuests)
    {
        lock (_lock)
        {
            EveryoneControls = everyoneControls ?? EveryoneControls;
            WaitForAll = waitForAll ?? WaitForAll;
            AllowGuests = allowGuests ?? AllowGuests;
            if (!WaitForAll && Holding)
            {
                Release();
            }

            Broadcast();
        }
    }

    public void Report(Member m, int epoch, bool ready, bool busy, double? drift, string? watching)
    {
        lock (_lock)
        {
            m.LastSeen = Clock.Now;
            m.Drift = drift;
            m.Watching = watching is { Length: > 80 } ? watching[..80] : watching;
            if (epoch != Epoch)
            {
                return;
            }

            var was = m.Ready;
            m.Ready = ready;
            if (busy)
            {
                // Picking another version, sound or quality is a private matter: the others keep watching.
                m.Ready = false;
                m.Skip = true;
                ReleaseIfReady();
            }
            else if (ready)
            {
                if (!was)
                {
                    m.SteadySince = Clock.Now;
                }

                // Let people back in once they have played steadily for a while (first load: at once).
                if (m.Skip && (m.Stalls.Count < 3 || Clock.Now - m.SteadySince > 60_000))
                {
                    m.Skip = false;
                    m.Stalls.Clear();
                }

                ReleaseIfReady();
            }
            else if (was && Running && WaitForAll && !m.Skip)
            {
                m.Stalls.RemoveAll(t => Clock.Now - t > 180_000);
                m.Stalls.Add(Clock.Now);
                if (m.Stalls.Count >= 3)
                {
                    // One weak connection must not stop the film for everybody again and again.
                    m.Skip = true;
                }
                else
                {
                    PosMs = Position();
                    Hold();
                }
            }

            if (was != ready)
            {
                Broadcast();
            }
            else
            {
                _dirty = true;
            }
        }
    }

    /// <summary>Called twice a second.</summary>
    /// <returns>Members that were dropped because they went away.</returns>
    public List<Member> Tick()
    {
        lock (_lock)
        {
            var gone = Members.Where(x => x.Value.Events is null && Clock.Now - x.Value.LastSeen > 20_000).Select(x => x.Key).ToList();
            var dropped = gone.Select(Leave).OfType<Member>().ToList();
            if (Holding && Clock.Now - _holdSince > MaxWait)
            {
                foreach (var m in Members.Values.Where(x => !x.Ready))
                {
                    m.Skip = true;
                }

                Release();
                Broadcast();
            }

            if (Running && DurationMs > 0 && Position() >= DurationMs)
            {
                PosMs = DurationMs;
                Playing = false;
                Broadcast();
            }

            if (_dirty && Clock.Now - _lastBroadcast > 2000)
            {
                Broadcast();
            }

            return dropped;
        }
    }

    public string StateJson()
    {
        lock (_lock)
        {
            return JsonSerializer.Serialize(
                new
                {
                    code = Code,
                    itemId = ItemId.ToString("N"),
                    title = Title,
                    durationMs = DurationMs,
                    epoch = Epoch,
                    playing = Playing,
                    holding = Holding,
                    waitingFor = Holding ? Members.Values.Where(m => !m.Ready && !m.Skip).Select(m => m.Name).ToArray() : [],
                    posMs = PosMs,
                    atMs = AtMs,
                    everyoneControls = EveryoneControls,
                    waitForAll = WaitForAll,
                    allowGuests = AllowGuests,
                    members = Members.Values.Select(m => new { id = m.Id, name = m.Name, host = m.IsHost, ready = m.Ready, online = m.Events is not null, drift = m.Drift, watching = m.Watching }).ToArray()
                });
        }
    }

    public void Close()
    {
        lock (_lock)
        {
            foreach (var m in Members.Values)
            {
                m.Events?.Writer.TryWrite("event: ended\ndata: {}\n\n");
                m.Events?.Writer.TryComplete();
            }

            Members.Clear();
        }
    }

    private void Tell(string name, object data)
    {
        var msg = $"event: {name}\ndata: {JsonSerializer.Serialize(data)}\n\n";
        foreach (var m in Members.Values)
        {
            m.Events?.Writer.TryWrite(msg);
        }
    }

    private void Move(double pos)
    {
        PosMs = pos;
        AtMs = Clock.Now + Lead;
        Epoch++;
        foreach (var m in Members.Values)
        {
            m.Ready = false;
        }
    }

    private void StartOrHold()
    {
        if (WaitForAll && Members.Values.Any(m => !m.Ready && !m.Skip))
        {
            Hold();
        }
        else
        {
            Release();
        }
    }

    private void Hold()
    {
        Holding = true;
        _holdSince = Clock.Now;
    }

    private void Release()
    {
        Holding = false;
        AtMs = Clock.Now + Lead;
    }

    private void ReleaseIfReady()
    {
        if (Holding && Members.Values.All(m => m.Ready || m.Skip))
        {
            Release();
        }
    }

    private void Broadcast()
    {
        _dirty = false;
        _lastBroadcast = Clock.Now;
        var msg = $"event: state\ndata: {StateJson()}\n\n";
        foreach (var m in Members.Values)
        {
            m.Events?.Writer.TryWrite(msg);
        }
    }
}

public static class Ids
{
    private const string Alphabet = "abcdefghjkmnpqrstuvwxyz23456789";

    public static string New(int length) => RandomNumberGenerator.GetString(Alphabet, length);
}

public sealed class PartyManager : IDisposable
{
    private readonly Dictionary<string, Party> _parties = [];
    private readonly Lock _lock = new();
    private readonly Timer _timer;
    private readonly string _file;
    private readonly ILogger<PartyManager> _log;
    private string _saved = string.Empty;
    private int _ticks;

    public PartyManager(IApplicationPaths paths, IHostApplicationLifetime life, ILogger<PartyManager> log)
    {
        _log = log;
        _file = Path.Combine(paths.PluginConfigurationsPath, "BetterSyncPlay.parties.json");
        Load();
        _timer = new Timer(_ => Tick(), null, 500, 500);
        life.ApplicationStopping.Register(() =>
        {
            Save();
            foreach (var p in All())
            {
                foreach (var m in p.Members.Values)
                {
                    m.Events?.Writer.TryComplete();
                }
            }
        });
    }

    public event Action<Member>? MemberGone;

    public Party Create(string ownerId, string ownerName)
    {
        var p = new Party { Code = Ids.New(12), HostKey = Ids.New(24), OwnerId = ownerId, OwnerName = ownerName };
        lock (_lock)
        {
            _parties[p.Code] = p;
        }

        return p;
    }

    public Party? Get(string? code)
    {
        lock (_lock)
        {
            return code is not null && _parties.TryGetValue(code.ToLowerInvariant(), out var p) ? p : null;
        }
    }

    public Party[] All()
    {
        lock (_lock)
        {
            return [.. _parties.Values];
        }
    }

    public void Remove(Party p)
    {
        lock (_lock)
        {
            _parties.Remove(p.Code);
        }

        foreach (var m in p.Members.Values.ToArray())
        {
            MemberGone?.Invoke(m);
        }

        p.Close();
        Save();
    }

    public void Gone(Member m) => MemberGone?.Invoke(m);

    public void Dispose() => _timer.Dispose();

    private void Tick()
    {
        try
        {
            foreach (var p in All())
            {
                foreach (var m in p.Tick())
                {
                    MemberGone?.Invoke(m);
                }

                if (p.Members.Count == 0 && Clock.Now - p.IdleSince > (Plugin.Instance?.Configuration.IdleHours ?? 4) * 3_600_000d)
                {
                    Remove(p);
                }
            }

            if (++_ticks % 20 == 0)
            {
                Save();
            }
        }
        catch (Exception ex)
        {
            _log.LogError(ex, "Better SyncPlay tick failed");
        }
    }

    private void Save()
    {
        try
        {
            var json = JsonSerializer.Serialize(All().Select(p => new Saved(p.Code, p.HostKey, p.OwnerId, p.OwnerName, p.ItemId, p.Title, p.DurationMs, Math.Round(p.Position()), p.EveryoneControls, p.WaitForAll, p.AllowGuests)));
            if (json != _saved)
            {
                File.WriteAllText(_file, json);
                _saved = json;
            }
        }
        catch (Exception ex)
        {
            _log.LogWarning(ex, "Could not save the watch parties");
        }
    }

    private void Load()
    {
        try
        {
            if (!File.Exists(_file))
            {
                return;
            }

            foreach (var s in JsonSerializer.Deserialize<Saved[]>(File.ReadAllText(_file)) ?? [])
            {
                var p = new Party { Code = s.Code, HostKey = s.HostKey, OwnerId = s.OwnerId, OwnerName = s.OwnerName };
                p.SetItem(s.ItemId, s.Title, s.DurationMs, s.PosMs);
                p.Settings(s.EveryoneControls, s.WaitForAll, s.AllowGuests);
                _parties[p.Code] = p;
            }
        }
        catch (Exception ex)
        {
            _log.LogWarning(ex, "Could not read the saved watch parties");
        }
    }

    private sealed record Saved(string Code, string HostKey, string OwnerId, string OwnerName, Guid ItemId, string Title, double DurationMs, double PosMs, bool EveryoneControls, bool WaitForAll, bool AllowGuests = false);
}
