# Live copy, examples, Save to folder and the detail review button

Three ways to keep working on a bundle in the 3D editor without losing changes, and one way to look at its details.

## The live copy on the Pi (private)

`https://architools.drawingtable.net/oebf/editor.html?live` opens a private copy of the terraced house that is kept on the Pi. Every change is stored as you make it: there is nothing to save or download. The browser asks for a password the first time (user `oebf`; the password is in `~/.oebf-live-password` on the Pi).

| Part | Where |
|---|---|
| The bundle | `live/terraced-house.oebf/` (not in git) |
| The server | `live-server/live_server.py`, Python standard library only, tests in `live-server/tests/` (`cd live-server && uv run pytest`) |
| Service | `oebf-live.service`, port 5080 on 127.0.0.1 only |
| nginx | `location /oebf-live/` in `architools.conf` (on the subdomain after #150: `oebf-live.nginx.conf`): password from `/etc/nginx/.htpasswd-oebf-live`, then to port 5080 |
| Editor | `ServerAdapter` in `viewer/src/editor/storageAdapter.js`, opened by `?live` |

The server reads, writes, deletes and lists files inside the bundle folder and nowhere else. It refuses JSON that does not parse and writes each file whole: through a temporary file of its own, renamed into place under a lock for that path, so two tabs writing at once neither lose a request nor mix their bodies. Pages on other sites cannot write to it: a PUT or DELETE from another origin needs a CORS preflight, which the server answers only for an origin given with `--allow-origin` (none in production), and a PUT or DELETE that names a foreign origin is refused. Every response carries `X-Content-Type-Options: nosniff` and a sandbox Content-Security-Policy, so a stored SVG opened directly cannot run script, and nginx rate-limits the location (zone `oebf_live`) to slow password guessing.

**Limit, until the move below is done:** the live copy shares its origin with every other app on architools.drawingtable.net. A script injected into any of them could use the password the browser has cached. Keep it to a private working copy.

### Moving it to its own subdomain (#150)

The fix is a host that serves nothing but the live copy: `https://oebf-live.drawingtable.net`. It serves the editor (the same `viewer/dist` as `/oebf/`) and the live copies' API, both behind the password. The editor and the API share that origin, so the editor needs no CORS and no other app's script runs where the password is cached. The main site's `?live` links redirect there.

A CORS allowlist of the `/oebf/` origin, as first proposed, would not be enough: an origin has no path, so allowing `https://architools.drawingtable.net` allows every app on it.

| Part | Where |
|---|---|
| nginx site | `live-server/deploy/oebf-live.nginx.conf`, installed as `/etc/nginx/sites-available/oebf-live` |
| Certificate | its own, from certbot (`certbot --nginx -d oebf-live.drawingtable.net`) |
| Editor | `VITE_OEBF_LIVE_ORIGIN` in `viewer/.env.production.local` (see `viewer/.env.example`); with it set, `?live` on any other origin redirects to the same path on that origin (`liveRedirect` in `storageAdapter.js`) |
| Server | unchanged paths; a PUT or DELETE from a foreign `Origin` is refused with 403. `--allow-origin` exists for an editor hosted elsewhere, but do not allow `https://architools.drawingtable.net` |

To switch:

1. Add the DNS record `oebf-live.drawingtable.net`, an A record with the same address as `architools.drawingtable.net`.
2. Run `live-server/deploy/switch-to-subdomain.sh`. It checks the record, installs the nginx site, gets the certificate, writes `viewer/.env.production.local` and rebuilds the editor.
3. Back up `architools.conf`, delete its `location /oebf-live/` and `location /oebf-live-trial/` blocks, then `sudo nginx -t && sudo nginx -s reload`. Until then, the old address still works on the shared origin.
4. Open `https://architools.drawingtable.net/oebf/editor.html?live`: it redirects to the subdomain, which asks for the password once.

The profile and detail editors opened from the live copy hand their saves back to the 3D editor, which writes them to the server.

**Start again from the example:** `rm -r live/terraced-house.oebf && cp -r example/terraced-house.oebf live/`.
**Change the password:** `sudo htpasswd -B /etc/nginx/.htpasswd-oebf-live oebf`, then update `~/.oebf-live-password`.

There is no history on the server beyond the editor's undo. Copy the folder before a large change.

## The membranes trial copy (#127)

`https://architools.drawingtable.net/oebf/editor.html?live=membrane-trial` opens a second live copy: the membranes
trial bundle, so the user's edits for #127 are saved on the Pi where Claude can read them. It works like the
terraced-house copy, with the same password.

| Part | Where |
|---|---|
| The bundle | `live/membrane-trial.oebf/` (not in git) |
| Service | `oebf-live-trial.service`, the same `live_server.py` on port 5081 |
| nginx | `location /oebf-live-trial/`, same password file and rate limit, proxied to `/oebf-live/` on port 5081 |
| Editor | `?live=<name>` picks an entry of `LIVE_COPIES` in `viewer/src/editor/storageAdapter.js` |

**Start again from the example:** `rm -r live/membrane-trial.oebf && cp -rL example/membrane-trial.oebf live/`.

## Save to folder

A bundle held in memory (the demo, or an opened `.oebfz`) shows a Save to folder button next to Save, in Chromium browsers (Chrome, Edge). Pick a folder: the editor makes a new `<name>.oebf` folder inside it (`<name>-2.oebf` and so on if that is taken), writes the bundle there and carries on there, so from then on every change is written to the folder as you make it. Next time, open that folder with Open.

## Starting from an example

The examples on the editor's welcome screen open as your own copy:

- **Chrome and Edge:** choose a folder, for example Documents. The editor makes a new `terraced-house.oebf` folder in it (`terraced-house-2.oebf` if that name is taken, so it never writes into an existing folder), copies the example in and opens it. Every change is saved there as you make it. Next time, open that folder with Open.
- **Firefox and Safari:** the example downloads as `terraced-house.oebfz` and opens. Changes are held in memory: Save writes the updated `.oebfz` (a file picker where the browser has one, a download elsewhere), which opens again with Open → Open .oebfz or .zip file. A `.oebf.zip` saved by an earlier version still opens.

A `?demo` link (`editor.html?demo`, `?demo=nmb-two-storey`) still opens the example straight in memory, with nothing saved until you press Save.

## Detail review button

Each row in the scene tree's Details list has a cube button. It opens the workspace (`workspace.html`) in review mode on the bundle the editor has open, with that detail selected. A folder is handed over as its folder, so Edit detail there saves to it. The live copy is read from the server. A bundle in memory is handed over as a copy, so edits made from the review page stay in that page (Download edit keeps them).
