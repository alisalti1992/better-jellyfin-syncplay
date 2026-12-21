using System.Collections.Concurrent;
using System.Diagnostics;
using System.Numerics;
using System.Text.Json;
using MediaBrowser.Common.Configuration;
using MediaBrowser.Controller.MediaEncoding;
using Microsoft.Extensions.Logging;

namespace BetterSyncPlay;

public record Offset(double Ms, bool Sure, string Note);

/// <summary>
/// Two copies of one film rarely start on the same frame (other logos, other cut). This compares the sound of both
/// at several points and returns how much later the second one runs. Dubbed copies work too: music and effects are
/// the same in every language.
/// </summary>
public class OffsetFinder(IMediaEncoder encoder, IApplicationPaths paths, ILogger<OffsetFinder> log)
{
    private const int Rate = 8000;
    private const int Window = 50;
    private const int Bits = 20;
    private readonly ConcurrentDictionary<string, Lazy<Task<Offset>>> _running = new();
    private readonly SemaphoreSlim _one = new(1, 1);
    private readonly string _file = Path.Combine(paths.PluginConfigurationsPath, "BetterSyncPlay.offsets.json");
    private Dictionary<string, Offset>? _cache;

    public Task<Offset> Find(string reference, string other, double durationMs)
    {
        var key = Stamp(reference) + "|" + Stamp(other);
        lock (_one)
        {
            _cache ??= Read();
            if (_cache.TryGetValue(key, out var hit))
            {
                return Task.FromResult(hit);
            }
        }

        return _running.GetOrAdd(key, _ => new Lazy<Task<Offset>>(() => Task.Run(() => Run(key, reference, other, durationMs)))).Value;
    }

    private static string Stamp(string p)
    {
        var f = new FileInfo(p);
        return f.Exists ? $"{p}:{f.Length}:{f.LastWriteTimeUtc.Ticks}" : p;
    }

    private Dictionary<string, Offset> Read()
    {
        try
        {
            return File.Exists(_file) ? JsonSerializer.Deserialize<Dictionary<string, Offset>>(File.ReadAllText(_file)) ?? [] : [];
        }
        catch (Exception)
        {
            return [];
        }
    }

    private async Task<Offset> Run(string key, string reference, string other, double durationMs)
    {
        await _one.WaitAsync().ConfigureAwait(false);
        try
        {
            var points = durationMs > 600_000 ? new[] { .08, .22, .36, .5, .64, .78, .9 } : new[] { .05, .2, .35, .5, .65, .8 };
            var lags = new List<double>();
            foreach (var p in points)
            {
                var at = Math.Max(0, (durationMs / 1000 * p) - (Window / 2d));
                var a = await Pcm(reference, at).ConfigureAwait(false);
                var b = await Pcm(other, at).ConfigureAwait(false);
                if (a.Length > Rate * 5 && b.Length > Rate * 5 && Correlate(a, b) is { } lag)
                {
                    lags.Add(lag);
                }
            }

            var best = lags.Select(l => lags.Where(x => Math.Abs(x - l) < 60).ToList()).OrderByDescending(g => g.Count).FirstOrDefault();
            Offset result;
            if (best is null || best.Count < 3)
            {
                result = new Offset(0, false, "Could not compare the sound of these versions. Use the timing buttons if it looks off.");
            }
            else
            {
                best.Sort();
                var agreed = best.Count == lags.Count;
                result = new Offset(Math.Round(best[best.Count / 2], 1), agreed, agreed ? string.Empty : "This version is cut differently in places, so it can be off for part of the film.");
            }

            log.LogInformation("Offset of {Other}: {Ms} ms ({Count} of {Points} points agree)", Path.GetFileName(other), result.Ms, best?.Count ?? 0, points.Length);
            lock (_one)
            {
                _cache![key] = result;
                File.WriteAllText(_file, JsonSerializer.Serialize(_cache));
            }

            return result;
        }
        catch (Exception ex)
        {
            log.LogWarning(ex, "Offset check failed");
            _running.TryRemove(key, out _);
            return new Offset(0, false, "Could not compare the sound of these versions. Use the timing buttons if it looks off.");
        }
        finally
        {
            _one.Release();
        }
    }

    private async Task<short[]> Pcm(string file, double at)
    {
        var psi = new ProcessStartInfo(encoder.EncoderPath) { RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false };
        foreach (var a in new[] { "-v", "error", "-nostdin", "-ss", at.ToString("0.###", System.Globalization.CultureInfo.InvariantCulture), "-i", file, "-t", Window.ToString(), "-map", "0:a:0", "-ac", "1", "-ar", Rate.ToString(), "-f", "s16le", "-" })
        {
            psi.ArgumentList.Add(a);
        }

        using var proc = Process.Start(psi) ?? throw new InvalidOperationException("ffmpeg did not start");
        proc.ErrorDataReceived += (_, _) => { };
        proc.BeginErrorReadLine();
        using var ms = new MemoryStream();
        using var limit = new CancellationTokenSource(TimeSpan.FromSeconds(60));
        try
        {
            await proc.StandardOutput.BaseStream.CopyToAsync(ms, limit.Token).ConfigureAwait(false);
            await proc.WaitForExitAsync(limit.Token).ConfigureAwait(false);
        }
        catch (OperationCanceledException)
        {
            proc.Kill(true);
        }

        var samples = new short[ms.Length / 2];
        Buffer.BlockCopy(ms.GetBuffer(), 0, samples, 0, samples.Length * 2);
        return samples;
    }

    /// <summary>How many ms later the same sound is in b, or null when there is no clear match.</summary>
    private static double? Correlate(short[] a, short[] b)
    {
        const int N = 1 << Bits;
        var x = new Complex[N];
        for (var i = 0; i < a.Length && i < N / 2; i++)
        {
            x[i] = new Complex(a[i], 0);
        }

        var y = new Complex[N];
        for (var i = 0; i < b.Length && i < N / 2; i++)
        {
            y[i] = new Complex(b[i], 0);
        }

        Fft(x, false);
        Fft(y, false);

        // Phase only, 100 Hz to 3400 Hz: loudness and equaliser differences between the copies do not matter.
        int lo = (int)(100L * N / Rate), hi = (int)(3400L * N / Rate);
        for (var i = 0; i < N; i++)
        {
            var f = i <= N / 2 ? i : N - i;
            var c = Complex.Conjugate(x[i]) * y[i];
            var m = c.Magnitude;
            x[i] = f < lo || f > hi || m < 1e-9 ? Complex.Zero : c / m;
        }

        Fft(x, true);
        const int Max = 30 * Rate;
        double Value(int lag) => x[lag >= 0 ? lag : N + lag].Real;
        var best = 0;
        double top = 0, sum = 0;
        for (var l = -Max; l <= Max; l++)
        {
            var v = Value(l);
            sum += v * v;
            if (v > top)
            {
                top = v;
                best = l;
            }
        }

        var noise = Math.Sqrt(sum / ((2 * Max) + 1));
        return top > noise * 12 ? best * 1000d / Rate : null;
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
