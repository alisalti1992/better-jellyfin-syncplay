using System.Collections.Concurrent;
using System.Diagnostics;
using System.Numerics;
using System.Text.Json;
using MediaBrowser.Common.Configuration;
using MediaBrowser.Controller.MediaEncoding;
using Microsoft.Extensions.Logging;

namespace BetterSyncPlay;

/// <summary>Where a moment of the party's film is in this version: OffsetMs + Speed * moment.</summary>
public record Timing(double OffsetMs, double Speed, bool Sure, string Note)
{
    public static readonly Timing Same = new(0, 1, true, string.Empty);
}

/// <summary>
/// Two copies of one film rarely start on the same frame, and often do not even run at the same speed (24 or 23.976 or
/// 25 pictures a second). This compares the sound of both at several points and works out offset and speed. Dubbed
/// copies work too: music and effects are the same in every language, and most of the speech disappears when the left
/// and right channel are subtracted from each other.
/// </summary>
public class OffsetFinder(IMediaEncoder encoder, IApplicationPaths paths, ILogger<OffsetFinder> log)
{
    private const int Rate = 8000;
    private const int Window = 60;
    private const int Reach = 45;
    private const int N = 1 << 21;
    private const double Film = 24000d / 1001;
    private static readonly double[] Speeds = [1, 24 / Film, Film / 24, 25 / Film, Film / 25, 25d / 24, 24d / 25];
    private readonly ConcurrentDictionary<string, Lazy<Task<Timing>>> _running = new();
    private readonly SemaphoreSlim _busy = new(2, 2);
    private readonly Lock _cacheLock = new();
    private readonly string _file = Path.Combine(paths.PluginConfigurationsPath, "BetterSyncPlay.timing.json");
    private Dictionary<string, Timing>? _cache;

    public Task<Timing> Find(string reference, int referenceChannels, string other, int otherChannels, double durationMs)
    {
        var key = Stamp(reference) + "|" + Stamp(other);
        lock (_cacheLock)
        {
            _cache ??= Read();
            if (_cache.TryGetValue(key, out var hit))
            {
                return Task.FromResult(hit);
            }
        }

        return _running.GetOrAdd(key, _ => new Lazy<Task<Timing>>(() => Task.Run(() => Run(key, reference, referenceChannels, other, otherChannels, durationMs)))).Value;
    }

    private static string Stamp(string p)
    {
        var f = new FileInfo(p);
        return f.Exists ? $"{p}:{f.Length}:{f.LastWriteTimeUtc.Ticks}" : p;
    }

    private Dictionary<string, Timing> Read()
    {
        try
        {
            return File.Exists(_file) ? JsonSerializer.Deserialize<Dictionary<string, Timing>>(File.ReadAllText(_file)) ?? [] : [];
        }
        catch (Exception)
        {
            return [];
        }
    }

