# Milton Eye Care Portal

A local web app for Milton Eye Care doctors to request imaging, and for the imaging room to see a live queue.

## Starting the portal (for clinic staff)

On the host computer, double-click the **Milton Eye Care Portal** shortcut on the desktop (older setups: **Imaging Portal**).

- A blue window opens, then the portal opens in the browser after a few seconds.
- **Keep the blue window open.** You can minimize it, but closing it stops the portal for everyone.
- If the portal ever crashes, the window restarts it automatically after 10 seconds.
- If it says the portal is **already running**, it's open in another window; close the new one.
- **To restart it**, for example for the weekly restart: close the blue window, then double-click the shortcut again.
- Other computers use the address shown in the blue window under "On other computers", e.g. `https://192.168.1.25:3000`.

### First-time setup on the host computer (IT)

1. Install [Node.js](https://nodejs.org) (LTS). You can untick "tools for native modules"; they aren't needed.
2. Copy this folder to the computer.
3. Double-click **`Create Desktop Shortcut.bat`** once. This puts the **Milton Eye Care Portal** shortcut on the desktop.
4. Start the portal with the shortcut. If Windows Firewall asks, allow **Private networks**, so other clinic computers can connect.
5. Install the clinic certificate on each computer (see HTTPS below).
6. **Extension token:** the portal reads it from `data/extension-token.txt`, which is created on the first start. It must match "Extension token" in the extension's Options. Either copy the file's token into the extension, or open the file in Notepad, replace its contents with the token you already set in the extension, save, and restart the portal. Spaces and blank lines around the token are ignored.

The launcher's settings (port, whether other computers can connect) are at the top of `Start Imaging Portal.bat`.

## Run (developers)

Requires Node.js 18+. There are no dependencies to install.

```bash
npm start            # https://localhost:3000
```

Options (environment variables):

- `PORT` (default `3000`)
- `HOST` (default `localhost`). Set `HOST=0.0.0.0` so other computers in the clinic can connect to the host machine.
- `EXTENSION_TOKEN`: the shared secret the EVisionCare extension must send. Normally it's left unset and the token is read from `data/extension-token.txt`, which you can edit. If that file is missing, one is created on first start.
- `HTTPS` (default on). `HTTPS=0` turns encryption off. Only do that for testing on a single computer.
- `HTTP_PORT` (optional, e.g. `80`). Plain `http://` visits to this port are redirected to the HTTPS address.
- `TLS_HOSTS` (optional). Extra names or private IPs to put on the certificate, comma separated.

## HTTPS (encryption)

The portal uses HTTPS (TLS 1.2+), so passwords and patient names are encrypted on the clinic network. Everything stays local:

- **The clinic CA:** on first start, the server creates the clinic's own certificate authority (CA) and a certificate for this computer, in `data/tls/`.
- **What the certificate covers:** localhost, the computer's name and its private network addresses.
- **What the CA can vouch for:** it's restricted to local names and private addresses. Even if `data/tls/ca.key` were stolen, it couldn't be used to fake a real website.
- **Renewal:** the portal's certificate renews itself before it expires, and when the computer's network address changes. Computers don't need to reinstall anything when that happens.

### One-time setup on each clinic computer (Windows)

Chrome and Edge show **"Not secure"** until the computer trusts the clinic CA. The connection is still encrypted; the browser just can't yet confirm it's really the clinic's portal.

**Easiest:** copy **`Install Clinic Certificate.bat`** to the computer and double-click it.

- On the host computer it uses the certificate directly. On other computers it asks for the portal's address and downloads the certificate. Type its name (e.g. `frontdesk`) or number (e.g. `192.168.1.25`); a pasted full address like `https://frontdesk:3000` also works.
- Windows then asks *"Do you want to install this certificate?"* Check that the **Thumbprint** matches the one in the portal's blue window, then click **Yes**.
- Close all Chrome/Edge windows and reopen the portal. It should show a padlock.
- It installs for the current Windows user, with no administrator rights needed. Repeat it for each Windows user account that uses the portal.

**Still "Not secure"? Check these:**

- Chrome/Edge weren't fully closed. Close every window, including ones in the system tray.
- The portal was opened by an address not listed in its blue window. Use exactly those addresses.
- The certificate was installed by hand into the wrong store. Use the `.bat`, or follow the manual steps below.

**Manual install, instead of the `.bat`:**

1. **Get the certificate:** open `https://<host computer>:3000/ca.crt` and click through the warning this one time. The login page also has a "Download the clinic security certificate" link. Or copy `data/tls/ca.crt` from the host computer.
2. **Check it's the real one:** compare its SHA-256 fingerprint with the one the server prints when it starts. Double-click the file, then **Details**, then **Thumbprint**.
3. **Install it** in either of these ways:
   - Double-click the file, then **Install Certificate…**, **Local Machine**, **Place all certificates in the following store**, **Trusted Root Certification Authorities**, **Finish**.
   - Or, in a Command Prompt run as administrator: `certutil -addstore -f Root MEC-Imaging-Portal-CA.crt`.
4. Restart Chrome/Edge. The padlock should appear with no warning.

Chrome and Edge use the Windows certificate store, so the EVisionCare extension also needs this on its computer.

**Back up `data/`:** it holds the accounts and the certificates. If you move the server to a new computer, copy the whole folder. If `data/tls/` is lost, a new CA is created and every computer has to install the new one.

### Testing without EVisionCare

The patient list comes from the EVisionCare extension. To try the site without it, run a stand-in that sends made-up patients:

```bash
EXTENSION_TOKEN=dev npm start        # terminal 1
EXTENSION_TOKEN=dev npm run fake-ext # terminal 2
```

On Windows PowerShell, use `$env:EXTENSION_TOKEN="dev"; npm start` instead.

## Accounts and logins

Everyone logs in. Each account has one or more **flags**, and flags can be combined (e.g. Doctor + Owner):

| Flag | Can use |
|---|---|
| **Doctor** | Doctor view (requests for their patients); can also open the imaging room, optical and checkout pages |
| **Imaging (co-op)** | Imaging room (`/tech`) |
| **Optician** | Optical (`/optical`) |
| **Checkout** | Checkout / Retail (`/checkout`) |
| **Owner** | Owner page (`/admin`): retail products, samples and accounts |

Starting accounts, created the first time the server starts:

| Username | Who | Flags |
|---|---|---|
| `akhan` | Dr. Khan | Doctor + **Owner** |
| `kdelossantos`, `ggrewal`, `llesage`, `aohri` | Doctors | Doctor |
| `coop` | Imaging technicians | Imaging |
| `optician` | All opticians (one shared login, see *Opticians* below) | Optician |
| `skhan` | Seher Khan | Checkout |
| `ssingh` | Shelonda Singh | Optician + Checkout |

**Upgrading:** the first time this version starts, it removes the old individual optician accounts (`khiggs`, `mamobi`, `ctan`) and creates the shared `optician` account with the password `changeme`, to be changed at the first login. An old optician account that also had another flag keeps its account and loses only the Optician flag. Every other account and password is unchanged. `ssingh` (Shelonda Singh) keeps her own account with the **Optician + Checkout** flags; if a server had already removed it, it's created again with the password `changeme`, to be changed at her first login.

**Switching queues:** someone with more than one queue page, like Shelonda (Optician + Checkout), gets a switcher at the top of those pages in place of the page title: **Optical (n) | Checkout (n)**.
- **Counts:** each button counts the patients waiting there. Checkout's count includes checkout-desk messages.
- **Alerts from the other queue:** a new patient or desk message there turns that queue's count orange, makes its button flash, and plays the chime with a notification. Clicking the notification opens that page.
- **Who doesn't see it:** single-queue accounts and doctors, who already have links to every page.
- **Colour theme (everyone):** **Settings → Colour theme** offers presets (Milton Eye Care, Forest, Plum, Slate, Ocean, Berry) or your own three colours:
  - **Main:** header bars and queues. It sits behind white text, so a colour that's too light is refused.
  - **Accent:** buttons and links.
  - **Highlight.**

  It's saved with your account and applies on every page and computer you log in to. **Back to default** restores the Milton Eye Care colours.
- **Choose which queues alert you (everyone):** **Settings → Alerts** lists every queue the account can see (doctors see Imaging, Optical and Checkout; techs see Imaging and Optical) with a tick box for each. Ticked queues get a notification and chime for new patients and requested times wherever you are in the portal, and clicking it opens that queue. Your own queue starts ticked; other queues start unticked. Checkout-desk messages count as Checkout. The choices are saved with the account, so they apply on any computer. Multi-queue staff can also flip them with the 🔔 / 🔕 toggle on each switcher button. Counts and the flashing button still update when a queue's alerts are off.

**Opticians:** the opticians share the `optician` login. Who's working, and who takes each patient, is picked by first name:

- **Working today:** the optical page has a tick box for each optician. Ticked means working; unticked shows them as **offline** on every page. Ticks are cleared at the daily wipe, so each day starts with everyone offline.
- **Start:** pressing **Start** on an optical patient asks **"Who is handling [patient]?"** and lists only the opticians ticked as working. The patient then shows as "With Kennedy", and Kennedy shows as **with [patient]** on every page. This also applies when a doctor presses Start in their optical queue, or co-op presses **Start for optician**.
- **Several patients at once:** an optician who is already with someone can still be picked; the picker shows them as "also with [patient]", and they show as **with [patient], [patient]** everywhere. Each patient is completed separately.
- **Co-op starting for an optician:** on the imaging room page, co-op's optical queue has **Start for optician** (same "Who is handling?" picker) and **Return to queue**. Co-op can't complete or reorder optical patients. The audit log marks these starts as made for the optician.
- **Names:** the owner adds and removes names on **Owner → Opticians**. Patients already started keep the name they were started with.
- **Audit log:** records who ticked or unticked each name, and which optician started each patient.

**Managing accounts:** the owner does this on the Owner page (**Owner → Accounts**).

- **Who can be added or removed:** anyone, except that the owner can't remove themselves or their own Owner flag. At least one owner always remains.
- **What can be edited:** username, first name, "shown as" name (e.g. "Dr. Khan"), flags, eVisionCare doctor name (doctors only, to match their patients) and password.
- **Effect of changes:** they apply immediately. Renaming someone keeps them logged in, and removing someone logs them out.
- **Where accounts are stored:** in `data/users.json`. The list in `auth.js` is only used the very first time.
- **Checking an update arrived:** at start, the portal's window prints its **Version** (the latest change it's running, with its date and title), every account it loaded, and the full path of the accounts file it reads. The same version and path are shown under **Owner → Accounts**. A note in square brackets means the folder is on a branch other than `master`.
- **Editing `data/users.json` by hand:** use the Owner page instead where possible. If you do edit the file, stop the portal first; it only reads the file when it starts, and it rewrites the file whenever an account or password changes. On start, it repairs common mistakes and lists each fix in its window and the audit log:
  - Flags written as text (`"roles": "optician, checkout"`) or as `"role"` become a list.
  - Names like `optical` or `coop` become the right flag.
  - A capitalised username is lower-cased.
  - A plain `"password"` is replaced by a hash.
  - An account with no password hash gets `changeme`, to be changed at first login.

  A file that isn't valid JSON stops the start, with the line to fix, and the file isn't changed.

