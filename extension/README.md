# Milton Eye Care Portal Connector (browser extension)

A small Chrome/Edge extension that reads the patient list on the eVisionCare dashboard and sends it to the Milton Eye Care Portal. Doctors then pick patients from that list instead of typing names.

## What it sends

Only this leaves eVisionCare, for each patient on the dashboard:

| Field | Example | Why |
|---|---|---|
| Full name, first name first | `Jane Doe` | To identify the patient on every portal page |
| Doctor column | `Dr. Keren` | So each doctor sees only their own patients |
| A one-way hash of name + appointment time | `9f2c…` | A stable id for the visit, so two patients with the same name stay separate. It can't be turned back into a name; each computer uses its own random secret. |

**Rep appointments** ("Rep" in the Dr Name or App Type column; the value is set in Options) are sent marked as Rep. The portal shows them to co-op (the imaging room) only, not in any doctor's list.

It leaves out:

- **Closed patients.** The excluded statuses can be changed in Options.

The extension only sends data while an eVisionCare dashboard tab is open. Nothing is sent anywhere except the portal address you set.

## Install (Chrome or Edge)

1. Open `chrome://extensions` (or `edge://extensions`).
2. Turn on **Developer mode**.
3. Click **Load unpacked** and choose this `extension` folder.
4. Click the extension's icon, then **Options**:
   - **Portal address:** `https://localhost:3000`, or the host computer's address, e.g. `https://192.168.1.25:3000`. The computer must trust the clinic certificate first (see HTTPS in the main README). For an address other than localhost, the browser asks once for permission to contact it.
   - **Extension token:** the same value as `EXTENSION_TOKEN` on the portal server.
   - **Name order:** leave as **First Last** unless eVisionCare shows "Last First". Either way, the portal shows "First Last". Names in all capitals are shown as "Jane Doe"; mixed case such as "McDonald" is kept.

**Updating:** after pulling a new version, open `chrome://extensions` (or `edge://extensions`) and click the reload arrow on this extension, then refresh the eVisionCare tab. The portal shows a yellow banner while any computer is sending with an older version.

**Add a patient (version 0.9.3+):** for someone not on today's list (e.g. a walk-in). Only the **name** is taken from eVisionCare, nothing else. There are three ways:
- **Floating button:** when a patient's profile is open on the right of eVisionCare, a **+ Add [name] to the portal** button appears in the bottom-right corner. It isn't shown for patients already on today's list, who are added automatically. It adds them with no doctor; co-op or a doctor can assign one in the portal.
- **Popup:** with a profile open, a row selected, or a name highlighted, click the extension's icon. **Add a patient** is filled in with the name. Optionally pick a **doctor** (default: none), then click **Add to portal**. You can also type a name.
- **Right-click:** highlight a name, right-click it, then choose **Add "…" to the Milton Eye Care Portal**.
- **Hiding it (0.9.11+):** in **Options**, untick **Show “Add to portal”** and save. The floating **+ Add … to the portal** button on eVisionCare, the popup's Add a patient box and the right-click menu item all disappear; tick it again to bring them back. It's on by default.

How names are handled:
- The title ("Mr.", "Ms.", "Dr.") is removed, and names are tidied the same way as the list.
- Someone already on the portal's list isn't added twice.
- If the patient later appears on eVisionCare's list, the portal treats them as the same patient and keeps their tickets.
- A green message on the page confirms each add.

**Checkout Notes for doctors (version 0.9.6+):** when a doctor sends a patient to Checkout in eVisionCare, the **Ready For Checkout** window opens. The extension reads the patient's name from the top of that window; only the name is read, and name order doesn't matter. If that patient has an open ticket in the portal's **checkout queue**, a small card appears in the top-right corner:
- **The card** shows the checkout ticket as text, e.g.:
  - "Retail: Artificial tears, Omega-3 capsules - 2 bottles"
  - "Samples: Eye wipes sample"
  - "Follow-up: 18 months - Full exam, Dilation - Paperwork: Release Rx"
