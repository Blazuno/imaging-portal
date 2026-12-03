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

How names are handled:
- The title ("Mr.", "Ms.", "Dr.") is removed, and names are tidied the same way as the list.
- Someone already on the portal's list isn't added twice.
- If the patient later appears on eVisionCare's list, the portal treats them as the same patient and keeps their tickets.
- A green message on the page confirms each add.

**Checkout Notes (version 0.9.5+):** when the **Checkout** window (or the patient panel) is open in eVisionCare, the extension reads the patient's name from it. Only the name is read; name order doesn't matter. If the portal has an open checkout ticket for that patient with retail products or samples, a small card appears in the top-right corner:
- **The card** shows only the **products and samples** requested, plus any note typed against them, e.g. "Retail: Artificial tears, Omega-3 capsules - 2 bottles / Samples: Eye wipes sample". Follow-up and everything else on the ticket is left out.
- **Fill Checkout Notes** clicks the pencil next to "Checkout Notes" in the patient panel. That opens eVisionCare's own Checkout Notes box, and the items are added after anything already there. **Nothing is saved until you press Update.** (The notes card in the Checkout window itself only displays the notes in eVisionCare, so it can't be typed into.)
- **If you open the Checkout Notes box yourself,** an "Add to notes" card sits just above it.
- **The box holds 255 characters.** If the items don't all fit, the ones that fit are added and a message lists the rest.
- **If the patient panel isn't showing,** the text is copied instead: open Checkout Notes with the pencil, press Ctrl+V, then Update.
- **Dismiss** hides the card. It's offered once per patient while the page is open.
- **Records:** each offer is noted in the portal's audit log (no names or products).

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

`test/fake-dashboard.html` copies the dashboard's grid structure with made-up patients. It's used for automated testing, served in place of the eVisionCare address.
