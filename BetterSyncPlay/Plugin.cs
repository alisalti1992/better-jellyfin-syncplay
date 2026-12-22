using MediaBrowser.Common.Configuration;
using MediaBrowser.Common.Plugins;
using MediaBrowser.Controller;
using MediaBrowser.Controller.Plugins;
using MediaBrowser.Model.Plugins;
using MediaBrowser.Model.Serialization;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.DependencyInjection;

namespace BetterSyncPlay;

public class PluginConfiguration : BasePluginConfiguration
{
    /// <summary>Hide Jellyfin's own SyncPlay button and show ours in its place.</summary>
    public bool ReplaceSyncPlay { get; set; } = true;

    /// <summary>Show the 3D button for frame-sequential 3D films in Jellyfin's own player too.</summary>
    public bool ThreeD { get; set; } = true;

    /// <summary>A party nobody is in is deleted after this many hours, and its link stops working.</summary>
    public int IdleHours { get; set; } = 4;
}

public class Plugin : BasePlugin<PluginConfiguration>, IHasWebPages
{
    public Plugin(IApplicationPaths paths, IXmlSerializer xml) : base(paths, xml) => Instance = this;

    public static Plugin? Instance { get; private set; }

    public override string Name => "Better SyncPlay";

    public override string Description => "Watch together in the browser with an invite link.";

    public override Guid Id => new("5d0c7f3e-0b7e-4c1f-9f55-6a1d2f8e4b90");

    public IEnumerable<PluginPageInfo> GetPages() =>
    [
        new PluginPageInfo { Name = Name, EmbeddedResourcePath = "BetterSyncPlay.Web.config.html" }
    ];
}

public class ServiceRegistrator : IPluginServiceRegistrator
{
    public void RegisterServices(IServiceCollection services, IServerApplicationHost host)
    {
        services.AddSingleton<PartyManager>();
        services.AddSingleton<OffsetFinder>();
        services.AddSingleton<Loopback>();
        services.AddTransient<IStartupFilter, WebInjector>();
    }
}
