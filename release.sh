#!/bin/sh
# release.sh "what changed": builds dist/better-syncplay_<version>.zip and adds it to manifest.json
set -e
cd "$(dirname "$0")"
V=$(sed -n 's|.*<Version>\(.*\)</Version>.*|\1|p' BetterSyncPlay/BetterSyncPlay.csproj)
rm -rf dist && mkdir dist
dotnet build BetterSyncPlay -c Release -v q --nologo
python3 - "$V" "$1" <<'P'
import sys, zipfile, hashlib, json, os, datetime
v, note = sys.argv[1], sys.argv[2]
z = f'dist/better-syncplay_{v}.zip'
with zipfile.ZipFile(z, 'w', zipfile.ZIP_DEFLATED) as f: f.write('BetterSyncPlay/bin/Release/net10.0/BetterSyncPlay.dll', 'BetterSyncPlay.dll')
m = json.load(open('manifest.json')) if os.path.exists('manifest.json') else [{"guid": "5d0c7f3e-0b7e-4c1f-9f55-6a1d2f8e4b90", "name": "Better SyncPlay", "overview": "Watch together in the browser with an invite link", "description": "Invite link, one shared clock, and everyone picks their own version, sound and subtitles.", "owner": "alisalti1992", "category": "General", "versions": []}]
m[0]['versions'] = [x for x in m[0]['versions'] if x['version'] != v]
m[0]['versions'].insert(0, {"version": v, "changelog": note, "targetAbi": "12.4.0.0", "sourceUrl": f"https://github.com/alisalti1992/better-jellyfin-syncplay/releases/download/v{v}/better-syncplay_{v}.zip", "checksum": hashlib.md5(open(z, 'rb').read()).hexdigest(), "timestamp": datetime.datetime.now(datetime.UTC).strftime('%Y-%m-%dT%H:%M:%SZ')})
json.dump(m, open('manifest.json', 'w'), indent=2)
print(z, m[0]['versions'][0]['checksum'])
P