- **Add to Checkout Notes** (ticked) adds that text to the Checkout Notes box, after anything already typed there.
- **Add recall: [type] in [time]** appears when the ticket has a follow-up (other than "None"). Both dropdowns use eVisionCare's own recall choices and can be changed on the card before filling in. They start as a best guess from the ticket:
  - **Time:** 1 week, 3 months, 6 months, 1 year, 18 months and 2 years map to eVisionCare's 1 Weeks, 3 Months, 6 Months, 12 Months, 18 Months and 24 Months. "Next available" and "Other" have no match, so the box starts unticked until a time is picked.
  - **Type:** direct matches use eVisionCare's preset types:
    - Myopia Management → Myopia Follow Up
    - Cyclo → Cyclo Exam
    - Full exam (or no reason) → Routine Exam
  - **Custom reason (0.9.9+):** anything else uses **Custom reason…**, with a text box pre-filled with the ticket's reason. That covers contact lens visits (CL1/CL2/CL3), Partial, Dilation, and "Other" (the doctor's own words). The doctor can edit the text. The extension types it into the reason box under "Type of Recall" in eVisionCare's Add New window, so the pre-chosen time is still used. Picking a preset type from the dropdown switches back to that.
  - **When it ticks itself (0.9.16+):** the recall box ticks itself once there's a type or reason. The time doesn't have to be known.
  - **Times (0.9.16+):** the portal's 1 week / 3 / 6 months / 1 year / 18 months / 2 years map to eVisionCare's Recall In choices. An "Other" time in the doctor's words is matched too when eVisionCare has it, e.g. "2 weeks" → 2 Weeks, "1.5 years" → 18 Months. Otherwise (Next available, or a time eVisionCare doesn't offer) the time shows **Pick in eVisionCare**. **Fill in** then opens Add New, types the reason (e.g. `CL2`) into the box under the preset types, and leaves the window open so the doctor can pick the time and press **Ok**. Any later recalls are skipped and added by hand.
  - **How it's added:** a Routine Exam at 12, 18 or 24 months uses eVisionCare's quick 1 Year / 18 Months / 2 Years button. Everything else goes through **Add New**: the extension picks the type (or types the custom reason) and the time, and presses **Ok**.
  - **If a choice isn't in eVisionCare's list** (the clinic can change it), the Add New window is left open for the doctor to pick, and a message says so.
  - **Several recalls (0.9.12+):** if the doctor added more than one recall on the ticket, the card has one **Add recall 1 / 2 / 3…** row for each, each with its own type and time and its own tick box. **Fill in** adds the ticked ones one after another, waiting for each Add New window to close before starting the next. If one can't be added automatically, its window is left open and the rest are skipped, so the doctor can finish by hand.
- **Fill in** does the ticked parts. **Nothing is saved until the doctor presses Ready For Checkout**, so they can check or change it first.
- **Dismiss** hides the card. Until **Fill in** or **Dismiss** is pressed, the card keeps coming back while the window is open: if eVisionCare redraws the window, or the ticket is sent after the window was opened, the extension checks the portal again every few seconds (0.9.8+). After either button, that patient isn't offered again until the page is refreshed.
- **Records:** each offer is noted in the portal's audit log (no names or products).
- **No card? (0.9.7+)** With the Ready For Checkout window open, click the extension's icon. The **Checkout Notes** section says:
  - whether it sees the window, and which name it read;
  - what the portal answered: no patient by that name, no open checkout ticket, more than one match, portal too old, bad token, or portal unreachable.

  **Check again** re-asks the portal and shows the card again.

## RKT extras on the exam screen (0.9.14+)

eVisionCare's own XML import from the Nidek ARK-1 already fills in the **medians** (Auto 1 sphere / cylinder / axis, Keratometry K1 / K2 @ axis) and the **PD**. It leaves out the individual runs and the pupil sizes. With the **RKT Helper** running on the same computer (see `tools/rkt-helper`), the extension adds them:

- **Finding the right file:** after the import, the extension compares the boxes eVisionCare filled in with the helper's 5 newest RKT files. It picks the newest file whose values match every filled box: K values as power or radius, the K axis, the Auto 1 values, and the PD. At least 3 boxes must match. If nothing matches, no card appears.
- **The card** (bottom right) shows what will be added, with a tick box for each part:
  - **Note next to Keratometry:** every AR run (sphere, cylinder, axis, confidence index) and every KM run (K1 and K2 power@axis, radius), one run per line in a grid (`AR OD #1  +1.25  -2.25  x021  CI9`, then a blank line and `KM OD #1  K1 42.00@018 (8.03)  K2 44.25@108 (7.61)`). The medians aren't repeated.
  - **Note next to Pupillary Distance:** `Pupil size: OD … mm, OS … mm`.
  - Trial lens, contact lens and AR peripheral values are left out.
- **Fill in** adds the ticked parts on new lines after whatever is already in the note; nothing already there is changed. **Dismiss** hides the card. Either way, that file isn't offered again until the page is refreshed, and a file already in the note isn't offered again.
- Nothing is saved until the exam is saved in eVisionCare as usual.
- **Matching (0.9.15+):** a file needs at least 3 matching boxes, and at most 1 in 4 may differ (eVisionCare can round a box its own way). The PD boxes may hold the full PD or half of it per eye. If several files qualify, the one with the most matches wins.
- **No card?** On the exam screen, click the extension's icon. The **RKT runs** section says whether the RKT Helper answered, which values were read from the screen, and how many boxes matched or differed for each of the 5 files. **Check again** looks again and shows the card again.

