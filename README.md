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

## Layout

- **Left:** patient list (first name and last initial only), with queue position and status. Imaging staff use **Start imaging** and **Complete** here.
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
public/index.html      Page layout
public/css/styles.css  Styles
public/js/catalogue.js Imaging options, doctors, destinations (edit this to change the options)
public/js/app.js       Browser logic
```

## Privacy (PHIPA)

All data is held **in memory only**. Nothing is written to disk. A patient is discarded when they are marked complete or removed. Restarting the server clears everything.

## Not built yet (from the proposal)

- User login with a password for each user
- HTTPS/TLS
- EVisionCare accessory extension to fill in the patient list automatically (patients are entered by hand for now)
- Audit logging (s.10.1)
