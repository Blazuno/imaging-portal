# Chrome Web Store listing: Milton Eye Care Portal Connector

Copy each part into the Chrome Web Store developer dashboard. Upload the extension zip; this folder (`extension-store/`) is not part of it.

## Store listing tab

**Summary** (short description; the store takes it from the manifest):
> Sends the eVisionCare dashboard patient list (names, doctor and appointment order) to the Milton Eye Care Portal.

**Description:**
> For Milton Eye Care staff only. It connects the clinic's eVisionCare dashboard to the clinic's own internal portal, which runs on a computer at the clinic.
>
> • Sends today's dashboard list (patient names, doctor and appointment order) to the clinic's portal, so the imaging, optical and checkout queues stay up to date without retyping.
> • Add a walk-in, or the patient open in eVisionCare, to the portal from the popup or by right-clicking a highlighted name.
> • When a doctor sends a patient to checkout, it offers to fill in eVisionCare's Checkout Notes and add the recalls from the patient's portal ticket. Nothing is saved until the doctor presses Ready For Checkout.
>
> It only works with the clinic's own portal address and private extension token, entered in Options. It sends nothing to the developer or any third party.

**Category:** Productivity (Workflow & Planning)
**Language:** English

**Screenshots** (1280×800): `screenshot-1-checkout-notes.png`, `screenshot-2-portal.png`, `screenshot-3-popup.png`, `screenshot-4-options.png`
**Icon:** taken from the zip (`icon128.png`)

## Privacy tab

**Single purpose:**
> Connects the clinic's eVisionCare dashboard to the clinic's own patient-flow portal: it sends today's patient list to the portal, and fills in eVisionCare's checkout notes from the portal's checkout ticket.

**Permission justifications:**
- **storage:** saves the portal address, extension token and options on this computer, plus a copy of today's list so the portal stays current if the eVisionCare tab reloads.
- **alarms:** re-sends today's list to the clinic portal once a minute, so the portal keeps it while eVisionCare is open.
- **contextMenus:** adds a right-click "Add … to the Milton Eye Care Portal" item for a highlighted patient name.
- **scripting:** re-attaches the extension to eVisionCare tabs that were already open when the extension was installed or updated.
- **Host permission `miltoneyecare.2on-myevc.com`:** reads the dashboard list and the Ready For Checkout window on the clinic's eVisionCare site.
- **Host permissions `localhost` / `127.0.0.1` and optional `http(s)://*/*`:** to reach the clinic's own portal. Its address differs at each clinic computer (for example `https://192.168.1.25:3000`), so access to that one address is requested when staff save it in Options.

**Remote code:** No, I am not using remote code.

**Data usage:** tick
- **Personally identifiable information** (patient names)
- **Health information** (which clinic queue a patient is in, and their checkout and recall details)

Then tick all three statements: data is not sold to third parties; not used or transferred for purposes unrelated to the single purpose; not used to determine creditworthiness or for lending.

**Privacy policy URL:**
`https://github.com/blazuno/imaging-portal/blob/master/extension-store/PRIVACY.md`

## Distribution tab

**Visibility:** Unlisted
