(() => {
  'use strict';

  const Y = window.Yamu;
  document.body.classList.toggle('presentation', new URLSearchParams(location.search).has('presentation'));
  const { icon, money, places, escaped } = Y;
  const workspace = document.getElementById('workspace');
  const layout = document.querySelector('.admin-layout');
  const login = document.getElementById('dispatch-auth');
  const detail = document.getElementById('detail');
  const detailContent = document.getElementById('detail-content');
  const nav = document.getElementById('navigation');
  const pages = {
    overview: ['Overview', 'grid'], trips: ['Trips', 'list'], drivers: ['Drivers', 'users'],
    zones: ['Zones', 'map'], support: ['Support', 'help'], rideSettings: ['Ride settings', 'list'],
  };
  const initialUI = { page: 'overview', status: 'all', search: '', dialog: '', dialogId: '', notice: '', error: false };
  const ui = { ...initialUI };
  const auth = window.YamuAuth.create('dispatch', render);
  document.getElementById('brand').innerHTML = Y.logo('Dispatch');
  document.getElementById('auth-brand').innerHTML = Y.logo('Dispatch');
  document.getElementById('sidebar-region').innerHTML = icon('pin', 17) + '<span><strong>Uva Province</strong><small>Taxi pilot · Sri Lanka</small></span>';

  function button(label, action, { id = '', style = '', disabled = false, aria = '' } = {}) {
    return '<button type="button" class="btn ' + style + '" data-act="' + action + '" data-id="' + id + '"' +
      (disabled ? ' disabled' : '') + (aria ? ' aria-label="' + aria + '"' : '') + '>' + label + '</button>';
  }

  function heading(kicker, title, description, actions = '') {
    return '<header class="page-head"><div><div class="kicker">' + kicker + '</div><h1>' + title + '</h1><p>' +
      description + '</p></div>' + (actions ? '<div class="actions">' + actions + '</div>' : '') + '</header>';
  }

  function cardHead(title, copy, action = '') {
    return '<header class="card-head"><div><h2>' + title + '</h2>' + (copy ? '<p>' + copy + '</p>' : '') + '</div>' + action + '</header>';
  }

  function metric(label, value, note, glyph) {
    return '<div class="metric"><div class="metric-top"><span class="metric-icon">' + icon(glyph, 16) + '</span>' +
      label + '</div><b>' + value + '</b><small>' + note + '</small></div>';
  }

  function table(trips, data) {
    if (!trips.length) return '<div class="empty">No trips match your filters.</div>';
    return '<div class="table-wrap"><table aria-label="Taxi trips"><thead><tr><th scope="col">Trip</th><th scope="col">Route</th>' +
      '<th scope="col">Driver</th><th scope="col">Status</th><th scope="col">Fare</th><th scope="col">Details</th></tr></thead><tbody>' +
      trips.map((trip) => {
        const person = trip.driverId ? Y.driver(data, trip.driverId) : null;
        return '<tr><td><strong>' + trip.id + '</strong><small>' + Y.date(trip.scheduledAt || trip.created) + '</small></td><td><strong>' +
          places[trip.pickup].area + ' → ' + places[trip.drop].area + '</strong><small>' + places[trip.drop].name + '</small></td><td>' +
          (person?.name || 'Unassigned') + '</td><td>' + Y.pill(trip.status) + '</td><td>' + money(trip.amount) + '</td><td>' +
          button('View', 'trip', { id: trip.id, aria: 'View trip ' + trip.id }) + '</td></tr>';
      }).join('') + '</tbody></table></div>';
  }

  function overview(data) {
    const trip = Y.current(data);
    const completed = data.trips.filter((item) => item.status === 'completed');
    const cash = completed.filter((item) => item.cash).reduce((sum, item) => sum + item.amount, 0);
    const waiting = data.trips.filter((item) => item.status === 'requested').length;
    const upcoming = data.trips.filter((item) => item.status === 'scheduled').sort((a, b) => a.scheduledAt - b.scheduledAt);
    const safetyAlerts = data.cases.filter((item) => item.category === 'safety' && !item.closed).length;
    const offer = trip?.offerDriverId ? Y.driver(data, trip.offerDriverId) : null;
    const queue = trip ? '<div class="top-line">' + Y.pill(trip.status) + '<strong>' + trip.id + '</strong></div>' +
      Y.routeRows(trip.pickup, trip.drop, trip.stop, trip.stopReached) +
      (offer ? '<p class="muted">Offer sent to ' + offer.name +
        (trip.offerUntil ? ' · <strong data-countdown="' + trip.offerUntil + '"></strong>' : '') + '</p>' : '') +
      '<div class="actions" style="margin-top:9px">' + button(trip.status === 'requested' ? 'Manage dispatch' : 'View live trip',
        'trip', { id: trip.id, style: 'primary' }) + '</div>' :
      '<div class="queue-empty"><span class="metric-icon">' + icon('radio', 19) + '</span><strong>Queue is clear</strong>' +
      '<p class="muted">Book from yamu.taxi Rider, or load a sample request to try dispatch.</p></div>';
    return heading('Uva pilot / Taxi operations', 'Dispatch overview', 'Track bookings, driver supply and cash trips across the pilot.',
      button(icon('refresh', 14) + ' Reset demo', 'reset') + button(icon('car', 15) + ' Load sample request', 'sample', { style: 'lime', disabled: Boolean(trip) })) +
      (safetyAlerts ? '<div class="notice error top-line"><span>' + safetyAlerts + ' open safety ' + (safetyAlerts === 1 ? 'alert' : 'alerts') +
        '</span>' + button('View safety alerts', 'navigate', { id: 'support', style: 'danger' }) + '</div>' : '') +
      '<section class="metrics" aria-label="Pilot metrics">' +
      metric('Drivers online', data.drivers.filter((person) => person.online).length, 'Available or on a trip', 'users') +
      metric('Waiting for a driver', waiting, 'Open requests', 'radio') +
      metric('Completed rides', completed.length, 'Demo session total', 'check') +
      metric('Cash collected', money(cash), 'Recorded by drivers', 'cash') + '</section>' +
      '<div class="dashboard-grid"><section class="card map-card">' + cardHead('Service map', 'Badulla · Ella · Uva Province') +
      '<div class="map-wrap">' + Y.map(trip?.pickup, trip?.drop, { ...trip, driverView: true }) +
      '<span class="demo-chip map-float"><i></i> ' + data.zones.filter((zone) => zone.enabled).length + ' enabled pickup zones</span>' +
      '<span class="map-foot">Illustrated demo map</span></div></section>' +
      '<section class="card">' + cardHead('Dispatch queue', 'Automatic offers and manual dispatch') + '<div class="card-body">' + queue +
      (upcoming.length ? '<hr class="queue-divider"><div class="top-line"><strong>Next scheduled pickup</strong>' +
        button('View', 'trip', { id: upcoming[0].id }) + '</div><p class="muted">' + Y.date(upcoming[0].scheduledAt) + ' · ' +
        places[upcoming[0].pickup].area + '</p>' : '') + '</div></section></div>' +
      '<section class="card">' + cardHead('Recent trips', 'Latest demo booking activity', button('All trips ' + icon('arrow', 14), 'navigate', { id: 'trips' })) +
      table(data.trips.slice(0, 5), data) + '</section>';
  }

  function filteredTrips(data) {
    const needle = ui.search.trim().toLowerCase();
    const trips = data.trips.filter((trip) => (ui.status === 'all' || ui.status === trip.status) &&
      [trip.id, places[trip.pickup].name, places[trip.drop].name, trip.driverId ? Y.driver(data, trip.driverId).name : ''].some(
        (part) => part.toLowerCase().includes(needle)));
    return table(trips, data);
  }

  function tripsPage(data) {
    return heading('Bookings', 'Trips', 'Find active and closed requests, and see what happened on each trip.') +
      '<section class="card"><header class="card-head"><div class="filters">' +
      '<input class="field" id="search" aria-label="Search trips" type="search" placeholder="Search ID, landmark or driver" value="' + escaped(ui.search) + '">' +
      '<select class="field" id="status-filter" aria-label="Filter by status"><option value="all">All statuses</option>' +
      Object.entries(Y.statuses).map(([status, label]) => '<option value="' + status + '"' + (ui.status === status ? ' selected' : '') +
        '>' + label + '</option>').join('') + '</select></div></header><div id="trip-results">' + filteredTrips(data) + '</div></section>';
  }

  function driversPage(data) {
    return heading('Supply', 'Drivers', 'Review sample verification records and see who is available for dispatch.') +
      '<div class="card-list">' + data.drivers.map((person) => '<section class="list-row"><div class="row-person"><span class="avatar">' +
        person.initials + '</span><span><b>' + person.name + '</b><small>' + person.id + ' · ' + person.car + ' · ' +
        person.plate + ' · ' + person.area + '</small></span></div><div class="actions">' + Y.pill(person.approval) +
        Y.pill(person.online ? 'online' : 'offline') + button('Driver details', 'driver', { id: person.id }) + '</div></section>').join('') + '</div>';
  }

  function zonesPage(data) {
    return heading('Pilot coverage', 'Service zones', 'Control where a new demo taxi pickup is allowed. Existing trips can finish.') +
      '<div class="card-list">' + data.zones.map((zone) => '<section class="list-row"><div class="row-person">' +
        '<span class="metric-icon">' + icon('map', 17) + '</span><span><b>' + zone.name + '</b><small>' + zone.district +
        '</small></span></div><div class="actions">' + Y.pill(zone.enabled ? 'enabled' : 'paused') +
        button(zone.enabled ? 'Pause pickups' : 'Enable pickups', 'zone-toggle', { id: zone.name, style: zone.enabled ? '' : 'primary' }) +
        '</div></section>').join('') + '</div>';
  }

  function supportPage(data) {
    return heading('Customer care', 'Support inbox', 'Review demo requests sent from Rider and Driver.') +
      (data.cases.length ? '<div class="card-list">' + [...data.cases].sort((a, b) =>
        Number(b.category === 'safety' && !b.closed) - Number(a.category === 'safety' && !a.closed)).map((item) => '<section class="list-row"><div class="row-person">' +
        '<span class="metric-icon">' + icon('help', 16) + '</span><span><b>' + escaped(item.subject) + '</b><small>' +
        item.id + (item.tripId ? ' · Trip ' + item.tripId : '') + ' · ' + Y.date(item.created) +
        '</small></span></div><div class="actions">' + (item.category === 'safety' ? Y.pill('safety alert') : '') +
        Y.pill(item.closed ? 'resolved' : 'pending') +
        button(item.closed ? 'Reopen' : 'Mark resolved', 'case-toggle', { id: item.id }) + '</div></section>').join('') + '</div>' :
        '<section class="card"><div class="empty">No support requests yet. Send a demo message from an app to see it here.</div></section>');
  }

  function tripDetail(data, trip) {
    const person = trip.driverId ? Y.driver(data, trip.driverId) : null;
    const offered = trip.offerDriverId ? Y.driver(data, trip.offerDriverId) : null;
    const available = data.drivers.filter((item) => item.online && item.approval === 'approved');
    return '<div class="top-line">' + Y.pill(trip.status) + '<strong>' + money(trip.amount) + ' · Cash</strong></div>' +
      Y.routeRows(trip.pickup, trip.drop, trip.stop, trip.stopReached) + '<p class="detail-text">' +
      (trip.scheduledAt ? 'Scheduled pickup · ' + Y.date(trip.scheduledAt) + ' · ' : Y.date(trip.created) + ' · ') +
      trip.km + ' km · ' + trip.mins + ' min</p>' +
      (trip.note ? '<p class="detail-text">Pickup note · ' + escaped(trip.note) + '</p>' : '') +
      '<p class="detail-text">Driver ' + (person ? person.name + ' · ' + person.plate : 'unassigned') + '</p>' +
      (offered ? '<p class="detail-text">Offer sent to ' + offered.name + '. Waiting for acceptance.</p>' : '') +
      (trip.reason ? '<p class="detail-text">Closure reason · ' + escaped(trip.reason) + '</p>' : '') +
      Y.fareBreakdown(trip) +
      (trip.status === 'completed' ? '<p class="notice">Cash collection confirmed' +
        (trip.rating ? ' · Rider rating ' + trip.rating + ' / 5' : '') + '</p>' : '') +
      '<h3 class="timeline-heading">Trip timeline</h3>' + Y.timeline(trip) +
      '<div class="dialog-actions">' +
      (trip.status === 'scheduled' ? button('Start dispatch now (demo)', 'release-scheduled', {
        id: trip.id, style: 'primary', disabled: Boolean(Y.current(data)),
      }) : '') +
      (trip.status === 'requested' ? (available.length ?
        '<form id="offer-form"><label class="field-label">Send a driver offer<select class="field" name="driver" required>' +
        available.map((item) => '<option value="' + item.id + '"' + (item.id === trip.offerDriverId ? ' selected' : '') + '>' +
          item.name + ' · ' + item.area + '</option>').join('') +
        '</select></label><button class="btn primary" type="submit">Send dispatch offer</button></form>' :
        '<p class="notice">No approved driver is online. Go online in Driver, or simulate it under Drivers.</p>') : '') +
      (Y.cancellable.includes(trip.status) ?
        '<form id="cancel-form"><label class="field-label">Cancellation reason<select class="field" name="reason">' +
        '<option>Rider requested cancellation</option><option>Unable to provide pickup</option><option>Duplicate demo request</option>' +
        '</select></label><button class="btn danger" type="submit">Cancel booking</button></form>' : '') +
      '</div>';
  }

  function driverDetail(data, person) {
    const trip = Y.current(data);
    const busy = trip?.driverId === person.id;
    return '<div class="top-line"><div class="row-person"><span class="avatar">' + person.initials + '</span><span><b>' +
      person.name + '</b><small>' + person.id + ' · ' + person.area + '</small></span></div>' + Y.pill(person.approval) + '</div>' +
      '<div class="dialog-actions"><p class="detail-text">' + person.color + ' ' + person.car + ' · ' + person.plate +
      '</p>' + (person.documents?.length ? '<ul class="document-list">' + person.documents.map((label) =>
        '<li>' + escaped(label) + '</li>').join('') + '</ul>' : '<p class="detail-text">No sample documents submitted in this session.</p>') +
      (person.reviewNote ? '<p class="detail-text">Review note · ' + escaped(person.reviewNote) + '</p>' : '') +
      (person.approval === 'approved' ?
        button(person.online ? 'Simulate going offline' : 'Simulate going online', 'driver-toggle', { id: person.id, style: 'primary', disabled: busy }) +
        button('Suspend driver', 'driver-approval', { id: person.id, style: 'danger', disabled: busy }) : '') +
      (person.approval === 'suspended' ? button('Reinstate driver', 'driver-approval', { id: person.id, style: 'primary' }) : '') +
      (person.approval === 'in review' ? button('Approve demo documents', 'driver-approval', { id: person.id, style: 'primary' }) +
        '<form id="changes-form"><label class="field-label">Requested changes<input class="field" name="note" required minlength="5" maxlength="120"></label>' +
        '<button class="btn" type="submit">Request changes</button></form>' : '') +
      (busy ? '<p class="detail-text">Driver is on an active trip.</p>' : '') + '</div>';
  }

  function dialogRender(data) {
    if (!ui.dialog) return;
    const trip = ui.dialog === 'trip' ? data.trips.find((item) => item.id === ui.dialogId) : null;
    const person = ui.dialog === 'driver' ? Y.driver(data, ui.dialogId) : null;
    if (!trip && !person) { if (detail.open) detail.close(); return; }
    const alert = ui.notice ? notice() : '';
    detailContent.innerHTML = '<header class="card-head"><h2 id="dialog-title">' + (trip ? 'Trip ' + trip.id : 'Driver details') + '</h2>' +
      button(icon('x', 16), 'close-dialog', { style: 'icon', aria: 'Close details' }) + '</header>' +
      '<div class="card-body">' + alert + (trip ? tripDetail(data, trip) : driverDetail(data, person)) + '</div>';
    if (!detail.open) detail.showModal();
  }

  function rideSettingsPage(data) {
    const policy = Y.ridePolicy(data);
    const settings = [
      ['instant', 'Book now'],
      ['scheduled', 'Schedule new rides'],
      ['stops', 'Add an intermediate stop'],
      ['automaticMatching', 'Automatically send driver offers'],
    ];
    return heading('Rider operations', 'Ride settings', 'Change availability, fares and matching for this browser demo.') +
      '<section class="card">' + cardHead('Booking and pricing', 'Existing bookings keep their routes and quoted cash fares. Manual offers remain available.') +
      '<form id="ride-settings-form" class="card-body settings-form" data-revision="' + policy.revision + '">' +
      '<fieldset><legend>Availability and matching</legend>' +
      settings.map(([key, label]) => '<label class="setting-toggle"><input name="' + key + '" type="checkbox"' +
        (policy[key] ? ' checked' : '') + '>' + label + '</label>').join('') + '</fieldset>' +
      '<fieldset><legend>Cash pricing for new bookings</legend><div class="fare-inputs">' +
      [['baseFare', 'Base fare (LKR)'], ['perKm', 'Distance rate (LKR per km)']].map(([key, label]) =>
        '<label class="field-label">' + label + '<input class="field" type="number" name="' + key +
        '" min="0" max="10000" step="1" required value="' + policy[key] + '"></label>').join('') +
      '</div></fieldset><button class="btn primary" type="submit">Save ride settings</button></form></section>';
  }

  function notice() {
    return '<div class="notice' + (ui.error ? ' error' : '') + '" role="' + (ui.error ? 'alert' : 'status') + '">' + escaped(ui.notice) + '</div>';
  }

  function render() {
    const signedIn = Boolean(auth.session());
    layout.hidden = !signedIn;
    login.hidden = signedIn;
    if (!signedIn) {
      if (detail.open) detail.close();
      workspace.replaceChildren();
      detailContent.replaceChildren();
      nav.replaceChildren();
      auth.show(document.getElementById('dispatch-auth-panel'));
      return;
    }
    const data = Y.read();
    if (ui.page === 'rideSettings' && workspace.querySelector('#ride-settings-form[data-edited]')) return;
    const focusedSearch = document.activeElement?.id === 'search';
    const cursor = focusedSearch ? document.activeElement.selectionStart : null;
    nav.innerHTML = '<div class="nav-label">Workspace</div>' + Object.entries(pages).map(([id, [name, glyph]]) =>
      '<button type="button" class="nav-button" data-act="navigate" data-id="' + id + '"' + (ui.page === id ? ' aria-current="page"' : '') + '>' +
      icon(glyph, 17) + name + '</button>').join('');
    document.getElementById('crumb-page').textContent = pages[ui.page][0];
    const content = { overview, trips: tripsPage, drivers: driversPage, zones: zonesPage, support: supportPage, rideSettings: rideSettingsPage }[ui.page](data);
    workspace.innerHTML = (ui.notice && !ui.dialog ? notice() : '') + content;
    if (focusedSearch && ui.page === 'trips') {
      const input = document.getElementById('search');
      input.focus();
      input.setSelectionRange(cursor, cursor);
    }
    dialogRender(data);
    Y.refreshLive();
  }

  function feedback(error, success) {
    ui.notice = error || success;
    ui.error = Boolean(error);
    render();
  }

  document.addEventListener('click', (event) => {
    const control = event.target.closest('[data-act]');
    if (!control || !auth.session()) return;
    const { act, id } = control.dataset;
    const data = Y.read();
    ui.notice = '';
    ui.error = false;
    switch (act) {
      case 'sign-out':
        Object.assign(ui, initialUI);
        auth.signOut();
        break;
      case 'navigate':
        ui.page = id;
        render();
        window.scrollTo(0, 0);
        break;
      case 'sample': {
        const enabled = data.zones.find((zone) => zone.enabled);
        const pickup = { Badulla: 'badulla', Ella: 'ella', Monaragala: 'monaragala' }[enabled?.name];
        if (!pickup) { feedback('Enable a pickup zone first.'); break; }
        feedback(Y.request(pickup, pickup === 'ella' ? 'bridge' : 'ella'), 'Sample request added to the dispatch queue.');
        break;
      }
      case 'trip':
      case 'driver':
        ui.dialog = act;
        ui.dialogId = id;
        dialogRender(data);
        break;
      case 'close-dialog':
        detail.close();
        break;
      case 'release-scheduled':
        feedback(Y.releaseScheduled(id), 'Dispatch started for the scheduled demo ride.');
        break;
      case 'driver-toggle': {
        const person = Y.driver(data, id);
        feedback(Y.availability(id, !person.online), person.online ? 'Driver went offline.' : 'Driver is online.');
        break;
      }
      case 'driver-approval': {
        const error = Y.update((state) => {
          const person = Y.driver(state, id);
          const trip = Y.current(state);
          if (trip?.driverId === id) return 'This driver is on an active trip.';
          if (!['approved', 'suspended', 'in review'].includes(person.approval)) return 'This driver has no documents to review.';
          person.approval = person.approval === 'approved' ? 'suspended' : 'approved';
          delete person.reviewNote;
          person.online = false;
          if (trip?.offerDriverId === id) delete trip.offerDriverId;
        });
        feedback(error, 'Driver verification updated.');
        break;
      }
      case 'zone-toggle': {
        const zone = data.zones.find((item) => item.name === id);
        const error = Y.update((state) => { state.zones.find((item) => item.name === id).enabled = !zone.enabled; });
        feedback(error, id + ' pickups ' + (zone.enabled ? 'paused.' : 'enabled.'));
        break;
      }
      case 'case-toggle': {
        const error = Y.update((state) => {
          const item = state.cases.find((entry) => entry.id === id);
          item.closed = !item.closed;
        });
        feedback(error, 'Support case updated.');
        break;
      }
      case 'reset':
        if (window.confirm('Reset sample trips, driver state and support cases for this demo?')) Y.reset();
        break;
    }
  });

  workspace.addEventListener('submit', (event) => {
    const form = event.target;
    if (form.id !== 'ride-settings-form' || !auth.session()) return;
    event.preventDefault();
    const values = new FormData(form);
    delete form.dataset.edited;
    const error = Y.saveRidePolicy({
      instant: values.has('instant'),
      scheduled: values.has('scheduled'),
      stops: values.has('stops'),
      automaticMatching: values.has('automaticMatching'),
      baseFare: Number(values.get('baseFare')),
      perKm: Number(values.get('perKm')),
    }, Number(form.dataset.revision));
    feedback(error, 'Ride settings saved.');
  });
  workspace.addEventListener('input', (event) => {
    const settingsForm = event.target.closest('#ride-settings-form');
    if (settingsForm) settingsForm.dataset.edited = 'true';
    if (event.target.id !== 'search') return;
    ui.search = event.target.value;
    document.getElementById('trip-results').innerHTML = filteredTrips(Y.read());
  });
  workspace.addEventListener('change', (event) => {
    if (event.target.id !== 'status-filter') return;
    ui.status = event.target.value;
    document.getElementById('trip-results').innerHTML = filteredTrips(Y.read());
  });
  detail.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!auth.session()) return;
    const values = new FormData(event.target);
    if (event.target.id === 'offer-form') {
      feedback(Y.offer(ui.dialogId, values.get('driver')), 'Offer sent. Accept it in the driver prototype.');
    } else if (event.target.id === 'cancel-form') {
      feedback(Y.transition(ui.dialogId, 'cancel', values.get('reason')), 'Booking cancelled.');
    } else if (event.target.id === 'changes-form') {
      const note = String(values.get('note')).trim();
      const error = Y.update((data) => {
        const person = Y.driver(data, ui.dialogId);
        if (person?.approval !== 'in review') return 'These documents are no longer in review.';
        if (note.length < 5) return 'Describe the requested changes.';
        person.approval = 'changes needed';
        person.reviewNote = note;
      });
      feedback(error, 'Changes requested. The driver can submit again.');
    }
  });
  detail.addEventListener('close', () => {
    Object.assign(ui, { dialog: '', dialogId: '', notice: '', error: false });
    render();
  });
  window.addEventListener('yamu-update', render);
  render();
})();
