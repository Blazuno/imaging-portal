# Privacy Policy: Milton Eye Care Portal Connector

_Last updated: December 9, 2026_

The Milton Eye Care Portal Connector ("the extension") is a Chrome extension used by staff at Milton Eye Care. It connects the clinic's eVisionCare practice software to the clinic's own internal portal, which runs on a computer inside the clinic. This policy explains what the extension reads, where that information goes, and what it does not do.

## Who it is for

The extension only works for Milton Eye Care staff. It does nothing until the clinic's own portal address and the clinic's private extension token are entered in its Options page. Without that token, it does not send anything anywhere.

## What it reads

The extension only runs on the clinic's eVisionCare site (`miltoneyecare.2on-myevc.com`). From those pages it reads only:

- **Today's dashboard list:** each patient's name, the doctor's name, the appointment time (used only to keep the list in order), the case status (to leave out closed visits) and the appointment type (to mark sales-representative appointments).
- **A selected patient's name,** when staff use "Add to portal" (from the patient profile, a selected row, or highlighted text).
- **The patient's name in the "Ready For Checkout" window,** so it can look up that patient's checkout ticket in the clinic's portal.

It does not read dates of birth, addresses, contact details, insurance, clinical notes, billing information or any other part of the patient record.

## Where the information goes

Information goes **only to the clinic's own portal**, at the address the clinic enters in the extension's Options. That portal runs on the clinic's own computer, and the connection is encrypted (HTTPS).

The extension does **not** send information to the extension's developer, to Google, or to any other third party. It has no analytics, advertising, tracking or crash reporting, and it does not load code from the internet.

## What it writes into eVisionCare

When a doctor clicks **Fill in** on the extension's checkout card, the extension copies that patient's checkout ticket from the clinic's portal into the "Checkout Notes" box. It can also add the recalls on that ticket using eVisionCare's own recall buttons. Nothing is saved until the doctor reviews it and presses eVisionCare's own "Ready For Checkout" button.

## What is stored on the computer

The extension stores, in Chrome's storage on that computer only:

- Its settings: the portal address, the extension token and the Options choices.
- A copy of **today's** patient list, so the portal stays up to date if the eVisionCare tab is refreshed. It is replaced throughout the day and deleted the next day.
- The time of the last successful send and any error, which are shown in the extension's popup.

Removing the extension deletes all of this.

## Sharing and sale

The information is never sold, rented or shared. It is used only to run the clinic's internal patient flow (imaging, optical and checkout queues). It is never used for advertising, profiling, credit decisions or any purpose unrelated to that.

## Patient privacy at the clinic

Patient information in the clinic's portal is handled under Milton Eye Care's own privacy practices and the privacy laws that apply to the clinic. Patients with questions about their information should contact the clinic directly.

## Changes

If the extension's handling of information changes, this policy will be updated, and the date at the top will change.

## Contact

Milton Eye Care: [clinic email or phone]