**Passwords:**

- **First login:** new accounts must choose their own password at first login. The owner can untick this when setting a password.
- **Changing a password later:** click **Settings** in the header. This logs that account out on every other computer.
- **Forgotten password:** the owner sets a new one on the Owner page. If the owner is locked out, run `npm run reset-password -- akhan` on the host computer and restart the server; that account goes back to `changeme`.
- **Storage:** passwords are stored only as salted scrypt hashes in `data/users.json`, never in plain text. That file is excluded from git. Back it up with the rest of `data/`.

**Other rules:**

- **Signed requests:** the doctor's name on a request comes from whoever is logged in.
- **Sessions:** they last 12 hours, and restarting the server logs everyone out.
- **Wrong passwords:** after 5 wrong attempts, that username is locked for a minute on that computer.

## Owner page

Owners see **Owner →** in the header. It has three tabs:

- **Retail products / Samples:** add or remove names. They fill the dropdowns on the doctors' Checkout / Retail tab, always in alphabetical order, and update live. Removing a name doesn't affect requests already sent.
- **Accounts:** see *Accounts and logins* above.
- **Opticians:** the optician first names, used for the "working today" tick boxes and the "who is handling" choice (see *Opticians* above).
- **Patient list:** when the day's patient list is wiped.
- **← Back to …:** top left, returns to the page you came from (e.g. the imaging room), or the doctor view if you opened Owner directly.
  - **Saved until the wipe:** the list (patients, tickets and queue order) is saved on the host computer, encrypted, so it comes back if the portal crashes or is restarted. Logins aren't saved, so everyone signs in again after a restart.
  - **Wipe every day at:** the time of the daily wipe (default 11:00 PM). Every patient and open request is cleared, for everyone.
  - **Next wipe:** a date and time for just the next wipe, e.g. a late clinic. After it, wipes go back to the daily time. It must be within 31 days.
  - **Portal off at wipe time:** the list is wiped as soon as it starts again.
  - **Wipe now:** clears the list straight away.
  - **After a wipe:** an eVisionCare page that's still open can't bring the same appointments straight back. Those rows are ignored for 12 hours, and new appointments come in as usual. This also applies after **Wipe now**, so only use it at the end of the day.

