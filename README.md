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

## Extension API

The extension sends the **full current list** of clinic patients whenever it changes (or on a timer):

```
POST /api/extension/patients
X-Extension-Token: <EXTENSION_TOKEN>
Content-Type: application/json

{ "patients": [ { "ref": "<stable id for this visit>", "name": "Jane D.", "caseStatus": "Pretest" } ] }
```

- `name`: first name and last initial only.
- `caseStatus`: optional; shown under the name.
- `ref`: optional but recommended. It is any value that stays the same for the patient during the visit, so two patients with the same name aren't mixed up. If it is missing, the name is used.

The server reconciles the list each time: new patients are added and existing ones are updated. Patients missing from the list are removed, unless they still have an imaging request open; they stay until imaging is marked complete.

## Pages

- **Doctor view:** http://localhost:3000/ — request imaging and see the queue.
- **Imaging room view:** http://localhost:3000/tech — for technicians. Shows the full queue in large cards. **Acknowledge** takes the patient (they show as "NOW / In imaging" everywhere), and **Complete → destination** finishes them. The browser tab title shows how many are waiting.

Both views update live, filter by machine, and let staff reorder the waiting patients by dragging a card or using its arrow buttons. When a machine tab is selected, reordering only shuffles that machine's patients among themselves, and everyone else keeps their place.

## Doctor view layout

- **Top:** the imaging queue, with tabs to filter by machine (All, CLARUS, OCT, VF, AR, MYAH). Each computer remembers its tab. The patient in imaging is shown first, then waiting patients in order, with the tests and times ordered, how long each has waited, and where they go next. If the queue is wider than the screen, arrows at the edges scroll it and show how many more patients are off-screen.
- **Left:** patient list supplied by the EVisionCare extension (first name and last initial, plus case status), with a search box and each patient's queue position.
- **Right:** imaging request for the selected patient:
  - **CLARUS:** UWF, WF, written instructions
  - **OCT:** Wellness, Macula, Optic Disc, Anterior Radial, Anterior Line, written instructions
  - **VF:** Threshold (24-2 / 10-2) × (Standard / Fast / Faster), Neuro Full 120, Binocular Esterman, written instructions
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
scripts/fake-extension.js  Stand-in for the EVisionCare extension, for testing
```

## Privacy (PHIPA)

All data is held **in memory only**. Nothing is written to disk. The imaging request is discarded when it is marked complete, and the patient is discarded when EVisionCare no longer lists them. Restarting the server clears everything.

## Not built yet (from the proposal)

- User login with a password for each user
- HTTPS/TLS
- The EVisionCare extension itself. The server side is ready (see Extension API); the extension still needs to read the names from EVisionCare's screen.
- Audit logging (s.10.1)
