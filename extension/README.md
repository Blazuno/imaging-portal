# MEC Imaging Portal Connector (browser extension)

A small Chrome/Edge extension that reads the patient list on the eVisionCare dashboard and sends it to the Imaging Portal. Doctors then pick patients from that list instead of typing names.

## What it sends

Only this leaves eVisionCare, for each patient on the dashboard:

| Field | Example | Why |
|---|---|---|
| First name + last initial | `Jane D.` | To identify the patient in the imaging room |
| Doctor column | `Dr. Keren` | So each doctor sees only their own patients |
| A one-way hash of full name + appointment time | `9f2c…` | To tell apart two patients with the same short name. It can't be turned back into a name; each computer uses its own random secret. |

It leaves out:

- **Closed patients.** The excluded statuses can be changed in Options.
- **Rep appointments.** The excluded "Dr Name" values can be changed in Options.

The extension only sends data while an eVisionCare dashboard tab is open. Nothing is sent anywhere except the portal address you set.

## Install (Chrome or Edge)

1. Open `chrome://extensions` (or `edge://extensions`).
2. Turn on **Developer mode**.
3. Click **Load unpacked** and choose this `extension` folder.
4. Click the extension's icon, then **Options**:
   - **Portal address:** `https://localhost:3000`, or the host computer's address, e.g. `https://192.168.1.25:3000`. The computer must trust the clinic certificate first (see HTTPS in the main README). For an address other than localhost, the browser asks once for permission to contact it.
   - **Extension token:** the same value as `EXTENSION_TOKEN` on the portal server.
   - **Name order:** leave as **First Last** unless eVisionCare shows "Last First".
5. Open the eVisionCare dashboard. Within a few seconds, the icon's popup should say **✓ Sent N patients**.

**Checking it works:** click the extension's icon. The popup shows two lines:

1. **Whether it can see the EVisionCare patient list.** If not, it says why: EVisionCare isn't open, or it's open on a page other than the Dashboard.
2. **Whether the portal received the list,** or the error if sending failed (portal not running, wrong token, certificate not installed).

**Updating:** after pulling a new version, open `chrome://extensions` and click the extension's reload button. Unpacked extensions don't update by themselves. A portal address saved as `http://…` from before HTTPS is switched to `https://…` automatically.

Only one computer needs the extension: the one that keeps the eVisionCare dashboard open. That could be the front desk or the host computer.

## Pages (25 per page)

The dashboard shows 25 patients per page by default, so the extension handles each page separately:

- **Visible page:** re-read every few seconds, so it keeps up as patients are booked, move along and close.
- **Other pages:** each page that has been viewed is remembered and included. They refresh whenever someone opens them.
- **Patients pushed off the visible page** (e.g. by a new booking) are kept until that page is viewed again.
- **Closed patients** are removed everywhere as soon as they show as Closed.
- **Each day starts fresh.**

**Best setup:** set eVisionCare's **Records Per Page** to 100 so the whole day fits on one page and every patient is always current.

## Matching doctors

eVisionCare's "Dr Name" column uses first names (e.g. `Dr. Keren`). Each portal account lists the name(s) it appears under in `evcNames` in `../auth.js`. Patients whose doctor matches no account show for every doctor, marked **Unassigned**.

## Testing without eVisionCare

`test/fake-dashboard.html` copies the dashboard's grid structure with made-up patients. It's used for automated testing, served in place of the eVisionCare address.