Product and sample names are kept in `data/products.json`. Changes to accounts and lists are recorded in the audit log.

## Audit log (PHIPA s.10.1)

Every action is recorded in `data/audit/audit-YYYY-MM.log`, one entry per line, with the time, the user and the computer's IP address:

- **Sign-in activity:** logins, failed logins, lockouts, logouts, password changes and resets.
- **Tickets:** sent, changed, sent on after a see-after, cancelled or closed (which tests, optical items and checkout items, and where the patient goes after imaging). Each step started, returned to the queue and completed, and each step that moves on to the next queue (e.g. optician after imaging). Queue reordering is also logged.
- **EVisionCare sync:** patients received from or discarded by the extension.
- **Patient list:** wiped (scheduled, missed while the portal was off, or Wipe now, with how many patients), restored after a restart (how many), and changes to the wipe time.
- **Co-op:** patients sent to dispensary (items only), and checkout-desk messages sent, changed and marked done (the option chosen; whether there was a note, never its text).
- **Opticians:** ticked / unticked as working (by first name), which optician started each optical patient, and names added or removed by the owner.
- **Server starts.**

**No patient names are logged.** A patient appears only as the portal's random ID for that visit. Written instructions are noted as "written instructions" but their text isn't copied, since it could contain health details.

**Tamper checks:** each entry includes a fingerprint of the previous one. If any entry is edited or removed from the middle, the check catches it. Run it with:

```bash
npm run verify-audit
```

Removing the *most recent* entries can't be detected this way. Back up `data/audit/` regularly, and keep it with the rest of `data/` when moving the server. Only the account running the server can read the files.

## Each doctor sees their own patients

