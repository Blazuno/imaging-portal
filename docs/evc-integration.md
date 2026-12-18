# Portal ↔ eVisionCare integration (plan and API notes)

Goal: one click instead of two. What staff do on the portal is written to eVisionCare
(and the other way round), so nothing has to be entered twice.

## How it talks to eVisionCare

eVisionCare's screens load and save everything through its own JSON API at
`https://<clinic>.api.2on-myevc.com/ws/...`. The login is the browser's eVisionCare
cookie, with no other token, so the extension can call the same API from a logged-in
eVisionCare tab, as the person logged in there. The portal never logs in to
eVisionCare and never stores an eVisionCare password.

- Portal → eVisionCare: the portal keeps a list of actions to do (for example
  "status: Ready For Checkout"). The extension, in an open eVisionCare tab, does them
  through the API and reports back. The portal shows whether each one worked.
- eVisionCare → portal: the extension reads the dashboard through the API
  (`dashboardappointmentsbetween`) instead of reading the screen.
- What the portal receives stays minimal (PHIPA). eVisionCare's own ids for an
  appointment stay in the extension, matched to the portal's one-way patient id.

The API is undocumented and can change with eVisionCare updates. Every write is
checked, and anything that fails falls back to the current way, with a message.

## Calls found in eVisionCare's code (to be confirmed with the setup recorder)

| What | Call | Body |
|---|---|---|
| Dashboard list | `POST /appointment/dashboardappointmentsbetween/{from}/and/{to}` | `{page_size, case_date, doc_id, patient_name, hide_no_show, hide_closed, hide_cancel, hide_optical_adj_pu, from, sortfield, sortorder, needPagination}`; reply `data.data[]` with `first_name, last_name, case_status, ecrq_id, case_id, doc_id, pat_id, app_date, doctor_name, room_name, ...` |
| Change status | `PUT /appointment/casestatus` | `{ecrq_id, statusTo, substatus, DOC_ID, current_time, module: "Dashboard"}` |
| Checkout notes | `PUT /appointment/patientnotes` | `{note, case_id, field: "checkout"}`; it replaces the whole note, so read it first: `GET /emr/patientcheckoutnote?case_id=` |
| Appointment notes | `PUT /appointment/patientnotes` | `{note, ecrq_id, field: "appointment"}` |
| Patient notes (profile → Notes) | `GET /user/usernote?pat_id=`, `POST /user/usernote` | `{pat_id, note_by, note_date, note_text, app_id}` |
| Recalls | `POST /recall/singlepatactiverecall`, `POST /recall/getpatactiverecall` | many fields; to be confirmed |

## Status mapping (proposed)

| Portal | eVisionCare status |
|---|---|
| Imaging requested (queued) | Ready For Pretest |
| Imaging started | Pretest In Progress |
| Imaging returned to queue | Pushback to Pretest |
| Imaging done, back to the doctor | Ready For OD |
| Optical requested / next | Ready For Optical |
| Optical started | Optical In Progress |
| Checkout requested / next | Ready For Checkout |
| Checkout started | Checkout in Progress |

Other eVisionCare statuses: Arrived, Exam In Progress, Ready for Optical/Adj/PU, Closed,
Cancel, No Show.

## Setup recorder (extension 0.9.20+)

The popup on an eVisionCare tab has **eVisionCare API (setup)**:
- **Test API**: asks the API for today's dashboard and shows the number of open
  appointments and the field names and types of a row (no values).
- **Record eVisionCare's calls while you work** (off by default): keeps the shape of
  each call eVisionCare's screens make: method, address with ids, dates and names
  removed, and field names with value types. No values are kept.
- **Copy for Claude** copies what was recorded, to paste into the chat. **Clear** empties it.