## "Recall sent" notes on the Recall Reminder page (0.9.18+)

The **Recall app** (`recall_app.py`, the PatientEngage texting app) records the day each patient was texted. While it's open on the same computer, eVisionCare's **Recall Reminder** page shows a **Recall notes** panel in the bottom-left corner, listing everyone texted who doesn't have the note yet:

- It shows the next patient and the day they were texted, already filled in as the date. Patients texted before this version of the app have no saved date, so the date box shows today; change it if needed.
- **Add note** finds the patient's row (typing their name in the page's Search box if needed), opens their profile, opens **Notes**, adds `Recall sent: YYYY-MM-DD` and closes both windows. It then tells the app, which ticks the patient's **eVC note** column, and moves to the next patient. A patient who already has that exact note doesn't get it twice.
- **Skip** moves a patient to the end of the list, for example when they aren't in the list on screen (check the Month / Year / Status filters).
- **–** hides the panel for this tab.
- **Can't reach the Recall app?** The panel says why and has **Check again**. The app's window shows **Chrome extension link: ready … last asked HH:MM:SS** under the totals; if it never says "last asked", the extension isn't reaching it (different computer, or an old copy or old .exe of the app still running).

The app answers only on this computer (`http://127.0.0.1:47322`), and only the extension can use it.

## eVisionCare API setup (0.9.20+)

The portal is moving to talk to eVisionCare through eVisionCare's own API, so things done on the portal don't have to be done again in eVisionCare. See `docs/evc-integration.md`. On an eVisionCare tab, the popup's **eVisionCare API (setup)** section has **Test API** (does the API answer from this tab, and which fields a dashboard row has), and **Record eVisionCare's calls while you work** (off by default), which keeps only the field names and types of the calls eVisionCare's screens make, never values. **Copy for Claude** copies them. Refresh open eVisionCare tabs (F5) after updating, so the recorder starts.

**Several computers:** the extension can run on several computers at once (version 0.9.0 and later). Every computer gives a patient the same ID, made from the shared extension token, and the portal merges their lists. Each computer must use the same extension token. When upgrading from an older version, reload it on every computer, ideally at the start of a day. Until all of them are on 0.9.0, the old ones can still cause duplicates.
5. Open the eVisionCare dashboard. Within a few seconds, the icon's popup should say **Portal received N patients**.

**Checking it works:** click the extension's icon. The popup shows two lines:

1. **Whether it can see the EVisionCare patient list.** If not, it says why: EVisionCare isn't open, or it's open on a page other than the Dashboard.
2. **Whether the portal received the list,** or the error if sending failed (portal not running, wrong token, certificate not installed).

**Updating:** after pulling a new version, open `chrome://extensions` and click the extension's reload button. Unpacked extensions don't update by themselves. A portal address saved as `http://…` from before HTTPS is switched to `https://…` automatically.

Only one computer needs the extension: the one that keeps the eVisionCare dashboard open. That could be the front desk or the host computer.

## How the list is kept up to date

The extension **holds today's patients**, so the portal's list doesn't shrink when someone in EVisionCare looks at something else.

**Keeps updating:**
- **Arrivals:** a new patient is added as soon as they appear on the dashboard.
- **Doctor changes:** they're picked up on the next read.
- **Background tabs:** the dashboard is still read every few seconds when the tab isn't in view, and again right away when someone tabs back.

**Removes a patient only when:**
- EVisionCare shows them as **Closed**.
- The day ends. The list starts fresh each day.

**Does NOT remove anyone:**
- Switching to another tab or another EVisionCare page, or closing the EVisionCare tab.
- Viewing page 2 of the grid, searching or filtering the grid, or the grid reloading or going blank.
- Viewing another day's schedule. Rows dated another day are ignored.
- The portal restarting. The extension resends the held list within a minute.

A patient who is cancelled or rescheduled without being marked Closed stays on the portal until the end of the day.

## Matching doctors

eVisionCare's "Dr Name" column uses first names (e.g. `Dr. Keren`). Each portal account lists the name(s) it appears under in `evcNames` in `../auth.js`. Patients whose doctor matches no account show for every doctor, marked **Unassigned**.

## Testing without eVisionCare

`test/fake-dashboard.html` copies the dashboard's grid structure with made-up patients. It's used for automated testing, served in place of the eVisionCare address. `test/fake-recall.html` does the same for the Recall Reminder page, with its profile and Notes windows.
