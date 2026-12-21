using MediaBrowser.Controller.Configuration;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;

namespace BetterSyncPlay;

/// <summary>
/// Adds one script tag to Jellyfin Web's index.html while it is being served. No file on disk is changed.
/// </summary>
public class WebInjector(IServerConfigurationManager config) : IStartupFilter
{
    public Action<IApplicationBuilder> Configure(Action<IApplicationBuilder> next) => app =>
    {
        app.Use(async (ctx, nxt) =>
        {
            var path = ctx.Request.Path.Value ?? string.Empty;
            if (HttpMethods.IsGet(ctx.Request.Method)
                && (path.EndsWith("/web/", StringComparison.OrdinalIgnoreCase)
                    || path.EndsWith("/web/index.html", StringComparison.OrdinalIgnoreCase)))
            {
                var file = Path.Combine(config.ApplicationPaths.WebPath, "index.html");
                if (File.Exists(file))
                {
                    var html = await File.ReadAllTextAsync(file, ctx.RequestAborted).ConfigureAwait(false);
                    var tag = $"<script defer src=\"../Together/assets/client.js?v={typeof(Plugin).Assembly.GetName().Version}\"></script>";
                    var at = html.LastIndexOf("</head>", StringComparison.OrdinalIgnoreCase);
                    if (at > 0)
                    {
                        ctx.Response.ContentType = "text/html; charset=utf-8";
                        ctx.Response.Headers.CacheControl = "no-cache";
                        await ctx.Response.WriteAsync(html.Insert(at, tag), ctx.RequestAborted).ConfigureAwait(false);
                        return;
                    }
                }
            }

            await nxt(ctx).ConfigureAwait(false);
        });
        next(app);
    };
}
