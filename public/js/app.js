/* global CATALOGUE, MEC */
(function () {
  'use strict';

  const { $, el, api, sectionById, queueOrder } = window.MEC;

  const state = { patients: [], selectedId: null, me: null };

  // ---------------------------------------------------------------------
  // Build the order form from the catalogue (once)
  // ---------------------------------------------------------------------
  function buildForm() {

    const container = $('sections');
    for (const section of CATALOGUE.sections) {
      const card = el('fieldset', { class: 'section-card', dataset: { section: section.id } },
        el('legend', { textContent: section.title }));

      for (const test of section.tests) {
        const checkbox = el('input', { type: 'checkbox', name: `${section.id}:${test.id}` });
        const time = el('input', {
          type: 'time', class: 'time', name: `${section.id}:${test.id}:time`,
          title: 'Optional: when should this be done?', disabled: true,
        });
        const row = el('div', { class: 'test-row' },
          el('label', { class: 'test-check' }, checkbox, el('span', { textContent: test.label })));

        const groupsWrap = el('div', { class: 'groups' });
        const groupInputs = [];
        for (const group of test.groups || []) {
          const pillRow = el('div', { class: 'pill-row small' });
          group.choices.forEach((choice, i) => {
            const radio = el('input', {
              type: 'radio', name: `${section.id}:${test.id}:${group.id}`, value: choice.id,
              checked: i === 0, disabled: true,
            });
            groupInputs.push(radio);
            pillRow.append(el('label', { class: 'pill' }, radio, el('span', { textContent: choice.label })));
          });
          groupsWrap.append(pillRow);
        }
        if (groupInputs.length) row.append(groupsWrap);

        row.append(el('label', { class: 'time-label' }, el('span', { textContent: 'Time' }), time));

        checkbox.addEventListener('change', () => {
          row.classList.toggle('selected', checkbox.checked);
          time.disabled = !checkbox.checked;
          groupInputs.forEach((r) => { r.disabled = !checkbox.checked; });
        });
        card.append(row);
      }

      if (section.trialLens) {
        // Trial lens: OD / OS rows of Sph / Cyl / Axis (all optional).
        const grid = el('div', { class: 'trial-grid' },
          el('span'), ...['Sph', 'Cyl', 'Axis'].map((h) => el('span', { class: 'trial-head', textContent: h })));
        for (const eye of ['od', 'os']) {
          grid.append(el('span', { class: 'trial-eye', textContent: eye.toUpperCase() }));
          for (const f of ['sph', 'cyl', 'axis']) {
            grid.append(el('input', {
              type: 'text', name: `${section.id}:trial:${eye}:${f}`, class: 'trial-input',
              inputMode: f === 'axis' ? 'numeric' : 'decimal', maxLength: f === 'axis' ? 3 : 6, autocomplete: 'off',
              placeholder: f === 'axis' ? '1-180' : '0.00', 'aria-label': `${eye.toUpperCase()} ${f}`,
            }));
          }
        }
        card.append(el('div', { class: 'trial-lens' },
          el('div', { class: 'trial-title' }, el('strong', { textContent: 'Trial lens' }), el('span', { class: 'muted', textContent: ' (optional)' })), grid));
      }

      if (section.notes) {
        card.append(el('textarea', {
          name: `${section.id}:notes`, class: 'notes', rows: 2, maxLength: 500,
          placeholder: 'Additional notes here',
        }));
      }
      container.append(card);
    }

    const destWrap = $('destinations');
    for (const d of CATALOGUE.destinations) {
      destWrap.append(el('label', { class: 'pill' },
        el('input', { type: 'radio', name: 'destination', value: d.id }),
        el('span', { textContent: d.formLabel || d.label })));
    }
  }

  // Read the form into the shape the server expects.
  function readForm() {
    const form = $('order-form');
    const order = { sections: {} };
    for (const section of CATALOGUE.sections) {
      const s = { tests: {} };
      for (const test of section.tests) {
        const selected = form[`${section.id}:${test.id}`].checked;
        const options = {};
        for (const g of test.groups || []) options[g.id] = form[`${section.id}:${test.id}:${g.id}`].value;
        s.tests[test.id] = { selected, options, time: form[`${section.id}:${test.id}:time`].value };
      }
      if (section.notes) s.notes = form[`${section.id}:notes`].value;
      if (section.trialLens) {
        s.trialLens = Object.fromEntries(['od', 'os'].map((eye) => [eye,
          Object.fromEntries(['sph', 'cyl', 'axis'].map((f) => [f, form[`${section.id}:trial:${eye}:${f}`].value]))]));
      }
      order.sections[section.id] = s;
    }
    return order;
  }

  /** "Requested by" + the doctor's colour bubble (redrawn when the colour changes). */
  function renderRequestedBy() {
    const name = state.me ? state.me.displayName : '';
    $('order-doctor').replaceChildren(name ? (MEC.doctorChip(name) || document.createTextNode(name)) : '');
  }

  // Fill the form from an existing order (or clear it).
  function fillForm(order) {
    const form = $('order-form');
    const bySection = Object.fromEntries((order?.sections || []).map((s) => [s.id, s]));
    for (const section of CATALOGUE.sections) {
      const saved = bySection[section.id];
      for (const test of section.tests) {
        const savedTest = saved?.tests.find((t) => t.id === test.id);
        const cb = form[`${section.id}:${test.id}`];
        cb.checked = !!savedTest;
        form[`${section.id}:${test.id}:time`].value = savedTest?.time || '';
        for (const g of test.groups || []) {
          form[`${section.id}:${test.id}:${g.id}`].value = savedTest?.options[g.id] || g.choices[0].id;
        }
        cb.dispatchEvent(new Event('change'));
      }
      if (section.notes) form[`${section.id}:notes`].value = saved?.notes || '';
      if (section.trialLens) {
        for (const eye of ['od', 'os']) {
          for (const f of ['sph', 'cyl', 'axis']) form[`${section.id}:trial:${eye}:${f}`].value = saved?.trialLens?.[eye]?.[f] || '';
        }
      }
    }
    // The server records whoever sends or updates the request.
    renderRequestedBy();
  }

  // ---------------------------------------------------------------------
  // Exam room / waiting room (required when sending; can be changed later)
  // ---------------------------------------------------------------------
  function buildLocationPicker() {
    const wrap = $('locations');
    for (const l of CATALOGUE.locations) {
      const radio = el('input', { type: 'radio', name: 'patient-location', value: l.id });
      radio.addEventListener('change', () => { fillApptTimes(); saveLocation(); });
      wrap.append(el('label', { class: 'pill' }, radio, el('span', { textContent: l.label })));
    }
  }

  /** The patient's eVisionCare appointment time ("HH:MM", from the extension's sort key), or ''. */
  function apptTime(p) {
    if (!p || typeof p.sortKey !== 'number') return '';
    const min = Math.floor(p.sortKey / 1000);
    return min >= 0 && min < 24 * 60 ? `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}` : '';
  }

  /**
   * "Not here yet": ticked imaging tests with no time get the appointment time
   * (the doctor can still change it). Shows what was used, or why not.
   */
  function fillApptTimes() {
    const note = $('appt-note');
    const notHere = currentLocation() === 'not-here';
    const time = apptTime(selectedPatient());
    note.hidden = !notHere;
    if (!notHere) return;
    note.textContent = time
      ? `Imaging times are set to their appointment (${MEC.formatTime(time)}); the ticket waits until then.`
      : 'No eVisionCare appointment time for this patient: set the imaging times yourself.';
    if (!time) return;
    const form = $('order-form');
    for (const section of CATALOGUE.sections) {
      for (const test of section.tests) {
        const box = form[`${section.id}:${test.id}:time`];
        if (form[`${section.id}:${test.id}`].checked && !box.value) box.value = time;
      }
    }
  }

  function currentLocation() {
    const checked = document.querySelector('input[name="patient-location"]:checked');
    return checked ? checked.value : '';
  }

  function fillLocation(location) {
    document.querySelectorAll('input[name="patient-location"]').forEach((r) => { r.checked = r.value === location; });
    $('location-pick').classList.remove('missing');
    $('location-saved').textContent = '';
    fillApptTimes();
  }

  /** If a request is already open, a change is saved straight away. */
  async function saveLocation() {
    $('location-pick').classList.remove('missing');
    const patient = selectedPatient();
    if (!patient || !(patient.order || patient.optical || patient.checkout)) return;
    try {
      await api('PATCH', `/api/patients/${patient.id}/location`, { location: currentLocation() });
      $('location-saved').textContent = 'Saved';
      setTimeout(() => { $('location-saved').textContent = ''; }, 2000);
    } catch (err) {
      $('location-saved').textContent = err.message;
    }
  }

  /** Required before sending: highlight the choice if it's missing. */
  function requireLocation() {
    if (currentLocation()) return true;
    $('location-pick').classList.add('missing');
    $('ticket-error').textContent = 'Choose where the patient is: exam room, waiting room or not here yet.';
    return false;
  }

  // ---------------------------------------------------------------------
  // One ticket: whatever is filled in on the three tabs is sent together and
  // runs Imaging -> Optician -> Checkout, then "when finished, send to".
  // ---------------------------------------------------------------------
  const TABS = [
    { field: 'order', form: 'order-form', label: 'Imaging' },
    { field: 'optical', form: 'optical-form', label: 'Optician' },
    { field: 'checkout', form: 'checkout-form', label: 'Checkout' },
  ];

  /** Which tabs have something filled in (ticked, or a notes box typed in). */
  function includedParts() {
    const ticked = (form, selector) => [...$(form).querySelectorAll(selector)].some((x) => x.checked);
    const typed = (form, selector) => [...$(form).querySelectorAll(selector)].some((x) => x.value.trim());
    return {
      order: ticked('order-form', '.test-check input') || typed('order-form', 'textarea'),
      optical: ticked('optical-form', '.test-check input') || typed('optical-form', 'textarea'),
      checkout: ticked('checkout-form', '.test-check input'),
    };
  }

  const afterChoice = () => document.querySelector('input[name="destination"]:checked')?.value || '';

  /** "This ticket: Imaging → See after → Optician" under the tabs. */
  function updateTicketSummary() {
    const inc = includedParts();
    const later = TABS.filter((t) => t.field !== 'order' && inc[t.field]).map((t) => t.label);
    // "After imaging" only matters when imaging is on the ticket.
    $('after-pick').hidden = !inc.order;
    $('location-req').textContent = inc.order ? '(required for imaging)' : '(optional)';

    const steps = [];
    const after = inc.order ? CATALOGUE.destinations.find((d) => d.id === afterChoice()) : null;
    if (inc.order) steps.push('Imaging');
    steps.push(...later);
    let text = 'Fill in any of the tabs and send them together as one ticket. Each part goes to its queue right away, so departments can see the patient in any order.';
    if (steps.length) {
      text = `This ticket: ${steps.join(' + ')}${steps.length > 1 ? ' (each in its own queue right away)' : ''}`;
      if (after) text += `. After imaging: ${after.formLabel.toLowerCase()}${later.length ? ' (the other departments see this too)' : ''}.`;
    }
    $('ticket-summary').textContent = text;
    $('ticket-summary').classList.toggle('filled', steps.length > 0);
  }

  const holdLabel = (p) => CATALOGUE.destinations.find((d) => d.id === p.hold?.to)?.label || '';
  const isOpen = (p) => !!(p && (p.order || p.optical || p.checkout || p.hold));

  /** Fills the shared ticket footer for the selected patient. */
  function fillTicket(patient) {
    const open = isOpen(patient);
    // Once imaging is done the choice is used up; a new imaging step asks again.
    const after = patient?.order ? patient.after || patient.order.destination || '' : '';
    document.querySelectorAll('input[name="destination"]').forEach((r) => { r.checked = r.value === after; });
    $('see-again').checked = !!after;
    $('destinations').hidden = !after;
    $('ticket-error').textContent = '';
    const held = !!patient?.hold;
    const waiting = TABS.filter((t) => patient?.[t.field]).map((t) => t.label);
    $('ticket-hold').hidden = !held;
    $('ticket-hold').textContent = held
      ? `Back from imaging (${holdLabel(patient)}). The ticket is still open. ${waiting.length
        ? `Next: ${waiting.join(' → ')}. Press Send on when ready, or add or change anything first.`
        : 'Add Imaging, Optical or Checkout and press Send on, or press Close ticket when you\'re done.'}`
      : '';
    if (!$('send-ticket').classList.contains('just-sent') && !busy) $('send-ticket').textContent = held ? 'Send on' : open ? 'Update ticket' : 'Send ticket';
    $('cancel-ticket').textContent = held && !waiting.length ? 'Close ticket' : 'Cancel ticket';
    $('cancel-ticket').hidden = !open;
    updateTicketSummary();
  }

  // ---- "Did it go through?" feedback under the Send / Update button.
  // Stays until the doctor picks another patient; editing afterwards turns it
  // into a reminder that the changes aren't sent yet.
  let savedFor = null; // patient id the confirmation is about
  let busy = false;
  function showSaved(text, kind = 'ok') {
    const elSaved = $('ticket-saved');
    elSaved.textContent = text;
    elSaved.className = `ticket-saved ${kind}`;
    elSaved.hidden = false;
    // replay the little flash so a repeat update is noticed too
    elSaved.classList.remove('flash'); void elSaved.offsetWidth; elSaved.classList.add('flash');
  }
  function clearSaved() { savedFor = null; $('ticket-saved').hidden = true; }
  function markUnsent(e) {
    if (!e.isTrusted || !savedFor || savedFor !== state.selectedId) return; // only real edits, not refreshes
    if (!$('ticket-saved').classList.contains('warn')) {
      const label = $('send-ticket').textContent.replace(/^✓\s*/, '');
      showSaved(`You've changed this ticket since it was sent. Press ${label} to send the changes.`, 'warn');
    }
  }
  const timeNow = () => new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  /** The button's normal label for this patient (same rule as fillTicket). */
  const sendLabel = (p) => (p?.hold ? 'Send on' : isOpen(p) ? 'Update ticket' : 'Send ticket');

  async function sendTicket() {
    const patient = selectedPatient();
    if (!patient || busy) return;
    $('ticket-error').textContent = '';
    const inc = includedParts();
    if (!inc.order && !inc.optical && !inc.checkout) {
      $('ticket-error').textContent = 'Choose something in Imaging, Optical / Dispensary or Checkout / Retail.';
      return;
    }
    if (inc.order && !requireLocation()) return; // only needed when there's imaging
    if (inc.order && $('see-again').checked && !afterChoice()) {
      $('ticket-error').textContent = 'You ticked "see this patient again": choose see right after imaging, or wait in the waiting room.';
      return;
    }
    // "Other" boxes etc. are required: show the tab with the problem.
    for (const t of TABS) {
      if (inc[t.field] && !$(t.form).checkValidity()) {
        showFormTab(t.form);
        $(t.form).reportValidity();
        return;
      }
    }
    if (isOpen(patient)) {
      const dropped = TABS.filter((t) => patient[t.field] && !inc[t.field]).map((t) => t.label);
      if (dropped.length && !confirm(`Remove ${dropped.join(' and ')} from ${patient.name}'s ticket?`)) return;
    }
    const btn = $('send-ticket');
    const verb = patient.hold ? 'Sent on' : isOpen(patient) ? 'Updated' : 'Sent';
    const parts = TABS.filter((t) => inc[t.field]).map((t) => t.label);
    busy = true;
    btn.disabled = true;
    btn.textContent = 'Sending…';
    try {
      await api('PUT', `/api/patients/${patient.id}/ticket`, {
        location: currentLocation(),
        after: afterChoice() || null,
        imaging: inc.order ? readForm() : null,
        optical: inc.optical ? readOptical() : null,
        checkout: inc.checkout ? readCheckout() : null,
      });
      savedFor = patient.id;
      if (state.selectedId === patient.id) {
        showSaved(`✓ ${verb} at ${timeNow()}: ${patient.name}'s ticket (${parts.join(' + ')}). It's in ${parts.length > 1 ? 'those queues' : 'that queue'} now.`);
        btn.textContent = `✓ ${verb}`;
        btn.classList.add('just-sent');
        setTimeout(() => {
          btn.classList.remove('just-sent');
          if (!busy) btn.textContent = sendLabel(selectedPatient());
        }, 2500);
      }
    } catch (err) {
      $('ticket-error').textContent = `Not sent: ${err.message}`;
      if (state.selectedId === patient.id) showSaved(`✗ Not sent. Nothing was changed; fix the problem above and try again.`, 'error');
      btn.textContent = sendLabel(selectedPatient());
    } finally {
      busy = false;
      btn.disabled = false;
    }
  }

  async function cancelTicket() {
    const patient = selectedPatient();
    const closing = patient && patient.hold && !(patient.optical || patient.checkout || patient.order);
    if (!patient || !confirm(closing ? `Close ${patient.name}'s ticket?` : `Cancel the whole ticket for ${patient.name}?`)) return;
    try {
      await api('DELETE', `/api/patients/${patient.id}/ticket`);
      savedFor = patient.id;
      if (state.selectedId === patient.id) showSaved(`✓ ${closing ? 'Closed' : 'Cancelled'} at ${timeNow()}: ${patient.name}'s ticket.`);
    } catch (err) {
      $('ticket-error').textContent = err.message;
    }
  }

  $('send-ticket').addEventListener('click', sendTicket);
  $('cancel-ticket').addEventListener('click', cancelTicket);
  for (const t of TABS) {
    // Enter in a text box sends the ticket instead of reloading the page.
    $(t.form).addEventListener('submit', (e) => { e.preventDefault(); sendTicket(); });
    $(t.form).addEventListener('change', updateTicketSummary);
    $(t.form).addEventListener('input', updateTicketSummary);
    $(t.form).addEventListener('input', markUnsent);
    $(t.form).addEventListener('change', markUnsent);
    $(t.form).addEventListener('click', (e) => { if (e.target.closest('button')) markUnsent(e); }); // + / × product buttons
  }
  $('see-again').addEventListener('change', markUnsent);
  $('destinations').addEventListener('change', markUnsent);
  $('destinations').addEventListener('change', () => { $('ticket-error').textContent = ''; updateTicketSummary(); });
  // "Do you want to see this patient again?" -> then: see right after imaging / wait in the waiting room.
  $('see-again').addEventListener('change', () => {
    $('destinations').hidden = !$('see-again').checked;
    if (!$('see-again').checked) document.querySelectorAll('input[name="destination"]').forEach((r) => { r.checked = false; });
    $('ticket-error').textContent = '';
    updateTicketSummary();
  });

  // ---------------------------------------------------------------------
  // Optical / Dispensary tab
  // ---------------------------------------------------------------------
  function buildOpticalForm() {
    const wrap = $('optical-items');
    for (const item of CATALOGUE.optical.items) {
      const checkbox = el('input', { type: 'checkbox', name: `optical:${item.id}` });
      const row = el('div', { class: 'test-row optical-row' },
        el('label', { class: 'test-check' }, checkbox, el('span', { textContent: item.label })));
      // Sub-checkboxes (e.g. Warranties: Lenses / Frames)
      const subs = (item.choices || []).map((c) => el('input', { type: 'checkbox', name: `optical:${item.id}:${c.id}`, disabled: true }));
      if (subs.length) {
        row.append(el('div', { class: 'pill-row small optical-choices' },
          ...item.choices.map((c, i) => el('label', { class: 'pill' }, subs[i], el('span', { textContent: c.label })))));
      }
      const detail = el('input', {
        type: 'text', class: 'optical-detail', name: `optical:${item.id}:detail`,
        maxLength: 300, placeholder: 'Additional notes here', disabled: true,
      });
      row.append(detail);
      checkbox.addEventListener('change', () => {
        row.classList.toggle('selected', checkbox.checked);
        detail.disabled = !checkbox.checked;
        subs.forEach((sub) => { sub.disabled = !checkbox.checked; });
      });
      wrap.append(row);
    }
  }

  function readOptical() {
    const form = $('optical-form');
    const items = {};
    for (const item of CATALOGUE.optical.items) {
      items[item.id] = { selected: form[`optical:${item.id}`].checked, detail: form[`optical:${item.id}:detail`].value };
      if (item.choices) {
        items[item.id].choices = Object.fromEntries(item.choices.map((c) => [c.id, form[`optical:${item.id}:${c.id}`].checked]));
      }
    }
    return { items, notes: form['optical-notes'].value };
  }

  function fillOptical(optical) {
    const form = $('optical-form');
    const byId = Object.fromEntries((optical?.items || []).map((i) => [i.id, i]));
    for (const item of CATALOGUE.optical.items) {
      const saved = byId[item.id];
      const cb = form[`optical:${item.id}`];
      cb.checked = !!saved;
      form[`optical:${item.id}:detail`].value = saved?.detail || '';
      for (const c of item.choices || []) form[`optical:${item.id}:${c.id}`].checked = !!saved?.choices?.includes(c.id);
      cb.dispatchEvent(new Event('change'));
    }
    form['optical-notes'].value = optical?.notes || '';
  }

  // ---------------------------------------------------------------------
  // Checkout / Retail tab: Retail product and Samples, each with a dropdown
  // (from the owner's lists) and a notes box.
  // ---------------------------------------------------------------------
  const lists = { products: [], samples: [] };

  const F = CATALOGUE.checkout.followup;

  /** Follow-up: when (dropdown), reasons and paperwork (tick boxes). */
  function buildFollowup(item) {
    // A box for the custom text, shown when "Other" is chosen in that group.
    const otherBox = (key, placeholder) => el('input', {
      type: 'text', class: 'followup-other', name: `checkout:${item.id}:other:${key}`,
      maxLength: F.otherMax, placeholder, disabled: true, hidden: true,
    });
    // "When" is a row of buttons (one choice; click the chosen one again to
    // clear it). "None (no follow-up)" comes first and greys out the reasons.
    const whenOther = otherBox('when', 'Describe when');
    const ordered = [...F.when.filter((w) => w.button), ...F.when.filter((w) => !w.button)];
    const whenRow = el('div', { class: 'pill-row small followup-when-pills' }, ...ordered.map((w) => el('label', { class: `pill${w.button ? ' none-pill' : ''}` },
      el('input', { type: 'radio', name: `checkout:${item.id}:when`, value: w.id, disabled: true }),
      el('span', { textContent: w.label }))));
    clearableRadios(whenRow);
    whenRow.addEventListener('change', updateFollowupOther);
    const group = (title, key, opts, placeholder) => el('div', { class: 'followup-group' },
      el('span', { class: 'followup-title', textContent: title }),
      el('div', { class: 'pill-row small' }, ...opts.map((o) => {
        const box = el('input', { type: 'checkbox', name: `checkout:${item.id}:${key}`, value: o.id, disabled: true });
        if (o.id === 'other') box.addEventListener('change', updateFollowupOther);
        return el('label', { class: 'pill' }, box, el('span', { textContent: o.label }));
      })),
      otherBox(key, placeholder));
    return el('div', { class: 'followup' },
      el('div', { class: 'followup-group' }, el('span', { class: 'followup-title', textContent: 'When' }),
        el('div', { class: 'followup-when' }, whenRow, whenOther)),
      group('Reason', 'reasons', F.reasons, 'Describe the reason'),
      el('div', { class: 'more-recalls' }),
      moreRecallButton(),
      group('Paperwork', 'paperwork', F.paperwork, 'Describe the paperwork'));
  }

  function moreRecallButton() {
    const b = el('button', { type: 'button', class: 'link-button add-pick add-recall', disabled: true, textContent: '+ Add another recall' });
    b.addEventListener('click', () => { const block = addMoreRecall(); if (block) block.querySelector('input').focus(); });
    return b;
  }

  /** Clicking the chosen "When" button again clears it (radio buttons can't do that themselves). */
  function clearableRadios(row) {
    row.addEventListener('click', (e) => {
      const radio = e.target.closest('label')?.querySelector('input');
      if (!radio || radio.disabled) return;
      if (radio.dataset.was === 'on') { e.preventDefault(); radio.checked = false; }
      row.querySelectorAll('input').forEach((r) => { r.dataset.was = r === radio && radio.checked ? 'on' : ''; });
      updateFollowupOther();
    });
  }

  /**
   * One more recall (when + reason) under the follow-up, like "+ Add another
   * product". `saved`: { when, reasons, other } to fill it with. Paperwork stays once.
   */
  let moreSeq = 0;
  function addMoreRecall(saved) {
    const wrap = $('checkout-form').querySelector('.more-recalls');
    if (wrap.children.length >= F.moreMax) return null;
    const name = `checkout:followup:more${++moreSeq}`;
    const otherBox = (key, placeholder) => el('input', {
      type: 'text', class: 'followup-other more-other', dataset: { key }, maxLength: F.otherMax, placeholder, hidden: true, disabled: true,
    });
    const pill = (type, group, o) => el('label', { class: 'pill' },
      el('input', { type, name: `${name}:${group}`, value: o.id }), el('span', { textContent: o.label }));
    const whenRow = el('div', { class: 'pill-row small' }, ...F.when.filter((w) => !w.button).map((w) => pill('radio', 'when', w)));
    clearableRadios(whenRow);
    const reasonRow = el('div', { class: 'pill-row small' }, ...F.reasons.map((o) => pill('checkbox', 'reasons', o)));
    const remove = el('button', { type: 'button', class: 'remove-pick', textContent: '×', title: 'Remove this recall' });
    const block = el('div', { class: 'more-recall' },
      el('div', { class: 'more-recall-head' }, el('span', { class: 'more-recall-title' }), remove),
      el('div', { class: 'followup-group' }, el('span', { class: 'followup-title', textContent: 'When' }),
        el('div', { class: 'followup-when' }, whenRow, otherBox('when', 'Describe when'))),
      el('div', { class: 'followup-group' }, el('span', { class: 'followup-title', textContent: 'Reason' }),
        reasonRow, otherBox('reasons', 'Describe the reason')));
    remove.addEventListener('click', () => { block.remove(); updateFollowupOther(); updateTicketSummary(); });
    block.addEventListener('change', updateFollowupOther);
    if (saved) {
      block.querySelectorAll('input[type="radio"]').forEach((r) => { r.checked = r.value === saved.when; r.dataset.was = r.checked ? 'on' : ''; });
      block.querySelectorAll('input[type="checkbox"]').forEach((b) => { b.checked = (saved.reasons || []).includes(b.value); });
      block.querySelectorAll('.more-other').forEach((b) => { b.value = (saved.other || {})[b.dataset.key] || ''; });
    }
    wrap.append(block);
    updateFollowupOther();
    return block;
  }

  /** The extra recalls as sent to the server. */
  const readMoreRecalls = (form) => [...form.querySelectorAll('.more-recall')].map((b) => ({
    when: b.querySelector('input[type="radio"]:checked')?.value || '',
    reasons: [...b.querySelectorAll('input[type="checkbox"]:checked')].map((x) => x.value),
    other: Object.fromEntries([...b.querySelectorAll('.more-other')].map((x) => [x.dataset.key, x.value])),
  }));

  /** The chosen "When" button's value ('' if none). */
  const getWhen = (form, id) => form.querySelector(`input[name="checkout:${id}:when"]:checked`)?.value || '';

  /** Shows each "Other" text box only while Other is chosen in its group. */
  function updateFollowupOther() {
    const form = $('checkout-form');
    const on = form['checkout:followup'].checked;
    // "None (no follow-up)": the reasons don't apply (paperwork still can, e.g. Release Rx).
    const when = getWhen(form, 'followup');
    const none = F.when.some((w) => w.button && w.id === when);
    form.querySelectorAll('input[name="checkout:followup:when"]').forEach((r) => { r.disabled = !on; });
    form.querySelectorAll('input[name="checkout:followup:reasons"]').forEach((r) => {
      if (none) r.checked = false;
      r.disabled = !on || none;
    });
    const chosen = {
      when: when === 'other',
      reasons: !!form.querySelector('input[name="checkout:followup:reasons"][value="other"]:checked'),
      paperwork: !!form.querySelector('input[name="checkout:followup:paperwork"][value="other"]:checked'),
    };
    for (const [key, isOther] of Object.entries(chosen)) {
      const box = form[`checkout:followup:other:${key}`];
      box.hidden = !isOther;
      box.disabled = !on || !isOther;
      box.required = on && isOther;
    }
    // More recalls: not with "None (no follow-up)".
    const more = form.querySelector('.more-recalls');
    const blocks = [...more.querySelectorAll('.more-recall')];
    more.hidden = none;
    form.querySelector('.add-recall').disabled = !on || none || blocks.length >= F.moreMax;
    blocks.forEach((b, i) => {
      b.querySelector('.more-recall-title').textContent = `Recall ${i + 2}`;
      b.querySelectorAll('input[type="radio"], input[type="checkbox"], .remove-pick').forEach((x) => { x.disabled = !on || none; });
      for (const box of b.querySelectorAll('.more-other')) {
        const isOther = !!b.querySelector(`input[type="${box.dataset.key === 'when' ? 'radio' : 'checkbox'}"][value="other"]:checked`);
        box.hidden = !isOther;
        box.disabled = !on || none || !isOther;
        box.required = on && !none && isOther;
      }
    });
  }

  const followupBoxes = (item, key) => [...$('checkout-form').querySelectorAll(`input[name="checkout:${item.id}:${key}"]`)];

  function buildCheckoutForm() {
    const wrap = $('checkout-items');
    for (const item of CATALOGUE.checkout.items) {
      if (item.type === 'followup') {
        const checkbox = el('input', { type: 'checkbox', name: `checkout:${item.id}` });
        const detail = el('input', {
          type: 'text', class: 'optical-detail', name: `checkout:${item.id}:detail`,
          maxLength: 300, placeholder: 'Additional notes here', disabled: true,
        });
        const block = buildFollowup(item);
        const row = el('div', { class: 'test-row optical-row followup-row' },
          el('label', { class: 'test-check' }, checkbox, el('span', { textContent: item.label })),
          el('div', { class: 'followup-wrap' }, block, detail));
        checkbox.addEventListener('change', () => {
          row.classList.toggle('selected', checkbox.checked);
          row.querySelectorAll('select, input:not([name="checkout:followup"]):not(.followup-other)').forEach((x) => { x.disabled = !checkbox.checked; });
          updateFollowupOther();
        });
        wrap.append(row);
        continue;
      }
      const checkbox = el('input', { type: 'checkbox', name: `checkout:${item.id}` });
      const detail = el('input', {
        type: 'text', class: 'optical-detail', name: `checkout:${item.id}:detail`,
        maxLength: 300, placeholder: 'Additional notes here', disabled: true,
      });
      // One dropdown per product; "+ Add another" adds more.
      const picks = el('div', { class: 'product-picks', dataset: { item: item.id } });
      const addBtn = el('button', {
        type: 'button', class: 'link-button add-pick', disabled: true,
        textContent: `+ Add another ${item.list === 'samples' ? 'sample' : 'product'}`,
      });
      addBtn.addEventListener('click', () => { addPick(item, '').focus(); });
      const row = el('div', { class: 'test-row optical-row' },
        el('label', { class: 'test-check' }, checkbox, el('span', { textContent: item.label })),
        el('div', { class: 'product-col' }, picks, addBtn), detail);
      checkbox.addEventListener('change', () => {
        row.classList.toggle('selected', checkbox.checked);
        row.querySelectorAll('.product-col select, .product-col button').forEach((x) => { x.disabled = !checkbox.checked; });
        detail.disabled = !checkbox.checked;
      });
      wrap.append(row);
      addPick(item, '');
    }
  }

  const picksOf = (item) => $('checkout-form').querySelector(`.product-picks[data-item="${item.id}"]`);
  const pickSelects = (item) => [...picksOf(item).querySelectorAll('select')];

  function fillOptions(select, item, value) {
    const empty = lists[item.list].length ? `Choose ${item.list === 'samples' ? 'a sample' : 'a product'}…` : 'None added yet (ask the owner)';
    select.replaceChildren(el('option', { value: '', textContent: empty }),
      ...lists[item.list].map((x) => el('option', { value: x.id, textContent: x.name })));
    select.value = lists[item.list].some((x) => x.id === value) ? value : '';
  }

  /** Adds one product dropdown (the first can't be removed). */
  function addPick(item, value) {
    const wrap = picksOf(item);
    const enabled = $('checkout-form')[`checkout:${item.id}`].checked;
    const select = el('select', { class: 'checkout-select', disabled: !enabled, 'aria-label': item.label });
    fillOptions(select, item, value);
    const line = el('div', { class: 'product-pick' }, select);
    if (wrap.children.length) {
      const remove = el('button', { type: 'button', class: 'remove-pick', textContent: '×', title: 'Remove', disabled: !enabled });
      remove.addEventListener('click', () => { line.remove(); updateTicketSummary(); });
      line.append(remove);
    } else {
      line.append(el('span', { class: 'remove-pick-spacer' })); // keeps the dropdowns lined up
    }
    wrap.append(line);
    return select;
  }

  /** Resets an item's dropdowns to these product ids (at least one dropdown). */
  function setPicks(item, ids) {
    picksOf(item).replaceChildren();
    const keep = ids.filter((id) => lists[item.list].some((x) => x.id === id));
    (keep.length ? keep : ['']).forEach((id) => addPick(item, id));
  }

  /** Refills the dropdowns when the owner changes the lists (keeps each current choice). */
  function updateProductLists(products, samples) {
    const next = { products: MEC.byName(products), samples: MEC.byName(samples) };
    if (JSON.stringify(next) === JSON.stringify(lists)) return;
    Object.assign(lists, next);
    for (const item of CATALOGUE.checkout.items.filter((i) => i.list)) {
      for (const select of pickSelects(item)) fillOptions(select, item, select.value);
    }
  }

  function readCheckout() {
    const form = $('checkout-form');
    const items = {};
    for (const item of CATALOGUE.checkout.items) {
      const base = { selected: form[`checkout:${item.id}`].checked, detail: form[`checkout:${item.id}:detail`].value };
      if (item.type === 'followup') {
        items[item.id] = {
          ...base,
          when: getWhen(form, item.id),
          reasons: followupBoxes(item, 'reasons').filter((b) => b.checked).map((b) => b.value),
          paperwork: followupBoxes(item, 'paperwork').filter((b) => b.checked).map((b) => b.value),
          other: Object.fromEntries(['when', 'reasons', 'paperwork'].map((k) => [k, form[`checkout:${item.id}:other:${k}`].value])),
          more: readMoreRecalls(form),
        };
      } else {
        items[item.id] = { ...base, productIds: pickSelects(item).map((s) => s.value).filter(Boolean) };
      }
    }
    return { items };
  }

  function fillCheckout(checkout) {
    const form = $('checkout-form');
    const byId = Object.fromEntries((checkout?.items || []).map((i) => [i.id, i]));
    for (const item of CATALOGUE.checkout.items) {
      const saved = byId[item.id];
      const cb = form[`checkout:${item.id}`];
      cb.checked = !!saved;
      if (item.type === 'followup') {
        form.querySelectorAll(`input[name="checkout:${item.id}:when"]`).forEach((r) => {
          r.checked = r.value === (saved?.when || '');
          r.dataset.was = r.checked ? 'on' : '';
        });
        for (const key of ['reasons', 'paperwork']) {
          followupBoxes(item, key).forEach((b) => { b.checked = !!saved?.[key]?.includes(b.value); });
        }
        for (const key of ['when', 'reasons', 'paperwork']) form[`checkout:${item.id}:other:${key}`].value = saved?.other?.[key] || '';
        form.querySelector('.more-recalls').replaceChildren();
        (saved?.more || []).forEach((m) => addMoreRecall(m));
      } else {
        setPicks(item, (saved?.products || []).map((x) => x.id));
      }
      form[`checkout:${item.id}:detail`].value = saved?.detail || '';
      cb.dispatchEvent(new Event('change'));
    }
  }

  // Imaging / Optical / Checkout tabs on the request form
  function showFormTab(formId) {
    document.querySelectorAll('.form-tab').forEach((t) => t.classList.toggle('active', t.dataset.form === formId));
    for (const id of ['order-form', 'optical-form', 'checkout-form']) $(id).hidden = formId !== id;
  }
  document.querySelectorAll('.form-tab').forEach((t) => t.addEventListener('click', () => showFormTab(t.dataset.form)));

  const REQUEST_STATUS = {
    order: { queued: 'waiting', 'in-progress': 'in imaging' },
    optical: { queued: 'waiting', 'in-progress': 'with optician' },
    checkout: { queued: 'waiting', 'in-progress': 'at checkout' },
  };
  /** "· waiting", "· in imaging", or "· after imaging" for a step that's next in the ticket. */
  function stepStatus(p, field) {
    const r = p && p[field];
    if (!r) return '';
    if (r.status !== 'pending') return REQUEST_STATUS[field][r.status];
    if (p.hold) return 'waiting for you';
    const before = TABS.slice(0, TABS.findIndex((t) => t.field === field)).filter((t) => p[t.field]).pop();
    return before ? `after ${before.label.toLowerCase()}` : 'next';
  }
  function updateTabStatus(p) {
    for (const field of ['order', 'optical', 'checkout']) {
      const status = stepStatus(p, field);
      $(`tab-status-${field}`).textContent = status ? `· ${status}` : '';
    }
  }

  // ---------------------------------------------------------------------
  // Patient list
  // ---------------------------------------------------------------------
  // Only the doctor's own (and unassigned) patients can be opened.
  function selectedPatient() {
    return state.patients.find((p) => p.id === state.selectedId && p.editable) || null;
  }

  // ---- + New patient (walk-ins etc.): added to this doctor's list by default.
  let npDoctorKey = '';
  function updateNpDoctors(doctors) {
    const list = MEC.byName(doctors || []);
    const key = JSON.stringify(list.map((d) => d.username));
    if (key === npDoctorKey) return;
    npDoctorKey = key;
    $('np-doctor').replaceChildren(...list.map((d) => el('option', { value: d.username, textContent: d.name })),
      el('option', { value: '', textContent: 'Not seeing a doctor' }));
  }
  $('np-open').addEventListener('click', () => {
    const form = $('np-form');
    form.reset();
    if (state.me) form.doctor.value = state.me.username;
    $('np-error').textContent = '';
    $('np-dialog').showModal();
    form.firstName.focus();
  });
  $('np-cancel').addEventListener('click', () => $('np-dialog').close());
  $('np-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = $('np-form');
    $('np-error').textContent = '';
    try {
      const { id, name, doctor } = await api('POST', '/api/new-patients', { firstName: form.firstName.value, lastName: form.lastName.value, doctor: form.doctor.value });
      $('np-dialog').close();
      $('np-done').textContent = `${name} added${doctor ? ` for ${doctor}` : ''}.`;
      setTimeout(() => { $('np-done').textContent = ''; }, 6000);
      // open them once the live update brings them in (if they're on this doctor's list)
      let tries = 0;
      const open = () => {
        if (state.patients.some((p) => p.id === id && p.editable)) selectPatient(id);
        else if (tries++ < 20) setTimeout(open, 100);
      };
      open();
    } catch (err) {
      $('np-error').textContent = err.message;
    }
  });

  function selectPatient(id) {
    if (id !== state.selectedId) {
      clearSaved();
      $('send-ticket').classList.remove('just-sent');
    }
    state.selectedId = id;
    renderList();
    const patient = selectedPatient();
    $('no-selection').hidden = !!patient;
    $('patient-panel').hidden = !patient;
    if (patient) {
      $('order-patient').textContent = patient.name;
      fillForm(patient.order);
      fillOptical(patient.optical);
      fillCheckout(patient.checkout);
      fillTicket(patient);
      fillLocation(patient.location);
      updateTabStatus(patient);
    }
  }

  const STATUS_LABEL = { queued: 'Waiting for imaging', 'in-progress': 'In imaging' };

  /** × to take a hand-added patient off the list (only when nothing is open for them). */
  function removeButton(p) {
    const b = el('button', { type: 'button', class: 'remove-patient', textContent: '×', title: 'Remove this patient from your list' });
    b.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!confirm(`Remove ${p.name} from your list?`)) return;
      try { await api('DELETE', `/api/patients/${p.id}`); } catch (err) { alert(err.message); }
    });
    return b;
  }

  function matchesSearch(p) {
    const q = $('patient-search').value.trim().toLowerCase();
    return !q || p.name.toLowerCase().includes(q);
  }

  function renderList() {
    const queue = queueOrder(state.patients);
    const queuePos = new Map();
    queue.filter((p) => p.order.status === 'queued').forEach((p, i) => queuePos.set(p.id, i + 1));

    // ---- Left: patient list. Patients already sent to a queue leave the main
    // list; "Show sent patients" lists them in a section underneath.
    const list = $('patient-list');
    const sentList = $('sent-list');
    list.replaceChildren();
    sentList.replaceChildren();
    // Same order as eVisionCare (by appointment time). Patients added by hand
    // slot in by the time they were added.
    const orderKey = (p) => {
      if (typeof p.sortKey === 'number') return p.sortKey;
      const t = new Date(p.addedAt);
      return (t.getHours() * 60 + t.getMinutes()) * 1000 + 999;
    };
    const sorted = [...state.patients].sort((a, b) => orderKey(a) - orderKey(b) || a.addedAt - b.addedAt);

    const mine = sorted.filter((p) => p.editable);
    // Back from imaging (see after / waiting room) counts as back with the doctor.
    const isSent = (p) => !!(p.order || p.optical || p.checkout) && !p.hold;
    const sent = mine.filter(isSent);
    const showSent = $('show-sent').checked;
    const searching = !!$('patient-search').value.trim();
    $('show-sent-label').textContent = `Show sent patients (${sent.length})`;
    for (const p of mine) {
      if (!matchesSearch(p)) continue;
      if (isSent(p) && !showSent && !searching) continue; // searching also finds sent patients
      const status = p.order?.status;
      const item = el('li', {
        class: `patient ${p.id === state.selectedId ? 'active' : ''} ${status ? `status-${status}` : ''}`,
      });
      item.addEventListener('click', () => selectPatient(p.id));
      item.append(el('div', { class: 'patient-head' },
        el('strong', { textContent: p.name },
          p.unassigned ? el('span', { class: 'unassigned', textContent: 'Unassigned', title: 'eVisionCare doctor not matched to an account' }) : null,
          p.manual ? el('span', { class: 'unassigned manual-tag', textContent: 'Added manually', title: 'Added on the imaging room page, not from eVisionCare' }) : null,
          p.manual && !isOpen(p) ? removeButton(p) : null),
        el('span', { class: 'badges' },
          p.doctorName ? MEC.doctorChip(p.doctorName) : null,
          p.hold ? el('span', { class: 'badge badge-back', textContent: `Back · ${holdLabel(p)}` }) : null,
          status
            ? el('span', { class: `badge badge-${status}`,
                textContent: status === 'queued' ? `#${queuePos.get(p.id)} in queue` : STATUS_LABEL[status] })
            : null,
          p.optical
            ? el('span', { class: 'badge badge-optical',
                textContent: p.optical.status === 'in-progress' ? 'With optician' : `Optical: ${stepStatus(p, 'optical')}` })
            : null,
          p.checkout
            ? el('span', { class: 'badge badge-checkout',
                textContent: p.checkout.status === 'in-progress' ? 'At checkout' : `Checkout: ${stepStatus(p, 'checkout')}` })
            : null)));
      (isSent(p) ? sentList : list).append(item);
    }

    const waiting = mine.length - sent.length;
    $('patient-empty').hidden = waiting > 0 || !!$('patient-search').value.trim();
    $('patient-empty').textContent = mine.length
      ? 'Everyone has been sent to a queue.'
      : 'No patients for you in eVisionCare right now.';
    if (waiting && !list.children.length) {
      list.append(el('li', { class: 'empty', textContent: 'No patients match your search.' }));
    }
    $('sent-section').hidden = (!showSent && !searching) || !sentList.children.length;

    queueView.render();
    opticalView.render();

    const counts = MEC.queueCounts(state.patients);
    $('stat-queued').textContent = `${counts.waiting} waiting`;
    $('stat-progress').textContent = `${counts.inImaging} in imaging`;
    const optical = MEC.queueCounts(state.patients, 'optical');
    $('stat-optical').textContent = `${optical.waiting + optical.inProgress} for optical`;
  }

  const queueView = MEC.createQueue({
    root: $('queue-bar'),
    layout: 'row',
    compact: true, // smaller cards, so both queues fit
    storageKey: 'mec-imaging-machine',
    getPatients: () => state.patients,
    getSelectedId: () => state.selectedId,
    // Other doctors' patients are visible in the queue but can't be opened.
    onSelect: (id) => { if (state.patients.some((p) => p.id === id && p.editable)) selectPatient(id); },
    labels: { start: 'Start imaging', back: 'Back to queue', complete: () => 'Complete' },
    isMine: (p) => p.editable && !p.unassigned,
  });

  // Optical queue (next to the imaging queue): shows when the optician has
  // started a patient ("NOW · With optician").
  const opticalView = MEC.createQueue({
    root: $('optical-bar'),
    layout: 'row',
    compact: true, // smaller cards, so both queues fit
    field: 'optical',
    storageKey: 'mec-doctor-optical-unused',
    getPatients: () => state.patients,
    getSelectedId: () => state.selectedId,
    emptyText: 'No one is waiting for the optician.',
    onSelect: (id) => {
      if (!state.patients.some((p) => p.id === id && p.editable)) return;
      selectPatient(id);
      showFormTab('optical-form');
    },
    labels: {
      start: 'Start',
      back: 'Back to queue',
      inProgress: (p) => (p.optical.ackName ? `With ${p.optical.ackName}` : 'With optician'),
      complete: () => 'Complete',
    },
    isMine: (p) => p.editable && !p.unassigned,
  });

  $('patient-search').addEventListener('input', renderList);
  // "Show sent patients" (remembered per computer)
  // "Not here yet": a test ticked afterwards gets the appointment time too.
  $('order-form').addEventListener('change', (e) => { if (e.target.type === 'checkbox') fillApptTimes(); });
  $('show-sent').checked = MEC.store('mec-show-sent') === 'on';
  $('show-sent').addEventListener('change', () => {
    MEC.store('mec-show-sent', $('show-sent').checked ? 'on' : 'off');
    renderList();
  });

  // ---------------------------------------------------------------------
  // Live updates
  // ---------------------------------------------------------------------
  function applySnapshot(data) {
    const prevSelected = selectedPatient();
    state.patients = data.patients;
    MEC.renderOpticians($('opticians'), data.opticians);
    updateProductLists(data.products, data.samples);
    const nowSelected = selectedPatient();

    renderList();
    renderRequestedBy();
    if (prevSelected && !nowSelected) {
      selectPatient(null);
    } else if (nowSelected) {
      // Someone (maybe us) changed this patient's requests – refresh the forms.
      if (JSON.stringify(prevSelected?.order) !== JSON.stringify(nowSelected.order)) fillForm(nowSelected.order);
      if (JSON.stringify(prevSelected?.optical) !== JSON.stringify(nowSelected.optical)) fillOptical(nowSelected.optical);
      if (JSON.stringify(prevSelected?.checkout) !== JSON.stringify(nowSelected.checkout)) fillCheckout(nowSelected.checkout);
      const ticketKey = (p) => JSON.stringify([!!p?.order, !!p?.optical, !!p?.checkout, p?.after, p?.hold]);
      if (ticketKey(prevSelected) !== ticketKey(nowSelected)) fillTicket(nowSelected);
      updateTabStatus(nowSelected);
      if (prevSelected?.location !== nowSelected.location) fillLocation(nowSelected.location);
    }
  }

  buildForm();
  buildOpticalForm();
  buildCheckoutForm();
  buildLocationPicker();
  renderList();
  MEC.initHeader().then((me) => {
    state.me = me;
    MEC.connect((data) => { applySnapshot(data); updateNpDoctors(data.doctors); });
  }).catch(() => { /* api() redirects to login */ });
})();
