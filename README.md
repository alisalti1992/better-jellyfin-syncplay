# Better Jellyfin SyncPlay

Watch films and series together from a browser. Open a film in Jellyfin, choose **Watch together**, and send the link. Friends open it, type a name, and are in.

It is a Jellyfin plugin for **Jellyfin 12.4 or newer**. It replaces the SyncPlay button in Jellyfin Web (you can switch that off).

## What it does

- **Invite link.** Friends need nothing but a browser. When you create a party you choose whether they can join **without a Jellyfin account**. If not, they sign in on the join page. The link only opens that film, or that series, and stops working when you delete the party.
- **Everyone picks their own version, sound, subtitles and quality.** One person can watch the Thai dub while another watches the original with English subtitles.
- **Versions are lined up automatically.** Two copies of a film rarely start at the same moment, and often do not even run at the same speed (24, 23.976 or 25 pictures a second, which adds up to seconds or even minutes by the end). The plugin compares their sound at several points and corrects both. Dubbed copies work too.
- **Subtitles from any version** can be used with any other. Their timing is corrected as well.
- **It stays in sync.** The server keeps the film's time and each browser follows it. Small differences are closed by playing slightly faster or slower, so the picture does not jump.
- **A bad connection does not ruin the evening.** The group waits up to 12 seconds for someone who is loading. Someone who stalls again and again is no longer waited for, and catches up alone.
- **The host is in charge.** Delete a party from Jellyfin or from inside it (the red bin), move to the next episode, keep the controls to yourself, or change who may join. An empty party deletes itself after 4 hours, or after the time you set.

## Install

1. In Jellyfin, open **Dashboard → Plugins → Manage Repositories → New Repository** and add:

   ```
   https://raw.githubusercontent.com/alisalti1992/better-jellyfin-syncplay/main/manifest.json
   ```

2. Go back to **Plugins**, click **Available**, open **Better SyncPlay** and click **Install**. Then restart Jellyfin from the dashboard.
3. Reload Jellyfin in your browser. Films and episodes now have a purple **Watch together** button. The same button at the top of the page lists your open parties.

Settings are under **Dashboard → Plugins → Better SyncPlay**.

## How the sync works

SyncPlay sends commands ("play", "pause", "seek") and hopes that every player carries them out at the same moment. This plugin shares a timeline instead: *the film was at 12:30.000 when the server's clock said X, and it is running*. Each browser measures its difference to the server's clock and works out where the film should be right now.

- Under 40 ms off: nothing happens.
- Up to 1.5 s off: the film plays up to 8% faster or slower until it fits.
- More than that: it jumps once, aiming ahead by as long as a jump takes on that device.

Every order takes effect 0.4 s after it is given, so all browsers get it in time.

## Measured

Test films with the frame number painted into the picture, Jellyfin 12.4, several separate Chromium browsers on one machine. Difference to the host, read from the picture itself:

| Viewer | Difference |
|---|---|
| Another version that starts 3.125 s later | 0 to 17 ms |
| Versions at 23.976 and 25 fps next to 24 fps | 0 to 25 ms |
| Joins in the middle, video converted by the server | 0 to 25 ms |
| 2.5 s after switching version while playing | 17 to 42 ms |
| Simulated slow line, 150 ms round trip | 67 to 108 ms |

Real networks differ more. Safari, Firefox and phones have not been measured yet.

## Good to know

- Playback happens on the plugin's own page, not in Jellyfin's player. What you watch there is not marked as watched, and the position is not saved to your account.
- Styled (ASS) subtitles are shown as plain text. Picture subtitles (PGS, VOBSUB) are burned in by the server for the person who picks them, and only work with their own version.
- Guests play with the permissions of the person who started the party, for example whether the server may convert video.
- The plugin creates an API key named "Better SyncPlay" to ask the server for streams. Guests never receive it.
- If two versions are cut differently, one offset cannot fit the whole film. The page says so, and everyone can shift their own film by hand.

## Build

```
dotnet build BetterSyncPlay -c Release
```

`./release.sh` makes the zip and adds it to `manifest.json`.

## License

GPL-3.0, like Jellyfin. Includes [hls.js](https://github.com/video-dev/hls.js) (Apache-2.0).
