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
    destinations: [
      { id: 'waiting-room', label: 'Waiting room' },
      { id: 'see-after', label: 'See after' },
      { id: 'checkout', label: 'Checkout' },
      { id: 'optician', label: 'Optician' },
    ],
    // Optical / dispensary requests (doctor's "Optical / Dispensary" tab).
    // Each item has a box for details; there's also a notes box.
    optical: {
      title: 'Optical / Dispensary',
      rxEyes: [{ id: 'od', label: 'OD' }, { id: 'os', label: 'OS' }],
      rxFields: [{ id: 'sph', label: 'SPH' }, { id: 'cyl', label: 'CYL' }, { id: 'axis', label: 'AXIS' }, { id: 'add', label: 'ADD' }],
      items: [
        // type 'rx': SPH / CYL / AXIS / ADD for each eye, or "No Rx change"
        { id: 'prescription', label: 'Prescription', type: 'rx' },
        { id: 'a-la-carte', label: 'À la carte', placeholder: 'e.g. frames only, lenses only' },
        { id: 'package', label: 'Dispensary package deal', placeholder: 'Which package' },
        { id: 'adjustments', label: 'Adjustments', placeholder: 'What needs adjusting' },
        { id: 'warranties', label: 'Warranties', placeholder: 'Warranty details' },
      ],
    },
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = CATALOGUE;
  else root.CATALOGUE = CATALOGUE;
})(this);
