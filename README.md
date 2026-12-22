# Better Jellyfin SyncPlay

Watch films and series together from a browser. Open a film in Jellyfin, choose **Watch together**, and send the link. Friends open it, type a name, and are in.

It is a Jellyfin plugin for **Jellyfin 12.4 or newer**. It replaces the SyncPlay button in Jellyfin Web (you can switch that off).

## What it does

- **Invite link.** Friends need nothing but a browser. When you create a party you choose whether they can join **without a Jellyfin account**. If not, they sign in on the join page. The link only opens that film, or that series, and stops working when you delete the party.
- **Everyone picks their own version, sound, subtitles and quality.** One person can watch the Thai dub while another watches the original with English subtitles.
- **Versions are lined up automatically.** Two copies of a film rarely start at the same moment, and often do not even run at the same speed (24, 23.976 or 25 pictures a second, which adds up to seconds or even minutes by the end). The plugin compares their sound at several points and corrects both. Dubbed copies work too.
- **Frame-sequential 3D (FS3D).** For films that hold the left and the right eye as alternating pictures, both the party page and Jellyfin's own player get a **3D** button. In a VR headset the film is a screen you can place, bend and resize, in a dark room or in your own. See below.
- **Full screen on iPhone.** An iPhone only lets the film itself fill the screen, in Apple's player. Pausing and skipping there counts for the whole party, and your subtitles come along.
- **Subtitles from any version** can be used with any other. Their timing is corrected as well. Blu-ray picture subtitles (PGS) are drawn by the page itself, so the server does not have to convert the film for them.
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

## 3D films

Frame-sequential 3D ("FS3D") stores the two eyes one after the other: left, right, left, right, each a full picture, at about 48 pictures a second. In an ordinary player that looks double. The plugin takes the eyes apart in the browser and shows them the way your screen needs it:

| Choice | For |
|---|---|
| Flat | Any screen, a normal 2D picture. This is the start setting |
| VR headset | A big 3D screen in a dark room or in your own room, with pointers, controls and settings. Shown when the browser has a headset (WebXR, needs https). See [In a VR headset](#in-a-vr-headset) |
| Side by side, for a 3D TV | Set the TV to side by side |
| Side by side, full width | 3D glasses with a screen for each eye, or a phone in a viewer |
| Frame sequential | 3D projectors and screens with shutter glasses, at 120 Hz |
| Red and cyan glasses | Any screen |

Everyone in a party chooses for themselves, so one person can watch in 3D while the others watch the 2D version. Subtitles are drawn for each eye.

- The 3D button appears for films with about 48 to 60 pictures a second that have "3D" in their version name, or whose pictures show that they come in pairs.
- If near things look far away, turn on **Swap the eyes**.
- Best in Chrome, Edge and other Chromium browsers (the Quest browser is one). In Firefox the picture can stay flat: it does not tell exactly which picture it is showing, so the plugin shows 3D there only once the pictures themselves have confirmed which eye is which.
- Full screen on an iPhone is not possible in 3D, because Apple's player shows the film as it is in the file.
- It works in browsers, and in apps that show Jellyfin's web pages. Apps with their own player (Android TV, Swiftfin) are not changed. You can turn the button in Jellyfin's own player off in the settings.
- Jellyfin 12.4 cannot *convert* a 3D file that carries the 3D mark both in the MKV header and in the picture ("File exists" in the ffmpeg log, "Playback Error" on screen). Everything that needs a conversion then fails: a lower quality, and subtitles that the server has to press into the picture. Played as it is, the film is fine.
  - In the party page Blu-ray picture subtitles (PGS) need no conversion: the page draws them itself.
  - In Jellyfin's own player turn on **Settings → Subtitles → Experimental PGS and VobSub subtitle rendering**, which does the same there.
  - For a lower quality the file itself has to be repaired. Removing the mark from the header does it, without touching the picture: `mkvpropedit film.mkv --edit track:v1 --delete stereo-mode`

### In a VR headset

Choose **VR headset** and the film hangs in front of you as a big 3D screen. Point a controller, or a hand, at the screen and a board with the controls appears below it: the time line, play, skip, **Centre**, **Settings** and **Leave**. It goes away again when you stop pointing.

| Do this | For |
|---|---|
| Trigger on a button | Press it. Held on − or +, it keeps going |
| Trigger on the time line | Go to that moment |
| Trigger anywhere else | Pause and play. With bare hands: pinch while pointing at the screen |
| Hold the grip and move | Take the screen and put it where you like: higher, to the side, on the ceiling. It keeps facing you. The stick meanwhile moves it nearer or further |
| Trigger on the screen and move | The same, for hands: pinch the screen and move |
| Stick left and right | Skip 10 seconds |
| Stick up and down | Size of the screen |
| A or X | Settings |
| B or Y | The screen back in front of you |

Behind **Settings**:

- **Screen.** Size, distance, and curve: from flat to a screen that bends around you.
- **Room.** Dark, or **Your room**: you see your own room around the screen (passthrough), as bright or as dim as you set **Light**. Offered on headsets that can show the room, such as the Quest 3.
- **Subtitles.** Below the screen, over the picture, or above the screen. Their size, and **Nearer**: how far before the screen they float. They are a sheet of their own, not part of the film's picture, so they stay sharp and do not get in the way of the film's depth. This works for text subtitles and for Blu-ray picture subtitles (PGS). In Jellyfin's own player, picture subtitles are found and moved the same way when the experimental rendering named above is on; subtitles the server has pressed into the picture cannot be moved.
- **Swap the eyes.**

What you set is remembered on the device.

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

3D, read from the picture in the same way (Chromium, and WebKit, the engine of Safari): every pair shown had the right eye on the right side and both eyes from the same moment, also after skipping, while paused, and when joining in the middle.

Real networks differ more. Real iPhones, headsets, 3D TVs and projectors have not been measured yet; the headset was an emulated Quest 3. In it, every button of the board, the pointers, moving the screen, the curve, the room and the three subtitle places are checked by a test; how it feels on a real headset is not something a test can tell.

## Good to know

- Playback happens on the plugin's own page, not in Jellyfin's player. What you watch there is not marked as watched, and the position is not saved to your account.
- Styled (ASS) subtitles are shown as plain text. Blu-ray picture subtitles (PGS) are fetched as they are and drawn by the page; the first time the server reads them out of the film, which takes a moment. DVD picture subtitles (VOBSUB) are pressed into the picture by the server for the person who picks them, and only work with their own version. The same goes for PGS on an iPhone, where Apple's full-screen player could not show them otherwise.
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
