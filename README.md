# MEC Imaging Portal

A local web app for Milton Eye Care doctors to request imaging, and for the imaging room to see a live queue.

## Run

Requires Node.js 18+. There are no dependencies to install.

```bash
npm start            # http://localhost:3000
```

Options (environment variables):

- `PORT` (default `3000`)
- `HOST` (default `localhost`). Set `HOST=0.0.0.0` so other computers in the clinic can connect to the host machine.
- `EXTENSION_TOKEN`: the shared secret the EVisionCare extension must send. If it isn't set, a random one is generated and printed on every start.

### Testing without EVisionCare

The patient list comes from the EVisionCare extension. To try the site without it, run a stand-in that sends made-up patients:

```bash
EXTENSION_TOKEN=dev npm start        # terminal 1
EXTENSION_TOKEN=dev npm run fake-ext # terminal 2
```

On Windows PowerShell, use `$env:EXTENSION_TOKEN="dev"; npm start` instead.

## Accounts and logins

Everyone logs in. The accounts are created automatically the first time the server starts:

| Username | Who | Can use |
|---|---|---|
| `kdelossantos`, `ggrewal`, `akhan`, `llesage`, `aohri` | Doctors | Doctor view (request imaging) and imaging room view |
| `coop` | Imaging technicians | Imaging room view only (acknowledge, complete, reorder) |

- **First login:** every account starts with the password `changeme` (set `DEFAULT_PASSWORD` to use a different one). The first time someone logs in, they must choose their own password before they can do anything else.
- **Changing a password later:** click **Settings** in the header. This logs that account out on every other computer.
- **Forgotten password:** on the host computer, run `npm run reset-password -- akhan` (any username), then restart the server. That account goes back to the default password and must change it at next login.
- **Requests are signed automatically:** the doctor's name on a request comes from whoever is logged in.
- **Storage:** passwords are stored only as salted scrypt hashes in `data/users.json`, never in plain text. That file is excluded from git. Back it up if you move the server to another computer.
- **Sessions:** sessions last 12 hours, and restarting the server logs everyone out.
- **Wrong passwords:** after 5 wrong attempts, that username is locked for a minute on that computer.

To add or remove an account, edit `SEED_ACCOUNTS` in `auth.js` and restart the server. Accounts removed from the list are deleted from `data/users.json`.

## Each doctor sees their own patients

- **Doctors:** the patient list on the left shows only that doctor's patients, matched from eVisionCare's "Dr Name" column using `evcNames` in `auth.js`. Patients whose doctor isn't matched show for every doctor, marked **Unassigned**.
- **The imaging queue:** shows everyone's queued patients, so doctors can see how busy imaging is. A doctor can only request or change imaging for their own (or unassigned) patients.
- **`coop`:** only receives the queue, and only uses `/tech`.

## EVisionCare extension

The `extension/` folder is the browser extension that sends the dashboard's patient list to the portal. See [extension/README.md](extension/README.md) for setup.

## Extension API

The extension sends the **full current list** of clinic patients whenever it changes (or on a timer):

```
POST /api/extension/patients
X-Extension-Token: <EXTENSION_TOKEN>
Content-Type: application/json

{ "patients": [ { "ref": "<stable id for this visit>", "name": "Jane D.", "doctor": "Dr. Keren" } ] }
```

- `name`: first name and last initial only.
- `doctor`: eVisionCare's "Dr Name" value, matched to an account's `evcNames`.
- `ref`: optional but recommended. It is any value that stays the same for the patient during the visit, so two patients with the same name aren't mixed up. If it is missing, the name is used.

The server reconciles the list each time: new patients are added and existing ones are updated. Patients missing from the list are removed, unless they still have an imaging request open; they stay until imaging is marked complete.

## Pages

- **Doctor view:** http://localhost:3000/ — request imaging and see the queue.
- **Imaging room view:** http://localhost:3000/tech — for technicians. Shows the full queue in large cards. **Acknowledge** takes the patient (they show as "NOW / In imaging" everywhere), and **Complete → destination** finishes them. The browser tab title shows how many are waiting.

Both views update live, filter by machine, and let staff reorder the waiting patients by dragging a card or using its arrow buttons. When a machine tab is selected, reordering only shuffles that machine's patients among themselves, and everyone else keeps their place.

## Doctor view layout

- **Top:** the imaging queue, with tabs to filter by machine (All, CLARUS, OCT, VF, AR, MYAH). Each computer remembers its tab. The patient in imaging is shown first, then waiting patients in order, with the tests and times ordered, how long each has waited, and where they go next. If the queue is wider than the screen, arrows at the edges scroll it and show how many more patients are off-screen.
- **Left:** patient list supplied by the EVisionCare extension (first name and last initial), with a search box and each patient's queue position.
- **Right:** imaging request for the selected patient:
  - **CLARUS:** UWF, WF, written instructions
  - **OCT:** Wellness, Macula, Optic Disc, Anterior Radial, Anterior Line, written instructions
  - **VF:** Threshold (24-2 / 10-2) × (Standard / Fast / Faster), Neuro Full 120, Binocular Esterman, Monocular Esterman, written instructions
  - **AR:** Autorefractor
  - **MYAH:** MYAH
  - Every test has an optional **time**
  - **Where to send the patient after:** Waiting room, See after, Checkout

Every open browser updates live through Server-Sent Events.

## Project structure

```
server.js              Node http server: static files, JSON API, live updates
public/index.html      Doctor view
public/tech.html       Imaging room view (technicians)
public/css/styles.css  Styles
public/js/catalogue.js Imaging options, doctors, destinations (edit this to change the options)
public/js/common.js    Shared helpers and the queue component (tabs, reorder, arrows)
public/js/app.js       Doctor view logic
public/js/tech.js      Imaging room view logic
public/login.html      Login page
public/settings.html   Settings (change password)
auth.js                Accounts, password hashing, sessions
scripts/reset-password.js  Reset an account to the default password
data/users.json        Accounts (created on first start, not in git)
scripts/fake-extension.js  Stand-in for the EVisionCare extension, for testing
extension/             The EVisionCare browser extension
```

## Privacy (PHIPA)

Patient data is held **in memory only**. Nothing is written to disk. The imaging request is discarded when it is marked complete, and the patient is discarded when EVisionCare no longer lists them. Restarting the server clears everything.

## Not built yet (from the proposal)

- HTTPS/TLS. Until this is added, passwords and patient names travel unencrypted over the clinic network, so this should come next if other computers connect over the network.
- Audit logging (s.10.1)
