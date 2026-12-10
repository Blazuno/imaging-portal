// Imaging options that doctors can request.
// Shared by the browser (window.CATALOGUE) and the server (require).
// To add/rename a test, edit it here only.
(function (root) {
  const CATALOGUE = {
    sections: [
      {
        id: 'clarus',
        title: 'CLARUS',
        notes: true,
        tests: [
          { id: 'uwf', label: 'UWF' },
          { id: 'wf', label: 'WF' },
        ],
      },
      {
        id: 'oct',
        title: 'OCT',
        notes: true,
        tests: [
          { id: 'wellness', label: 'Wellness' },
          { id: 'macula', label: 'Macula' },
          { id: 'optic-disc', label: 'Optic Disc' },
          { id: 'anterior-radial', label: 'Anterior Radial' },
          { id: 'anterior-line', label: 'Anterior Line' },
        ],
      },
      {
        id: 'vf',
        title: 'VF',
        notes: true,
        // Optional trial lens: OD / OS, each Sph / Cyl / Axis.
        trialLens: true,
        tests: [
          {
            id: 'threshold',
            label: 'Threshold',
            // Each group is one "bracket": pick one choice from each.
            groups: [
              {
                id: 'pattern',
                choices: [
                  { id: '24-2', label: '24-2' },
                  { id: '10-2', label: '10-2' },
                ],
              },
              {
                id: 'strategy',
                choices: [
                  { id: 'standard', label: 'Standard' },
                  { id: 'fast', label: 'Fast' },
                  { id: 'faster', label: 'Faster' },
                ],
              },
            ],
          },
          { id: 'neuro-full-120', label: 'Neuro Full 120' },
          { id: 'binocular-esterman', label: 'Binocular Esterman' },
          { id: 'monocular-esterman', label: 'Monocular Esterman' },
        ],
      },
      {
        id: 'ar',
        title: 'AR',
        notes: false,
        tests: [{ id: 'autorefractor', label: 'Autorefractor' }],
      },
      {
        id: 'myah',
        title: 'MYAH',
        notes: false,
        tests: [{ id: 'myah', label: 'MYAH' }],
      },
    ],
    // Checkout / retail requests (doctor's "Checkout / Retail" tab). `list`
    // items have a dropdown filled from the products / samples the owner
    // adds on the Owner page, plus a notes box.
    checkout: {
      title: 'Checkout / Retail',
      items: [
        { id: 'retail', label: 'Retail product', list: 'products' },
        { id: 'samples', label: 'Samples', list: 'samples' },
        // type 'followup': when + reasons + paperwork (see `followup` below)
        { id: 'followup', label: 'Follow-up', type: 'followup' },
      ],
      followup: {
        when: [
          { id: 'next-available', label: 'Next available' },
          { id: '1w', label: '1 week' },
          { id: '3m', label: '3 months' },
          { id: '6m', label: '6 months' },
          { id: '1y', label: '1 year' },
          { id: '18m', label: '18 months' },
          { id: '2y', label: '2 years' },
          // `button`: shown as a button above the dropdown, not in it.
          // `text`: how it reads on the checkout card.
          { id: 'none', label: 'None (no follow-up)', text: 'No follow-up', button: true },
          { id: 'other', label: 'Other' },
        ],
        reasons: [
          { id: 'full-exam', label: 'Full exam' },
          { id: 'partial', label: 'Partial' },
          { id: 'dilation', label: 'Dilation' },
          { id: 'cyclo', label: 'Cyclo' },
          { id: 'cl1', label: 'CL1' },
          { id: 'cl2', label: 'CL2' },
          { id: 'cl3', label: 'CL3' },
          { id: 'myopia-management', label: 'Myopia Management' },
          { id: 'other', label: 'Other' },
        ],
        paperwork: [
          { id: 'release-rx', label: 'Release Rx' },
          { id: 'release-tpa', label: 'Release TPA prescription (pharmacy)' },
          { id: 'consent-release', label: 'Patient consent release form' },
          { id: 'email-retinal-imaging', label: 'Email retinal imaging' },
          { id: 'email-myopia-info', label: 'Email myopia management info' },
          { id: 'other', label: 'Other' },
        ],
        // Choosing "Other" in a group needs a short description of the custom request.
        otherMax: 80,
        // "+ Add another recall": up to this many more recalls (when + reason each).
        moreMax: 4,
      },
    },
    // Co-op -> checkout desk: a message for the desk (not a step in the
    // checkout queue). Pick one, and/or write a note.
    desk: {
      title: 'Checkout desk',
      options: [
        { id: 'insurance-same', label: 'Insurance is still the same' },
        { id: 'insurance-add', label: 'Has insurance that needs to be added to file' },
        { id: 'out-of-pocket', label: 'Paying out of pocket' },
      ],
      // Tick boxes that can go with any of the above.
      flags: [
        { id: 'ready-for-drops', label: 'Ready for drops' },
        { id: 'book-appointment', label: 'Wants to book an appointment' },
      ],
      noteMax: 300,
    },
    // Where the patient is right now (required when a doctor sends a request).
    locations: [
      { id: 'exam-room', label: 'Exam room' },
      { id: 'waiting-room', label: 'Waiting room' },
      // Not arrived yet: imaging times default to their eVisionCare appointment time.
      { id: 'not-here', label: 'Not here yet' },
    ],
    // After imaging (optional, on the doctor's ticket). `label`: on cards;
    // `formLabel`: the doctor's choice, under "Do you want to see this patient again?".
    destinations: [
      { id: 'see-after', label: 'See after', formLabel: 'See right after imaging' },
      { id: 'waiting-room', label: 'Waiting room', formLabel: 'Wait in the waiting room' },
    ],
    // Optical / dispensary requests (doctor's "Optical / Dispensary" tab).
    // Each item has a box for details; there's also a notes box.
    optical: {
      title: 'Optical / Dispensary',
      // What technicians can send to optical for a New patient (added by hand).
      // `note: true` = needs a note; `choices` = at least one sub-box.
      quickItems: [
        { id: 'order-glasses', label: 'Order glasses' },
        { id: 'pickup', label: 'Pickup', choices: [{ id: 'glasses', label: 'Glasses' }, { id: 'lens', label: 'Lens' }] },
        { id: 'repair', label: 'Repair' },
        { id: 'other', label: 'Other', note: true },
      ],
      items: [
        { id: 'pof-lens-update', label: 'POF Lens Update' },
        { id: 'a-la-carte', label: 'À la carte' },
        { id: 'package', label: 'Package Deal' },
        { id: 'adjustments', label: 'Adjustments' },
        { id: 'myopia-management', label: 'Myopia Management' },
        // `choices`: sub-checkboxes; at least one must be ticked
        { id: 'warranties', label: 'Warranties', choices: [{ id: 'lenses', label: 'Lenses' }, { id: 'frames', label: 'Frames' }] },
      ],
    },
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = CATALOGUE;
  else root.CATALOGUE = CATALOGUE;
})(this);