    private async Task<Timing> Run(string key, string reference, int refChannels, string other, int otherChannels, double durationMs)
    {
        const string Unknown = "Could not line this version up by its sound. Use the timing buttons if it looks off.";
        await _busy.WaitAsync().ConfigureAwait(false);
        var watch = Stopwatch.StartNew();
        try
        {
            var length = durationMs / 1000;
            double[] points = length > 600 ? [.5, .25, .75, .12, .38, .62, .87] : [.5, .2, .8, .35, .65];
            var found = new List<(double At, double There, double Speed, double Strength)>();
            foreach (var p in points)
            {
                var at = Math.Max(0, (length * p) - (Window / 2d));
                var known = found.GroupBy(f => f.Speed).OrderByDescending(g => g.Count()).FirstOrDefault(g => g.Count() >= 2 || g.Any(f => f.Strength > 60))?.Key;
                var expected = found.Count > 0 ? at + ((found[^1].There - found[^1].At) * at / Math.Max(1, found[^1].At)) : at;
                var from = Math.Max(0, (known is { } s ? found.First(f => f.Speed == s).There + ((at - found.First(f => f.Speed == s).At) * s) : expected) - Reach);
                var a = await Pcm(reference, refChannels, at, Window).ConfigureAwait(false);
                var b = await Pcm(other, otherChannels, from, Window + (2 * Reach)).ConfigureAwait(false);
                if (a.Mid.Length < Rate * 5 || b.Mid.Length < Rate * 5)
                {
                    continue;
                }

                var best = Match(a, b, known is { } k ? [k] : Speeds);
                if (best.Strength > 22)
                {
                    found.Add((at, from + best.Lag, best.Speed, best.Strength));
                }
            }

            var speed = found.GroupBy(f => f.Speed).OrderByDescending(g => g.Sum(f => f.Strength)).FirstOrDefault()?.Key ?? 1;
            var starts = found.Where(f => f.Speed == speed).Select(f => (Start: f.There - (f.At * speed), f.Strength)).ToList();
            var agreeing = starts.Select(x => starts.Where(y => Math.Abs(y.Start - x.Start) < .08).ToList()).OrderByDescending(g => g.Count).FirstOrDefault() ?? [];
            Timing result;
            if (agreeing.Count < 2)
            {
                result = new Timing(0, 1, false, Unknown);
            }
            else
            {
                var sorted = agreeing.Select(x => x.Start).Order().ToList();
                var sure = agreeing.Count == found.Count;
                result = new Timing(Math.Round(sorted[sorted.Count / 2] * 1000, 1), speed, sure, sure ? string.Empty : "This version is cut differently in places, so it can be off for part of the film.");
            }

            log.LogInformation("Timing of {Other}: {Ms} ms, speed {Speed:0.#####} ({Count} of {Points} points agree, clearest {Best:0}, weakest {Worst:0}, took {Seconds:0.0} s)", Path.GetFileName(other), result.OffsetMs, result.Speed, agreeing.Count, points.Length, found.Count > 0 ? found.Max(x => x.Strength) : 0, found.Count > 0 ? found.Min(x => x.Strength) : 0, watch.Elapsed.TotalSeconds);
            lock (_cacheLock)
            {
                _cache![key] = result;
                File.WriteAllText(_file, JsonSerializer.Serialize(_cache));
            }

            return result;
        }
        catch (Exception ex)
        {
            log.LogWarning(ex, "Timing check failed");
            _running.TryRemove(key, out _);
            return new Timing(0, 1, false, Unknown);
        }
        finally
        {
            _busy.Release();
        }
    }

    private async Task<(float[] Mid, float[] Side)> Pcm(string file, int channels, double at, int seconds)
    {
        var psi = new ProcessStartInfo(encoder.EncoderPath) { RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false };
        string[] split = channels >= 2 ? ["-af", "pan=stereo|c0=c0|c1=c1"] : ["-ac", "2"];
        foreach (var a in (string[])["-v", "error", "-nostdin", "-ss", at.ToString("0.###", System.Globalization.CultureInfo.InvariantCulture), "-i", file, "-t", seconds.ToString(System.Globalization.CultureInfo.InvariantCulture), "-map", "0:a:0", .. split, "-ar", Rate.ToString(System.Globalization.CultureInfo.InvariantCulture), "-f", "s16le", "-"])
        {
            psi.ArgumentList.Add(a);
        }

        using var proc = Process.Start(psi) ?? throw new InvalidOperationException("ffmpeg did not start");
        proc.ErrorDataReceived += (_, _) => { };
        proc.BeginErrorReadLine();
        using var ms = new MemoryStream();
        using var limit = new CancellationTokenSource(TimeSpan.FromSeconds(90));
        try
        {
            await proc.StandardOutput.BaseStream.CopyToAsync(ms, limit.Token).ConfigureAwait(false);
            await proc.WaitForExitAsync(limit.Token).ConfigureAwait(false);
        }
        catch (OperationCanceledException)
        {
            proc.Kill(true);
        }

        var raw = new short[ms.Length / 2];
        Buffer.BlockCopy(ms.GetBuffer(), 0, raw, 0, raw.Length * 2);
        var mid = new float[raw.Length / 2];
        var side = new float[raw.Length / 2];
        for (var i = 0; i < mid.Length; i++)
        {
            mid[i] = raw[2 * i] + raw[(2 * i) + 1];
            side[i] = raw[2 * i] - raw[(2 * i) + 1];
        }

        return (mid, side);
    }