- **Doctors:** the patient list on the left shows only that doctor's patients, matched from eVisionCare's "Dr Name" column using `evcNames` in `auth.js`. Patients whose doctor isn't matched show for every doctor, marked **Unassigned**.
- **The imaging queue:** shows everyone's queued patients, so doctors can see how busy imaging is. A doctor can only request or change imaging for their own (or unassigned) patients.
- **`coop`:** only receives the queue, and only uses `/tech`.

## EVisionCare extension

The `extension/` folder is the browser extension that sends the dashboard's patient list to the portal. See [extension/README.md](extension/README.md) for setup.

**Out-of-date extension:** the extension sends its version with each list. If any computer is sending with a version older than 0.9.1 (older ones give each computer its own patient IDs, which causes duplicates when several computers send; even older ones shorten names and leave out Rep appointments), every portal page shows a yellow banner saying how to reload it. The banner goes away once an up-to-date extension sends the list, or after 10 minutes with no list from an old one.

## Extension API

Each computer's extension sends the **full list it knows about** whenever it changes (or every minute):

```
POST /api/extension/patients
X-Extension-Token: <EXTENSION_TOKEN>
X-Extension-Version: 0.9.0
X-Extension-Source: <this computer's id>
Content-Type: application/json

{ "patients": [ { "ref": "<stable id for this visit>", "name": "Jane Doe", "doctor": "Dr. Keren" } ],
  "closed": [ "<ref of a patient seen as Closed>" ] }
```

- `name`: the patient's full name, first name first.
- `doctor`: eVisionCare's "Dr Name" value, matched to an account's `evcNames`.
- `ref`: optional but recommended. It is any value that stays the same for the patient during the visit, so two patients with the same name aren't mixed up. If it is missing, the name is used.

**Several computers can run the extension at once.**
- **Same IDs everywhere:** every computer gives a patient the same `ref`, made from the shared extension token.
- **Lists are merged:** the portal keeps each computer's latest list (by `X-Extension-Source`) and combines them. A computer's new list replaces only its own earlier one.
- **Staying on the list:** a patient stays while any computer has listed them in the last 10 minutes.
- **Leaving the list:**
  - A patient seen as **Closed** on any computer comes off, and another computer's older view can't bring them back. If the computer that saw them closed later lists them again, they're back.
  - A patient no computer lists any more comes off. One with an open request stays until it's finished.
  - A computer that stops sending (browser closed) drops out after 10 minutes.
