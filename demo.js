// Local prototype contract. This file is bundled in each standalone project.
(() => {
  'use strict';

  const key = 'yamu-taxi-prototype-v1';
  const places = {
    badulla: { name: 'Badulla Railway Station', area: 'Badulla', detail: 'Main station entrance', x: 230, y: 193 },
    ella: { name: 'Ella Railway Station', area: 'Ella', detail: 'Station road entrance', x: 139, y: 270 },
    bridge: { name: 'Nine Arches Bridge', area: 'Ella', detail: 'Demodara approach pickup', x: 173, y: 273 },
    hospital: { name: 'Badulla Teaching Hospital', area: 'Badulla', detail: 'Main gate pickup', x: 265, y: 141 },
    passara: { name: 'Passara Town', area: 'Passara', detail: 'Town centre', x: 350, y: 80 },
    wellawaya: { name: 'Wellawaya Bus Stand', area: 'Wellawaya', detail: 'Main road entrance', x: 310, y: 284 },
    monaragala: { name: 'Monaragala Bus Stand', area: 'Monaragala', detail: 'Station road entrance', x: 391, y: 69 },
  };
  const statuses = {
    scheduled: 'Scheduled', requested: 'Searching', assigned: 'Driver assigned', arrived: 'At pickup',
    in_progress: 'In progress', at_dropoff: 'At drop-off', completed: 'Completed', cancelled: 'Cancelled', expired: 'No driver',
  };
  const active = ['requested', 'assigned', 'arrived', 'in_progress', 'at_dropoff'];
  const cancellable = ['scheduled', 'requested', 'assigned', 'arrived'];
  const riderName = 'Amaya Perera';
  const mainDriver = 'DRV-01';
  const baseByArea = { Badulla: 'badulla', Ella: 'ella', Monaragala: 'monaragala' };
  const documents = ['Driver licence', 'Vehicle registration', 'Revenue licence', 'Commercial insurance', 'Vehicle photos'];
  const matchDelay = 3500;
  const offerWindow = 30000;
  const searchWindow = 95000;
  const defaultRidePolicy = {
    instant: true, scheduled: true, stops: true, automaticMatching: true,
    baseFare: 200, perKm: 92, revision: 0,
  };

  function ridePolicy(data = read()) {
    return { ...defaultRidePolicy, ...data.ridePolicy };
  }

  function saveRidePolicy(changes, revision) {
    return update((data) => {
      const previous = ridePolicy(data);
      if (revision !== previous.revision) return 'Settings changed in another view. Review the latest settings and try again.';
      const { instant, scheduled, stops, automaticMatching, baseFare, perKm } = changes;
      if (![instant, scheduled, stops, automaticMatching].every((value) => typeof value === 'boolean') ||
          ![baseFare, perKm].every((value) => Number.isInteger(value) && value >= 0 && value <= 10000) ||
          baseFare + perKm === 0) {
        return 'Enter whole LKR amounts between 0 and 10,000. At least one fare component must be greater than zero.';
      }
      data.ridePolicy = { instant, scheduled, stops, automaticMatching, baseFare, perKm, revision: previous.revision + 1 };
    });
  }

  function bookingRestriction(policy, scheduledAt, stop) {
    if (!scheduledAt && !policy.instant) return 'Book now is paused.';
    if (scheduledAt && !policy.scheduled) return 'New scheduled bookings are paused. Choose an immediate ride when available.';
    if (stop && !policy.stops) return 'Intermediate stops are paused for new rides. Choose a direct ride.';
    return '';
  }

  function seed() {
    return {
      next: 1043,
      drivers: [
        { id: mainDriver, name: 'Ravi Bandara', initials: 'RB', car: 'Toyota Aqua', plate: 'UP CAA 4281', color: 'White', area: 'Badulla', rating: '4.9', approval: 'approved', online: false },
        { id: 'DRV-02', name: 'Nimali Kumari', initials: 'NK', car: 'Suzuki Wagon R', plate: 'UP CAB 2194', color: 'Silver', area: 'Ella', rating: '4.8', approval: 'approved', online: false },
        { id: 'DRV-03', name: 'Nuwan Jayasinghe', initials: 'NJ', car: 'Toyota Vitz', plate: 'UP CAC 7052', color: 'Grey', area: 'Monaragala', rating: 'New', approval: 'pending', online: false },
      ],
      zones: [
        { name: 'Badulla', district: 'Badulla district', enabled: true },
        { name: 'Ella', district: 'Badulla district', enabled: true },
        { name: 'Monaragala', district: 'Monaragala district', enabled: false },
      ],
      trips: [
        { id: 'Y-1042', pickup: 'hospital', drop: 'badulla', amount: 440, km: 2.6, mins: 8, status: 'completed', driverId: mainDriver, cash: true, rating: 5, created: Date.now() - 7200000 },
        { id: 'Y-1041', pickup: 'ella', drop: 'bridge', amount: 510, km: 3.5, mins: 12, status: 'completed', driverId: 'DRV-02', cash: true, rating: 5, created: Date.now() - 86400000 },
      ],
      cases: [],
    };
  }

  let memory = seed();
  function read() {
    try {
      const value = localStorage.getItem(key);
      if (value) return JSON.parse(value);
      localStorage.setItem(key, JSON.stringify(memory));
    } catch {
      // The prototype still runs in memory if storage is unavailable.
    }
    return memory;
  }

  function write(value) {
    memory = value;
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Keep changes for the current page when storage is unavailable.
    }
    window.dispatchEvent(new Event('yamu-update'));
  }

  window.addEventListener('storage', (event) => {
    if (event.key === key) window.dispatchEvent(new Event('yamu-update'));
  });

  function update(change) {
    const data = read();
    const error = change(data);
    if (!error) write(data);
    return error;
  }

  const current = (data) => data.trips.find((trip) => active.includes(trip.status));
  const driver = (data, id = mainDriver) => data.drivers.find((person) => person.id === id);
  const money = (n) => 'LKR ' + new Intl.NumberFormat('en-LK').format(n);
  const date = (ms) => new Intl.DateTimeFormat('en-LK', {
    timeZone: 'Asia/Colombo', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  }).format(ms);
  const escaped = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);

  function distance(pickup, drop) {
    const start = places[pickup];
    const end = places[drop];
    const defaultPair = [pickup, drop].includes('badulla') && [pickup, drop].includes('ella');
    return defaultPair ? 16.8 : Math.max(1.5, Math.hypot(start.x - end.x, start.y - end.y) / 8);
  }

  function estimate(pickup, drop, stop, policy = ridePolicy()) {
    const points = stop ? [pickup, stop, drop] : [pickup, drop];
    if (points.some((key) => !Object.hasOwn(places, key)) || new Set(points).size !== points.length) return null;
    const direct = distance(pickup, drop);
    const distanceKm = stop ? Math.max(direct + 0.5, distance(pickup, stop) + distance(stop, drop)) : direct;
    const km = Math.round(distanceKm * 10) / 10;
    return {
      km, mins: Math.round(km * 2 + 4),
      amount: Math.max(1, policy.baseFare + Math.round(km * policy.perKm / 10) * 10),
    };
  }

  const covered = (data, pickup) => data.zones.some((zone) => zone.name === places[pickup]?.area && zone.enabled);

  function request(pickup, drop, { stop = '', note = '', scheduledAt = 0, quotedAmount } = {}) {
    if (scheduledAt && (!Number.isFinite(scheduledAt) || scheduledAt <= Date.now())) return 'Choose a pickup time in the future.';
    return update((data) => {
      const policy = ridePolicy(data);
      const restriction = bookingRestriction(policy, scheduledAt, stop);
      if (restriction) return restriction;
      const quote = estimate(pickup, drop, stop, policy);
      if (!quote) return 'Choose a different landmark for each point on the route.';
      if (quotedAmount !== undefined && quotedAmount !== quote.amount) return 'The fare changed. Review the new estimate before confirming.';
      if (!scheduledAt && current(data)) return 'Finish or cancel the current booking first.';
      if (!covered(data, pickup)) {
        return 'This pickup is outside an enabled pilot zone.';
      }
      const number = data.next++;
      const trip = {
        ...quote, id: 'Y-' + number, pickup, drop, stop, note: note.trim().slice(0, 100), scheduledAt, status: 'scheduled', rider: riderName,
        pin: String(1000 + (number * 29) % 9000), created: Date.now(), declined: [],
      };
      trip.fare = { base: policy.baseFare };
      recordEvent(trip, scheduledAt ? 'Pickup scheduled' : 'Booking requested');
      if (!scheduledAt) openSearch(trip, trip.created);
      data.trips.unshift(trip);
    });
  }

  function recordEvent(trip, label, detail = '') {
    trip.events ||= [];
    trip.events.push({ label, detail, at: Date.now() });
  }

  function timeline(trip) {
    const events = trip.events?.length ? trip.events : [{ label: 'Booking created', at: trip.created }];
    return '<ol class="trip-timeline">' + events.map((event) =>
      '<li><span><strong>' + escaped(event.label) + '</strong>' +
      (event.detail ? '<small>' + escaped(event.detail) + '</small>' : '') +
      '</span><time datetime="' + new Date(event.at).toISOString() + '">' +
      new Intl.DateTimeFormat('en-LK', { timeZone: 'Asia/Colombo', hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(event.at) +
      '</time></li>').join('') + '</ol>' +
      (!trip.events?.length ? '<p class="subline">This earlier booking has no recorded event history.</p>' : '');
  }

  function fareBreakdown(trip) {
    const base = trip.fare?.base;
    return '<dl class="fare-breakdown">' +
      (Number.isFinite(base) ? '<div><dt>Base fare</dt><dd>' + money(base) + '</dd></div><div><dt>Distance · ' +
        trip.km + ' km</dt><dd>' + money(trip.amount - base) + '</dd></div>' : '') +
      '<div><dt>Total fare</dt><dd>' + money(trip.amount) + '</dd></div></dl>';
  }

  function openSearch(trip, now) {
    trip.status = 'requested';
    trip.matchAt = now + matchDelay;
    trip.searchUntil = now + searchWindow;
    recordEvent(trip, 'Driver search started');
  }

  function releaseScheduled(id) {
    return update((data) => {
      const trip = data.trips.find((item) => item.id === id && item.status === 'scheduled');
      if (!trip) return 'This scheduled ride is no longer open.';
      if (current(data)) return 'Finish the current ride before starting dispatch.';
      if (!covered(data, trip.pickup)) return 'Enable the pickup zone before starting dispatch.';
      openSearch(trip, Date.now());
    });
  }

  function assignOffer(trip, person, now) {
    trip.offerDriverId = person.id;
    trip.offerUntil = Math.min(now + offerWindow, trip.searchUntil || now + offerWindow);
    recordEvent(trip, 'Offer sent', person.name);
  }

  function clearOffer(trip) {
    delete trip.offerDriverId;
    delete trip.offerUntil;
  }

  function stepDispatch() {
    const now = Date.now();
    const data = read();
    const trip = current(data);
    if (!trip) {
      const due = data.trips.filter((item) => item.status === 'scheduled' && item.scheduledAt <= now)
        .sort((a, b) => a.scheduledAt - b.scheduledAt)[0];
      if (!due) return;
      if (covered(data, due.pickup)) openSearch(due, now);
      else {
        due.status = 'expired';
        due.reason = 'The pickup zone was paused before dispatch.';
        recordEvent(due, 'Booking expired', due.reason);
      }
      write(data);
      return;
    }
    if (trip.status !== 'requested') return;
    if (!trip.searchUntil) {
      openSearch(trip, now);
      write(data);
      return;
    }
    if (now >= trip.searchUntil) {
      trip.status = 'expired';
      trip.reason = 'No driver accepted within the search window.';
      recordEvent(trip, 'Driver search expired', trip.reason);
      clearOffer(trip);
      write(data);
      return;
    }
    if (trip.offerDriverId) {
      if (!trip.offerUntil || now < trip.offerUntil) return;
      recordEvent(trip, 'Driver offer expired', driver(data, trip.offerDriverId)?.name || '');
      trip.declined.push(trip.offerDriverId);
      clearOffer(trip);
      trip.matchAt = now + matchDelay;
      write(data);
      return;
    }
    if (now < trip.matchAt || !ridePolicy(data).automaticMatching) return;
    const available = data.drivers.filter((person) => person.online && person.approval === 'approved' && !trip.declined.includes(person.id))
      .map((person) => ({ person, km: distance(baseByArea[person.area], trip.pickup) }))
      .filter(({ km }) => km <= 22).sort((a, b) => a.km - b.km);
    const person = available[0]?.person;
    if (!person) return;
    assignOffer(trip, person, now);
    write(data);
  }

  function availability(id, online) {
    return update((data) => {
      const person = driver(data, id);
      if (!person || person.approval !== 'approved') return 'This driver needs approval first.';
      const trip = current(data);
      if (!online && trip?.driverId === id) return 'Complete or release the active trip first.';
      if (!online && trip?.offerDriverId === id) clearOffer(trip);
      person.online = online;
    });
  }

  function offer(id, driverId) {
    return update((data) => {
      const trip = current(data);
      const person = driver(data, driverId);
      if (trip?.id !== id || trip.status !== 'requested') return 'This request is no longer open.';
      if (person?.approval !== 'approved' || !person.online) return 'Choose an approved driver who is online.';
      if (trip.searchUntil && trip.searchUntil <= Date.now()) return 'This search has timed out.';
      assignOffer(trip, person, Date.now());
      trip.declined = trip.declined.filter((item) => item !== driverId);
    });
  }

  function respond(id, driverId, accepted) {
    return update((data) => {
      const trip = current(data);
      const person = driver(data, driverId);
      if (trip?.id !== id || trip.status !== 'requested') return 'This request is no longer open.';
      if (person?.approval !== 'approved' || !person.online) return 'Go online to respond to a request.';
      if (trip.offerDriverId !== driverId || (trip.offerUntil && trip.offerUntil <= Date.now())) return 'This offer is no longer available.';
      if (trip.declined.includes(driverId)) return 'This offer has already been declined.';
      clearOffer(trip);
      if (accepted) {
        trip.driverId = driverId;
        trip.status = 'assigned';
        trip.assignedAt = Date.now();
        recordEvent(trip, 'Driver accepted', person.name);
      } else {
        trip.declined.push(driverId);
        recordEvent(trip, 'Driver declined', person.name);
        trip.matchAt = Date.now() + matchDelay;
      }
    });
  }

  function transition(id, action, value) {
    return update((data) => {
      const trip = data.trips.find((item) => item.id === id);
      if (!trip) return 'This trip has already closed.';
      const allowed = {
        arrive: ['assigned'], start: ['arrived'], dropoff: ['in_progress'], complete: ['at_dropoff'],
        cancel: cancellable, expire: ['requested'],
        release: ['assigned', 'arrived'],
        stop: ['in_progress'],
      };
      if (!allowed[action]?.includes(trip.status)) return 'This action is unavailable at the current trip stage.';
      if (action === 'start' && value !== trip.pin) return 'That PIN does not match. Ask the rider to check it.';
      if (action === 'complete' && value !== 'cash') return 'Confirm cash collection to finish the demo trip.';
      if (action === 'dropoff' && trip.stop && !trip.stopReached) return 'Mark the intermediate stop reached first.';
      if (action === 'stop') {
        if (!trip.stop || trip.stopReached) return 'There is no remaining intermediate stop.';
        trip.stopReached = Date.now();
        recordEvent(trip, 'Intermediate stop reached', places[trip.stop].name);
        return;
      }
      trip.status = {
        arrive: 'arrived', start: 'in_progress', dropoff: 'at_dropoff', complete: 'completed', cancel: 'cancelled',
        expire: 'expired', release: 'requested',
      }[action];
      if (action === 'start') trip.startedAt = Date.now();
      if (action === 'complete') {
        trip.cash = true;
        trip.completedAt = Date.now();
      }
      recordEvent(trip, {
        arrive: 'Driver arrived', start: 'Pickup PIN verified · trip started',
        dropoff: 'Destination reached', complete: 'Cash collected · trip completed',
        cancel: 'Booking cancelled', expire: 'Driver search expired', release: 'Trip released to dispatch',
      }[action], action === 'complete' ? money(trip.amount) : ['cancel', 'expire'].includes(action) ? value : '');
      if (action === 'cancel' || action === 'expire') {
        trip.reason = value;
        clearOffer(trip);
      }
      if (action === 'release') {
        trip.declined.push(trip.driverId);
        delete trip.driverId;
        openSearch(trip, Date.now());
      }
    });
  }

  function rating(id, stars) {
    return update((data) => {
      const trip = data.trips.find((item) => item.id === id && item.status === 'completed');
      if (!trip || !Number.isInteger(stars) || stars < 1 || stars > 5) return 'Choose a rating from one to five.';
      trip.rating = stars;
      recordEvent(trip, 'Rider rated the trip', stars + ' / 5 stars');
    });
  }

  function addCase(subject, tripId, category = 'support') {
    const text = subject.trim();
    if (text.length < 5 || text.length > 160) return 'Enter a support message from 5 to 160 characters.';
    return update((data) => {
      if (category === 'safety') {
        const trip = current(data);
        if (trip?.id !== tripId || !trip.driverId) return 'Safety reporting requires an active ride.';
      }
      data.cases.unshift({ id: 'S-' + (data.cases.length + 101), subject: text, tripId, category, closed: false, created: Date.now() });
    });
  }

  function submitDocuments(id, submitted) {
    return update((data) => {
      const person = driver(data, id);
      if (!person || !['pending', 'changes needed'].includes(person.approval)) return 'This driver cannot submit documents right now.';
      if (documents.some((document) => !submitted.includes(document))) return 'Select all required sample documents.';
      person.documents = [...documents];
      person.approval = 'in review';
      delete person.reviewNote;
    });
  }

  function message(id, from, text) {
    return update((data) => {
      const trip = current(data);
      if (trip?.id !== id || !trip.driverId) return 'Messaging is available after a driver accepts.';
      const body = text.trim();
      if (!body || body.length > 120) return 'Enter a message up to 120 characters.';
      trip.messages ||= [];
      trip.messages.push({ from, body });
    });
  }

  function conversation(trip) {
    return trip.messages?.length ? trip.messages.map((item) => '<p class="notice"><strong>' +
      (item.from === 'rider' ? 'Rider' : 'Driver') + '</strong> · ' + escaped(item.body) + '</p>').join('') :
      '<p class="support-copy">No messages yet.</p>';
  }

  function simulate(trip) {
    if (trip.status === 'requested') {
      const id = trip.offerDriverId || read().drivers.find((person) => person.approval === 'approved')?.id;
      if (!id) return 'Approve a demo driver before simulating a match.';
      const problem = availability(id, true) || offer(trip.id, id);
      return problem || respond(trip.id, id, true);
    }
    if (trip.status === 'in_progress' && trip.stop && !trip.stopReached) return transition(trip.id, 'stop');
    const next = { assigned: 'arrive', arrived: 'start', in_progress: 'dropoff', at_dropoff: 'complete' }[trip.status];
    const value = trip.status === 'arrived' ? trip.pin : 'cash';
    return transition(trip.id, next, value);
  }

  function refreshLive() {
    const now = Date.now();
    document.querySelectorAll('[data-countdown]').forEach((node) => {
      const seconds = Math.max(0, Math.ceil((Number(node.dataset.countdown) - now) / 1000));
      node.textContent = seconds + 's';
    });
    document.querySelectorAll('[data-motion-start]').forEach((marker) => {
      const path = marker.closest('.map-visual').querySelector('.motion-path');
      const fraction = Math.max(0, Math.min(1, (now - Number(marker.dataset.motionStart)) / Number(marker.dataset.motionDuration)));
      const point = path.getPointAtLength(path.getTotalLength() * fraction);
      marker.style.left = point.x / 4.4 + '%';
      marker.style.top = point.y / 4 + '%';
    });
    document.querySelectorAll('[data-eta-start]').forEach((node) => {
      const remaining = Math.max(0, 1 - (now - Number(node.dataset.etaStart)) / Number(node.dataset.etaDuration));
      const minutes = Math.ceil(remaining * Number(node.dataset.etaMinutes));
      const label = minutes ? 'Demo ETA · ' + minutes + ' min' : 'Awaiting arrival confirmation';
      if (node.textContent !== label) node.textContent = label;
    });
  }

  function eta(trip) {
    const approaching = trip.status === 'assigned' && trip.assignedAt;
    const driving = trip.status === 'in_progress' && trip.startedAt;
    if (!approaching && !driving) return '';
    const minutes = approaching ? 4 : trip.stop ? Math.ceil(trip.mins / 2) : trip.mins;
    return '<span class="pill" data-eta-start="' + (approaching ? trip.assignedAt : trip.stopReached || trip.startedAt) +
      '" data-eta-duration="' + (approaching ? 24000 : 42000) + '" data-eta-minutes="' + minutes + '"></span>';
  }

  window.setInterval(() => {
    refreshLive();
    if (navigator.locks) navigator.locks.request(key, { ifAvailable: true }, (lock) => { if (lock) stepDispatch(); });
    else stepDispatch();
  }, 1000);

  const paths = {
    arrow: '<path d="M5 12h14m-6-6 6 6-6 6"/>',
    back: '<path d="M19 12H5m6-6-6 6 6 6"/>',
    chevron: '<path d="m9 18 6-6-6-6"/>',
    map: '<path d="m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3V6Zm6-3v15m6-12v15"/>',
    pin: '<path d="M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.5"/>',
    locate: '<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3"/>',
    home: '<path d="m3 11 9-8 9 8m-16-2v12h14V9m-10 12v-7h6v7"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v2"/>',
    users: '<circle cx="9" cy="8" r="3"/><path d="M2 20v-2a4 4 0 0 1 4-4h6a4 4 0 0 1 4 4v2m0-15a3 3 0 0 1 0 6m3 3a4 4 0 0 1 3 4v2"/>',
    car: '<path d="m5 10 2-5h10l2 5m-15 7v3m16-3v3M5 10h14a2 2 0 0 1 2 2v5H3v-5a2 2 0 0 1 2-2Zm2 4h2m6 0h2"/>',
    search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
    cash: '<rect x="3" y="6" width="18" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M6 12h.01m12 0h.01"/>',
    wallet: '<path d="M20 8V6a2 2 0 0 0-2-2H6a3 3 0 0 0 0 6h13a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H6a3 3 0 0 1-3-3V7m18 6h-5a2 2 0 0 0 0 4h5"/>',
    check: '<path d="m5 12 4 4L19 6"/>',
    shield: '<path d="M12 22s7-3 7-11V5l-7-3-7 3v6c0 8 7 11 7 11Z"/><path d="m9 12 2 2 4-4"/>',
    radio: '<circle cx="12" cy="12" r="2"/><path d="M16 8a6 6 0 0 1 0 8m-8 0a6 6 0 0 1 0-8m11-3a10 10 0 0 1 0 14M5 19A10 10 0 0 1 5 5"/>',
    star: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9L12 3Z"/>',
    help: '<circle cx="12" cy="12" r="9"/><path d="M9 9a3 3 0 1 1 4.3 2.7c-1 .5-1.3 1.3-1.3 2.3m0 3h.01"/>',
    phone: '<path d="M6 3h4l2 5-3 2a12 12 0 0 0 5 5l2-3 5 2v4c0 2-2 3-4 3A16 16 0 0 1 3 7c0-2 1-4 3-4Z"/>',
    navigation: '<path d="m3 11 18-8-8 18-2-8-8-2Z"/>',
    list: '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 9h6m-6 4h6m-6 4h4"/>',
    grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
    x: '<path d="m6 6 12 12M6 18 18 6"/>',
    refresh: '<path d="M20 7v5h-5M4 17v-5h5M6.1 7A7 7 0 0 1 18 6l2 6M4 12l2 6a7 7 0 0 0 11.9-1"/>',
    power: '<path d="M12 2v10M6 6a8 8 0 1 0 12 0"/>',
    train: '<rect x="6" y="3" width="12" height="14" rx="3"/><path d="M6 10h12m-9 7-3 4m9-4 3 4M9 14h.01m6 0h.01"/>',
    hills: '<path d="m2 19 8-13 4 6 2-3 6 10H2Zm5-8 3 2 2-2"/>',
    menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  };
  function icon(name, size = 20) {
    return '<svg width="' + size + '" height="' + size + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + paths[name] + '</svg>';
  }

  function logo(label) {
    return '<img class="brand-mark" src="assets/yamu-logo.png?v=2" alt="">' +
      '<span class="brand-text">yamu.taxi<small>' + label + '</small></span>';
  }

  function map(pickup = 'badulla', drop, { driverView = false, status = '', stop, stopReached, assignedAt, startedAt } = {}) {
    const start = places[pickup];
    const end = places[drop];
    const via = places[stop];
    const segment = (from, to) => 'M' + from.x + ' ' + from.y + 'Q220 240 ' + to.x + ' ' + to.y;
    const defaultRoute = !via && pickup === 'badulla' && drop === 'ella';
    const route = end ? (defaultRoute
      ? 'M230 193C210 208 185 204 173 211S155 258 139 270'
      : via ? segment(start, via) + segment(via, end) : segment(start, end)) : '';
    const point = (x, y, content, style) => '<div class="map-marker ' + style + '" style="left:' + x / 4.4 + '%;top:' + y / 4 + '%">' + content + '</div>';
    const approaching = status === 'assigned' && assignedAt;
    const driving = status === 'in_progress' && startedAt && end;
    const approach = { x: Math.max(35, start.x - 62), y: Math.max(40, start.y - 43) };
    const motion = approaching ? 'M' + approach.x + ' ' + approach.y + 'L' + start.x + ' ' + start.y :
      driving && via ? (stopReached ? segment(via, end) : segment(start, via)) : route;
    const movingFrom = approaching ? approach : (via && stopReached ? via : start);
    return '<div class="map-visual" role="img" aria-label="Illustrated demo map of Uva' + (end ? ' with the selected route' : '') + '">' +
      '<svg viewBox="0 0 440 400" preserveAspectRatio="none" aria-hidden="true"><image href="assets/uva-map.svg" width="440" height="400"/>' +
      (end ? '<path d="' + route + '" fill="none" stroke="#fff" stroke-width="10" stroke-linecap="round"/><path d="' + route + '" fill="none" stroke="#224532" stroke-width="5" stroke-linecap="round"/>' : '') +
      (approaching || driving ? '<path class="motion-path" d="' + motion + '" fill="none" stroke="none"/>' : '') + '</svg>' +
      point(start.x, start.y, end ? icon('pin', 17) : '<span></span>', end ? 'pickup-pin' : 'location-pin') +
      (via ? point(via.x, via.y, icon(stopReached ? 'check' : 'pin', 14), 'destination-pin') : '') +
      (end ? point(end.x, end.y, icon('pin', 17), 'destination-pin') : '') +
      (!end && !driverView ? point(119, 151, icon('car', 15), 'car-pin') + point(294, 115, icon('car', 15), 'car-pin') : '') +
      (approaching || driving ? '<div class="map-marker car-pin live-car" data-motion-start="' +
        (approaching ? assignedAt : stopReached || startedAt) + '" data-motion-duration="' + (approaching ? 24000 : 42000) +
        '" style="left:' + movingFrom.x / 4.4 + '%;top:' + movingFrom.y / 4 + '%">' + icon('car', 16) + '</div>' : '') +
      '</div>';
  }

  function routeRows(pickup, drop, stop, stopReached) {
    return '<div class="route-rows' + (stop ? ' has-stop' : '') + '"><div><span class="route-dot"></span><span><small>Pickup</small><strong>' +
      places[pickup].name + '</strong></span></div>' +
      (stop ? '<div><span class="route-dot"></span><span><small>' + (stopReached ? 'Stop reached' : 'Stop') + '</small><strong>' + places[stop].name + '</strong></span></div>' : '') +
      '<div><span class="route-square"></span><span><small>Drop-off</small><strong>' +
      places[drop].name + '</strong></span></div></div>';
  }

  function pill(status) {
    return '<span class="pill ' + status.replaceAll(' ', '-') + '"><i></i>' + (statuses[status] || status) + '</span>';
  }

  window.Yamu = {
    places, statuses, active, riderName, mainDriver, read, update, current, driver, money, date, escaped,
    estimate, request, availability, offer, respond, transition, rating, addCase, simulate, icon, logo, map, routeRows, pill,
    covered, releaseScheduled, documents, submitDocuments, refreshLive, message, conversation, cancellable, eta,
    timeline, fareBreakdown, ridePolicy, saveRidePolicy, bookingRestriction,
    reset: () => write(seed()),
  };
})();