    /// <summary>Finds where the start of a is in b (seconds), trying every speed.</summary>
    private static (double Lag, double Speed, double Strength) Match((float[] Mid, float[] Side) a, (float[] Mid, float[] Side) b, double[] speeds)
    {
        var best = (Lag: 0d, Speed: 1d, Strength: 0d);
        foreach (var (x, y) in new[] { (a.Side, b.Side), (a.Mid, b.Mid) })
        {
            if (x.All(v => v == 0) || y.All(v => v == 0))
            {
                continue;
            }

            var fa = Spectrum(x, 1);
            foreach (var speed in speeds)
            {
                var (lag, strength) = Correlate(fa, Spectrum(y, speed));
                if (strength > best.Strength)
                {
                    best = (lag * speed, speed, strength);
                }

                // Most copies do run at the same speed. A match this clear needs no other tries.
                if (speed == 1 && strength > 60)
                {
                    return best;
                }
            }
        }

        return best;
    }

    private static Complex[] Spectrum(float[] d, double speed)
    {
        var c = new Complex[N];
        for (var i = 0; i < N; i++)
        {
            var at = i * speed;
            var k = (int)at;
            if (k + 1 >= d.Length)
            {
                break;
            }

            var f = at - k;
            c[i] = new Complex((d[k] * (1 - f)) + (d[k + 1] * f), 0);
        }

        Fft(c, false);
        return c;
    }

    private static (double Lag, double Strength) Correlate(Complex[] a, Complex[] b)
    {
        // Phase only, 100 Hz to 3400 Hz: loudness and equaliser differences between the copies do not matter.
        int lo = (int)(100L * N / Rate), hi = (int)(3400L * N / Rate);
        var x = new Complex[N];
        for (var i = 0; i < N; i++)
        {
            var f = i <= N / 2 ? i : N - i;
            var c = Complex.Conjugate(a[i]) * b[i];
            var m = c.Magnitude;
            x[i] = f < lo || f > hi || m < 1e-9 ? Complex.Zero : c / m;
        }

        Fft(x, true);
        var max = 2 * Reach * Rate;
        var best = 0;
        double top = 0, sum = 0;
        for (var l = 0; l <= max; l++)
        {
            var v = x[l].Real;
            sum += v * v;
            if (v > top)
            {
                top = v;
                best = l;
            }
        }

        var noise = Math.Sqrt(sum / (max + 1));
        return noise > 0 ? (best / (double)Rate, top / noise) : (0, 0);
    }

    private static void Fft(Complex[] d, bool inverse)
    {
        var n = d.Length;
        for (int i = 1, j = 0; i < n; i++)
        {
            var bit = n >> 1;
            for (; (j & bit) != 0; bit >>= 1)
            {
                j ^= bit;
            }

            j ^= bit;
            if (i < j)
            {
                (d[i], d[j]) = (d[j], d[i]);
            }
        }

        for (var len = 2; len <= n; len <<= 1)
        {
            var half = len / 2;
            var angle = 2 * Math.PI / len * (inverse ? 1 : -1);
            var roots = new Complex[half];
            for (var k = 0; k < half; k++)
            {
                roots[k] = Complex.FromPolarCoordinates(1, angle * k);
            }

            Parallel.For(0, n / len, block =>
            {
                var s = block * len;
                for (var k = 0; k < half; k++)
                {
                    var u = d[s + k];
                    var v = d[s + k + half] * roots[k];
                    d[s + k] = u + v;
                    d[s + k + half] = u - v;
                }
            });
        }
    }
}