- **After a restart:** for the first 2½ minutes nobody is removed, so every computer has time to send its list.
- **No duplicates from mismatched IDs:** the same full name, doctor and appointment time is treated as one visit, even if it arrives under different IDs (for example from an older copy of the extension that's still running). Copies already on the list are merged into one, keeping the one with tickets. If both copies have something open, they're left for a person to sort out. A merge is recorded in the audit log.
- **Version warning:** if any computer is sending with an extension older than 0.9.0, the yellow banner shows.

## Pages

- **Doctor view:** https://localhost:3000/ — request imaging and see the queue.
- **Checkout / Retail view:** https://localhost:3000/checkout, for checkout. It works like the optical view: a queue of patients whose ticket includes checkout, with the "Not finished yet" note when they still have imaging or optical open. It shows the retail products and samples requested, with notes, plus **Complete** (there's no Start step at checkout), notifications, chime and repeat reminders.
  - **Copy retail:** a ticket with retail products or samples has a **Copy retail** button. It copies them as plain text, one line each, ready to paste into eVisionCare or anywhere else, for example:
    `Retail: Artificial tears, Omega-3 capsules - 2 bottles`
    `Samples: Contact lens trial pair`
    The button shows **Copied ✓** for a moment. It's also in the read-only view of a finished ticket under **Show sent today**.
- **Optical view:** https://localhost:3000/optical — for the optician. Works like the imaging room, but shows the optical queue: what each patient needs (POF lens update, à la carte, package deal, adjustments, warranties, notes), with **Start** and **Complete**. Across the top, **Working today** has a tick box per optician, and Start asks who is handling the patient (see *Opticians*). Two extras:
  - **Not finished yet:** a patient whose ticket also has imaging or checkout open is still in the optical queue, with a note on the card saying where they're waiting or busy.
- **Imaging room view:** https://localhost:3000/tech — for technicians. It's laid out like the doctor page: the imaging queue and the **optical queue** side by side across the top. In the optical queue co-op can **Start for optician** (see *Opticians*) and **Return to queue**, but not complete or reorder; clicking a card opens that patient. Each optician is shown as **free**, **with [patient]** or **offline**. the patient list on the left, and the selected patient on the right. The list scrolls on its own, so a long day never pushes the queue off the screen.
  - **Imaging cards:** each test is on its own boxed line, numbered **1/3, 2/3, 3/3** when there's more than one, so the later tests on a long ticket aren't missed. Tests for a machine other than the selected tab are shown faded and unboxed. The doctor's small cards still show the tests as one short line.
  - **All patients (left):** every patient on today's list (all doctors, in eVisionCare order, plus **Rep** appointments, tagged "Rep", which co-op sees but doctors don't. Rep is read from eVisionCare's **App Type** or **Dr Name** column; extension 0.9.1 or later is needed), with a search box and a count. Each shows the doctor, the location, and where the patient is in their ticket (e.g. "Imaging: waiting", "Optical: later in ticket"). It doesn't show what was requested. Click a patient, or their card in the queue, to open them on the right, which has two tabs:
    - **Imaging:** the same tests as the doctor's Imaging tab (with options, times, trial lens and notes), plus **Where is the patient?** (required): Exam room, Waiting room or Not here yet. **Not here yet** sets the ticked tests' times to the eVisionCare appointment, as on the doctor's form. **Send to imaging** puts them in the imaging queue with "Sent by Co-op (Imaging)" on the card. A patient who already has imaging can't get a second request here (the tab says so); the doctor changes it. The doctor can still add Optical or Checkout to the ticket, and the imaging keeps its place in the queue.
    - **Dispensary:** the same choices as before: Order glasses, Pickup (Glasses and/or Lens), Repair, or Other (with a note, which is required). The patient joins the optical queue, with "Sent by Co-op (Imaging)" on the card. If they're still in the imaging queue, they go to dispensary after imaging, as part of their ticket. A patient who already has an optical request can't be sent again; the tab says so.
    - **Checkout desk:** a message for the checkout desk. It doesn't put the patient in the checkout queue. Choose **Insurance is still the same**, **Has insurance that needs to be added to file** or **Paying out of pocket** (click a choice again to clear it). Under those, tick **Ready for drops** and/or **Wants to book an appointment** if needed. They can go on their own or with any of the three, and/or write a note. The checkout page shows it under **Checkout desk** with a notification and chime, and the desk presses **Done** when it's dealt with. Co-op can edit or remove the message until then. A patient with an open desk message stays on the list even after eVisionCare drops them.
  - **Show sent patients (n):** like the doctor's list, patients already in a queue (or with a checkout-desk message) move to a **Sent to a queue or the desk** section, shown with this toggle. Searching always finds them.
  - **Remove from list:** opening any patient shows **Remove from list** (patients added by hand also get **Edit details**).
    - **Remove from list:** takes them off the list, e.g. a no-show or a duplicate. If they still have something open (a queue or a desk message), it says so, and removing clears that too. A patient from eVisionCare stays off for the rest of the day: the extension doesn't bring them back. If they're needed again, add them with the extension's **Add to portal** (or + New patient).
    - **Edit details:** change the first or last name, or the doctor they're seeing (the same form as New patient). Patients from eVisionCare can't be edited here; fix those in eVisionCare.
    - **Logging:** both are recorded in the audit log.
  - **+ New patient** (above the list): adds a patient by hand, e.g. a walk-in, or when the eVisionCare extension is down. It adds them to **All patients** and opens them, ready to send to dispensary or the checkout desk.
    - **Names:** first and last name, shown in full.
    - **Seeing doctor (optional):** puts the patient in that doctor's list, tagged **"Added manually"**, so the doctor can send imaging, optical or checkout requests as usual.
    - **How long they stay:** a patient with no doctor is removed once their dispensary visit (and any desk message) is done. A patient with a doctor stays in that doctor's list for the day, even while the extension is sending updates. They're cleared at the daily wipe (see Owner page), or the doctor can remove them sooner with the **×** next to their name, once nothing is open for them. Doctors have the same **×** for patients from eVisionCare, who then stay off the list for the rest of the day.
- **Imaging room details:** Shows the full queue in large cards. **Start** takes the patient (they show as "NOW / In imaging" everywhere), and **Complete → next step** (Optician, Checkout, Waiting room or See after) finishes them. The browser tab title shows how many are waiting.

**Every queue** (imaging, optical and checkout, on every page including the doctor page's two queues) also has:

- **Remove:** every card has a small **Remove** button. Anyone who can see a queue can use it, e.g. when someone was sent there by mistake. It asks first, then takes the patient out of that queue only. The rest of their ticket carries on, so the next step joins its queue. Each removal is recorded in the audit log with who did it. (Co-op can also remove from the optical queue they view.)
- **Doctor filter:** All doctors, one doctor, or **No doctor** (e.g. walk-ins). The machine tabs' counts and the "sent" list follow it. Reordering while filtered only moves that doctor's patients among themselves, like the machine tabs. Each computer remembers its choice.
- **Show sent today (n):** who has finished that step today, newest first, with:
  - the time;
  - where they went next (e.g. "→ Optician", "→ Waiting room", "→ Done");
  - who handled them;
  - their doctor.

  The list follows the doctor filter and machine tab. It survives a restart and is cleared at the daily wipe. Staff see the sent list for their own queues; doctors see all three.

  **View ticket** on any entry reopens what was written for that step, read-only: the tests and notes, optical items and notes, or checkout products, samples and follow-up. It also shows who finished it, when, and where the patient went next. Finished tickets stay viewable until the daily wipe. Tickets finished before this update have no View button.

  **Undo** (next to View ticket) brings a patient completed by mistake back to that queue, in their old place and with their original wait time. They also leave "Sent today".
  - **Who can use it:** the staff who work that queue, and doctors. View-only users don't get it, e.g. co-op looking at the optical queue.
  - **Imaging:** undoing an imaging ticket also takes the patient off "back with the doctor".
  - **Patients who left the list:** someone who dropped off when they were completed (gone from eVisionCare, or an optical-only walk-in) comes back too.
  - **When it can't undo:** if the doctor has already sent a new request for that queue, Undo says so and changes nothing.

Both views update live, filter by machine, and let staff reorder the waiting patients by dragging a card or using its arrow buttons. When a machine tab is selected, reordering only shuffles that machine's patients among themselves, and everyone else keeps their place.

## Notifications and chime (imaging room and optical)

The imaging room page (`/tech`) and the optical page (`/optical`) can show **Windows notifications**. Chrome and Edge show them as normal Windows pop-ups, with a sound, and they're kept in the notification centre. You get one when:

- **A new patient is added to the queue.** Example: *"New patient for imaging: Jane Doe – OCT Macula · then See after"*.
- **A requested time is reached** for a patient still waiting. Example: *"2:30 PM: Jane Doe is due"*. This one stays on screen until it's dismissed. If the time had already passed when the page was opened, it shows straight away.
- **Optical page:** a patient joins the optical queue, either sent by a doctor or handed off after imaging.

**Repeat reminders:** tick **Repeat every [5] min** to get one reminder listing everyone still waiting to be started, e.g. *"Still waiting for imaging: 2 patients – Jane Doe (12 min), Sam Kim (7 min)"*. Set the number of minutes in the box. Each computer remembers its own setting. On the Imaging Room page, the reminders pause while someone's imaging is in progress (on the machine tab that's showing), because co-op is busy. A new ticket still alerts once as usual, and the reminders come back after the patient is completed or returned to the queue.

**Imaging booked for later:** a patient counts as booked for later when every imaging test on their ticket has a requested time and the earliest hasn't come yet. On a machine tab, only that machine's tests count.
- **Queue position:** booked patients sit at the back of the imaging queue, in time order, with their time shown ("at 2:30 PM") instead of the waiting time. They have no move arrows and can't be dragged, because their place follows the clock.
- **When their time comes:** they move up on their own, back to the place they'd have had from when they were sent. The usual "is due" alert fires.
- **Repeat reminders** leave them out until their time comes, on the imaging, optician and checkout pages alike.
- **Not here yet:** a patient marked Not here yet counts as booked for the earliest time on their imaging, even if some tests have no time. With no time at all (e.g. added by hand), they're left out of repeat reminders until they're marked as here.
- **Everyone else** can still be reordered as before.
- **Hide booked for later:** tick it at the top of the imaging queue (next to the Doctor filter) to hide booked tickets. Each one shows up as a regular ticket when its time comes, within half a minute. The label shows how many are hidden, and the machine-tab counts leave them out. Each computer remembers the choice.


**Chime:** the **🔊 Chime** button plays a short two-note sound with every alert, even when Windows notifications are off. Next to it, the **Volume** slider sets how loud it is: 80% to start, and letting go plays a sample. **Test** plays the chime at that volume any time, even when the chime is switched off, to check the speakers. Click it to turn it on or off; each computer remembers the choice. Browsers only allow sound once the page has been clicked, so click anywhere on the page once after opening it.

A few details:

- **Machine tabs:** alerts follow the selected tab. A computer showing the **OCT** tab only gets OCT alerts; **All** gets everything.
- **Clicking a notification** brings the portal to the front and flashes that patient's card.
- **The page must stay open:** the `/tech` page has to be open on that computer. It can be minimized or behind other windows, but not closed.

**Turning them on (once per computer):** on the imaging room page, click **🔔 Enable notifications**, then **Allow**. When on, the button shows "Notifications on"; click it to send a test.

**If nothing pops up:**

- **Button says "blocked":** click the padlock left of the address, then **Site settings → Notifications → Allow**, and reload the page.
- **Windows settings:** check **Settings → System → Notifications**. Notifications must be on, and **Google Chrome** / **Microsoft Edge** must be allowed.
- **Do not disturb / Focus:** turn it off, or it hides the pop-ups.
- **Certificate:** notifications only work on `https://` with the clinic certificate installed.

## Doctor view layout

- **Top:** the imaging queue, with tabs to filter by machine (All, CLARUS, OCT, VF, AR, MYAH). Each computer remembers its tab. The patient in imaging is shown first, then waiting patients in order, with the tests and times ordered, how long each has waited, and where they go next. If the queue is wider than the screen, arrows at the edges scroll it and show how many more patients are off-screen.
- **Doctor bubbles:** on every queue card, the doctor's name is a bubble in that doctor's colour. Doctors also see it on their own patient list and next to "Requested by" on the ticket. Each doctor picks theirs in **Settings → Your colour on queue cards**; without a choice it's a plain bubble.
- **+ New patient** (above the doctor's list): adds a walk-in or anyone not on the eVisionCare list. The doctor defaults to you, and the patient opens ready for a ticket.
- **Compact cards:** on the doctor page both queues use compact cards. Each request is summed up in at most two lines; hover for the full text, or open the patient for everything. That keeps the imaging and optical queues the same height.
- **Top right:** the **optical queue**, so doctors can see when the optician has started their patients. Above it, each optician is listed by first name as **free** (green), **with [patient]** (orange, they've started someone) or **offline** (not ticked as working on the optical page). Started cards say who has the patient, e.g. "With Kennedy". Those patients show as **NOW · With optician**; waiting patients show their place in line. Cards for the doctor's own patients have a **"Yours"** tag, in both queues. Clicking one of your own opens their Optical / Dispensary tab. On narrow screens the two queues stack.
- **Left:** patient list supplied by the EVisionCare extension (full names), with a search box and each patient's queue position. It's in the **same order as eVisionCare** (by appointment time).
  - **Sending:** once a doctor sends a patient to any queue, they leave this list. They come back when all their requests are finished, e.g. for a "see after".
  - **Show sent patients (n):** lists those patients in a **Sent to a queue** section underneath, with their badges. They can still be opened to change or cancel a request. Each computer remembers the setting. Patients added by hand go by the time they were added.
- **Right:** requests for the selected patient.
  - **Where is the patient? (required with imaging):** **Exam room**, **Waiting room** or **Not here yet**. It must be chosen when the ticket includes imaging; for optical or checkout only it's optional. It shows on every card and alert. If a request is already open, changing it saves straight away.
  - **Not here yet:** the patient hasn't arrived. Every ticked imaging test with no time gets their eVisionCare appointment time (it says which, e.g. "Imaging times are set to their appointment (2:30 PM)"), so the ticket waits as **booked for later** and becomes a regular ticket at that time. A time typed by the doctor is kept. Patients added by hand have no appointment time, so the doctor sets the times. Changing an open ticket to Not here yet fills its missing times the same way, while the imaging hasn't started.
  - The **Imaging** tab:
  - **CLARUS:** UWF, WF, written instructions
  - **OCT:** Wellness, Macula, Optic Disc, Anterior Radial, Anterior Line, written instructions
  - **VF:** Threshold (24-2 / 10-2) × (Standard / Fast / Faster), Neuro Full 120, Binocular Esterman, Monocular Esterman, written instructions, and an optional **trial lens** (OD / OS, each Sph / Cyl / Axis). Sph and Cyl take quarter steps from -30 to +30 ("pl" or "plano" means 0). Axis is 1 to 180 and is needed whenever there's a cylinder. The imaging card shows it as e.g. "Trial lens OD -2.25 -0.50 × 90 · OS Plano".
  - **AR:** Autorefractor
  - **MYAH:** MYAH
  - Every test has an optional **time**

  The **Checkout / Retail** tab has three parts:

  - **Retail product** and **Samples:** each has a dropdown, in alphabetical order, of names the owner adds on the Owner page, plus an "Additional notes here" box. **+ Add another product / sample** adds more dropdowns, so one ticket can include several; the × removes one. The same product picked twice is only listed once. A note can be used instead of a dropdown choice.
  - **Follow-up:**
    - **When:** a row of buttons: **None (no follow-up)**, Next available, 1 week, 3 months, 6 months, 1 year, 18 months, 2 years or Other. Pick one, or click the chosen one again to clear it. **None** greys out the reasons, while paperwork can still be ticked, and the checkout card says "No follow-up".
    - **Reason:** Full exam, Partial, Dilation, Cyclo, CL1, CL2, CL3 or Myopia Management. Tick any that apply.
    - **+ Add another recall:** adds another recall with its own **When** and **Reason**, like **+ Add another product**. For example, 6 months · Cyclo and 1 year · Full exam. It allows up to 5 recalls in all, and the × removes one. A recall left blank is ignored. Paperwork and notes stay once per ticket. Not available with **None**. The checkout card lists them in order, separated by ";", e.g. "1 year · Full exam; 6 months · Cyclo".
    - **Paperwork:** Release Rx, Release TPA prescription (pharmacy), Patient consent release form, Email retinal imaging or Email myopia management info. Tick any that apply.
    - **Notes:** an "Additional notes here" box.
    - **Other:** each list (When, Reason, Paperwork) also has **Other**. Choosing it opens a box for the custom request, e.g. "2 weeks", which must be filled in. The checkout card shows that text in its place; the audit log just records "Other".
    - **Required:** any one of these is enough, so it can be used for paperwork only.

  The **Optical / Dispensary** tab:

  - **Options:** POF Lens Update, À la carte, Package Deal, Adjustments, Myopia Management and Warranties. Each has an "Additional notes here" box, and there's a notes box at the end for specific requests.
  - **Warranties:** has two sub-checkboxes, **Lenses** and **Frames**. Tick one or both.
  - **Optical details:** like imaging requests, they're only kept until the daily wipe (see Privacy). The audit log records which items were requested, never what was typed.

  **One ticket for everything.** Under the tabs there's one **Send ticket** button. Whatever is filled in on any of the three tabs is sent together. The line above the button shows what's on it, e.g. "This ticket: Imaging + Optician + Checkout (each in its own queue right away)".

  - **Queues:** every part goes to its own queue **right away**, so each department sees only its own part. Imaging, the optician and checkout can take the patient in whatever order works. The order can change as needed.
  - **"Not finished yet" note:** each card says where else the patient still has something open, e.g. "Not finished yet: waiting for imaging · waiting for checkout". If they're with another department at that moment, it turns orange: "Busy elsewhere: in imaging now" or "with Kennedy". It's only a heads-up; nobody is stopped from starting or completing.
  - **After imaging (optional):** tick **Do you want to see this patient again?**, then choose **See right after imaging** or **Wait in the waiting room**. If it's left unticked, the imaging room just sees **Complete**, and the patient's imaging is simply done. Cards show the choice as "See after" / "Waiting room".
    - **Ticket also has Optician / Checkout:** those are already in their queues. Their cards show a yellow **Doctor: See after** / **Doctor: Waiting room** tag, so they know what the doctor wants.
    - **Imaging only:** the patient comes back to you and **the ticket stays open**. They return to your main list marked **Back · See after** (or **Back · Waiting room**). Add Imaging, Optical or Checkout and press **Send on**, or press **Close ticket** if nothing else is needed.
    - **Waiting room** also sets the patient's location to the waiting room once imaging is done.
  - **Tab status:** each tab shows its step's status, e.g. "waiting", "in imaging" or "with optician".
  - **Changing a ticket:** edit any tab and press **Update ticket**. Unticking everything on a tab removes that step, after a confirmation. Steps that are already finished are cleared from the tabs, so they aren't sent again.
  - **Did it go through?** While sending, the button says "Sending…". Once the portal has it, the button shows **✓ Sent** / **✓ Updated** for a moment, and a green line underneath says when, for whom and which queues, e.g. "✓ Updated at 2:41 PM: Jane Doe's ticket (Checkout). It's in that queue now."
    - **Changes after sending:** editing the ticket afterwards turns that line yellow: "You've changed this ticket since it was sent. Press Update ticket to send the changes."
    - **If it fails:** the line turns red ("✗ Not sent"), with the reason above it.
    - **Picking another patient** clears it.
  - **Cancel ticket:** removes every step that's still open.

Every open browser updates live through Server-Sent Events.

## Project structure

```
server.js              Node http server: static files, JSON API, live updates
public/index.html      Doctor view
public/tech.html       Imaging room view (technicians)
public/optical.html    Optical view (optician)
public/checkout.html   Checkout / Retail view
public/admin.html      Owner page (products, samples, accounts)
public/css/styles.css  Styles
public/js/catalogue.js Imaging options, doctors, destinations (edit this to change the options)
public/js/common.js    Shared helpers and the queue component (tabs, reorder, arrows)
public/js/app.js       Doctor view logic
public/js/tech.js      Imaging room view logic
public/js/optical.js   Optical view logic
public/js/checkout.js  Checkout view logic
public/js/admin.js     Owner page logic
public/login.html      Login page
public/settings.html   Settings (change password)
auth.js                Accounts, password hashing, sessions
tls.js                 HTTPS certificates (clinic CA + server certificate)
audit.js               Audit log (PHIPA s.10.1)
scripts/verify-audit.js  Checks the audit log hasn't been altered
scripts/reset-password.js  Reset an account to the default password
Start Imaging Portal.bat     Windows launcher (double-click to start)
Create Desktop Shortcut.bat  Puts a "Milton Eye Care Portal" shortcut on the desktop
Install Clinic Certificate.bat  Makes Chrome/Edge trust the portal (run once per computer)
data/users.json        Accounts (created on first start, not in git)
data/tls/              HTTPS certificates and keys (created on first start, not in git)
data/audit/            Audit log files (not in git)
data/products.json     Retail product, sample and optician names (not in git)
data/on-duty.json      Opticians ticked as working today (not in git)
data/settings.json     Daily wipe time and next wipe (not in git)
data/patients.enc      Today's patient list, encrypted, until the wipe (not in git)
data/patients.key      Key for patients.enc (not in git)
patient-store.js       Saves / restores the patient list, and the wipe schedule
scripts/fake-extension.js  Stand-in for the EVisionCare extension, for testing
extension/             The EVisionCare browser extension
```

## Privacy (PHIPA)

Patient data is kept only **until the daily wipe** (Owner page → Patient list):

- **What's saved:** patients' full names, the requests and their notes, and queue order.
- **Where and how:** in `data/patients.enc` on the host computer, encrypted with AES-256-GCM, so the list survives a crash or restart.
- **The key:** a random key in `data/patients.key`. Both files are readable only by the account running the portal.
- **At the wipe:** everything is cleared and the file is overwritten with an empty list. Wiped eVisionCare rows are remembered for 12 hours only as one-way fingerprints, never names.
- **Portal off at wipe time:** the list is wiped as soon as it starts.
- **During the day:** a request is discarded when it's completed, and a patient with nothing open is discarded when eVisionCare no longer lists them.
- **Backups:** keep `patients.enc` and `patients.key` out of any copy that leaves the clinic. A backup of `data/` for accounts and certificates doesn't need them.

The audit log is the only lasting record of activity. It identifies patients only by a random per-visit ID (see Audit log).
