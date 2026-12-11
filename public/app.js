const $ = id => document.getElementById(id);
const proof = location.pathname === '/probe';
const embedded = window.parent !== window;
let auth, firebase, contact, start, config, calendarLoaded = false, matchedQuery = '', booking = false;

function notice(message, error = false) {
  $('notice').textContent = message;
  $('notice').dataset.error = error;
  $('notice').hidden = !message;
}

async function api(path, payload) {
  const token = await auth?.currentUser?.getIdToken();
  const response = await fetch('/api/' + path, {
    method: payload === undefined ? 'GET' : 'POST',
    headers: { Authorization: 'Bearer ' + (token || ''),
      ...(payload === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

function run(button, action) {
  return async event => {
    event.preventDefault();
    button.disabled = true;
    notice('');
    try { await action(); }
    catch (error) {
      const messages = {
        'auth/popup-blocked': 'Chrome blocked the Google popup. Allow popups for this page and try again.',
        'auth/popup-closed-by-user': 'The Google chooser was closed. Try again to select an account.',
        'auth/unauthorized-domain': 'Add this hostname to Firebase Authentication authorized domains.',
        'auth/operation-not-allowed': 'Enable the Google provider in Firebase Authentication.',
      };
      notice(messages[error.code] || error.message, true);
    } finally { button.disabled = false; updateBook(); }
  };
}

async function status() {
  const state = await api('status');
  $('auth').hidden = true;
  $('signout').hidden = false;
  $('integration').hidden = false;
  $('identity').textContent = state.user.email + ' · verified';
  $('location').textContent = state.locationId;
  $('oauth').textContent = state.installed ? 'Location token verified with calendar read' : 'Awaiting sandbox install';
  $('install').hidden = embedded || !state.configured;
  $('probe').hidden = proof && !embedded;
  $('workflow').hidden = proof || !state.installed;
  if (!proof && state.installed && !calendarLoaded) {
    const result = await api('calendars');
    const calendars = (result.calendars || []).filter(item => item.isActive !== false);
    for (const item of calendars) $('calendars').add(new Option(item.name, item.id));
    $('timezone').textContent = calendars.length ? 'Times shown in ' + config.timezone : 'Create an active calendar in the sandbox to see availability.';
    calendarLoaded = true;
    $('integration').open = false;
  }
}

function selectContact(selected, existing) {
  contact = selected;
  $('selected').textContent = (existing ? 'Selected · ' : 'Created · ') +
    ([selected.firstName, selected.lastName].filter(Boolean).join(' ') || selected.email || selected.phone || selected.id);
  $('selected').hidden = false;
  $('create').hidden = true;
  updateBook();
}

function updateBook() {
  $('book').disabled = booking || !contact || !start;
}

function buttons(container, items, label, choose) {
  container.replaceChildren(...items.map(item => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label(item);
    button.setAttribute('aria-pressed', 'false');
    button.onclick = () => {
      for (const child of container.children) child.setAttribute('aria-pressed', String(child === button));
      choose(item);
    };
    return button;
  }));
}

function format(time) {
  return new Intl.DateTimeFormat(undefined, {
    timeZone: config.timezone, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  }).format(new Date(time));
}

const submit = id => $(id).querySelector('button');
$('query').oninput = () => {
  contact = undefined;
  matchedQuery = '';
  $('create').hidden = true;
  $('selected').hidden = true;
  $('contacts').replaceChildren();
  updateBook();
};

$('search').onsubmit = run(submit('search'), async () => {
  const query = $('query').value.trim();
  const result = await api('contacts?q=' + encodeURIComponent(query));
  if ($('query').value.trim() !== query) return;
  matchedQuery = query;
  buttons($('contacts'), result.contacts,
    item => [item.firstName, item.lastName, item.email || item.phone].filter(Boolean).join(' ') || item.id,
    item => selectContact(item, true));
  if (result.contacts.length === 1) selectContact(result.contacts[0], true);
  if (!result.contacts.length) {
    $('create').hidden = false;
    notice('No matching contact. Add a first name to create one.');
  }
});
$('create').onsubmit = run(submit('create'), async () => {
  const query = matchedQuery;
  if (!query || query !== $('query').value.trim()) return;
  const result = await api('contacts', { query, firstName: $('name').value });
  if (query === $('query').value.trim()) selectContact(result.contact, result.existing);
});

async function loadSlots() {
  const calendarId = $('calendars').value;
  start = undefined;
  $('slots').replaceChildren();
  updateBook();
  if (!calendarId) return;
  const result = await api('slots?calendarId=' + encodeURIComponent(calendarId));
  if ($('calendars').value !== calendarId) return;
  buttons($('slots'), result.slots, format, slot => { start = slot; updateBook(); });
  if (!result.slots.length) $('slots').textContent = 'No available slots in the next seven days.';
}
$('calendars').onchange = async event => {
  $('refresh').disabled = !event.target.value;
  try { notice(''); await loadSlots(); }
  catch (error) { notice(error.message, true); }
};
$('refresh').onclick = run($('refresh'), loadSlots);
$('book').onclick = run($('book'), async () => {
  booking = true;
  let receipt;
  try { receipt = await api('bookings', { calendarId: $('calendars').value, contactId: contact.id, start }); }
  finally { booking = false; }
  start = undefined;
  const root = 'https://app.gohighlevel.com/location/' + encodeURIComponent(receipt.locationId);
  $('receipt-time').textContent = format(receipt.start) + ' · ' + config.timezone;
  $('receipt-id').textContent = receipt.appointmentId;
  $('native-contact').href = root + '/contacts/detail/' + encodeURIComponent(receipt.contactId);
  $('native-calendar').href = root + '/calendars';
  $('receipt').hidden = false;
  $('receipt').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  try { await loadSlots(); } catch (error) { notice(error.message, true); }
});

$('install').onclick = run($('install'), async () => {
  const result = await api('install', {});
  location.assign(result.url);
});

async function init() {
  if (proof) {
    $('heading').textContent = 'Connection check';
    $('subtitle').textContent = 'Verify Google identity and the HighLevel location install.';
  }
  config = await fetch('/api/config').then(response => response.json());
  if (!config.firebase.apiKey) {
    notice('Firebase configuration is required before the live sign-in test.', true);
    return;
  }
  const [app, sdk] = await Promise.all([
    import('https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js'),
    import('https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js'),
  ]);
  firebase = sdk;
  auth = sdk.initializeAuth(app.initializeApp(config.firebase), {
    persistence: embedded ? sdk.inMemoryPersistence : [sdk.browserSessionPersistence, sdk.inMemoryPersistence],
    popupRedirectResolver: sdk.browserPopupRedirectResolver,
  });
  $('signin').onclick = run($('signin'), async () => {
    const provider = new sdk.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    await sdk.signInWithPopup(auth, provider);
    try { await status(); }
    catch (error) { await sdk.signOut(auth); throw error; }
  });
  $('signout').onclick = async () => { await firebase.signOut(auth); location.replace(location.pathname); };
  await auth.authStateReady();
  $('signin').disabled = false;
  if (auth.currentUser) await status();
  const result = new URLSearchParams(location.search).get('install');
  const outcomes = {
    connected: 'HighLevel returned a valid sandbox location token. Calendar read succeeded.',
    state: 'The install session was invalid or expired. Start the install again from this page.',
    denied: 'HighLevel authorization was declined.',
    code: 'HighLevel did not return an authorization code.',
    scope: 'Check the location, OAuth token type, and requested scopes.',
    exchange: 'Token exchange or calendar read failed. Check the server diagnostic.',
  };
  if (outcomes[result]) {
    notice(outcomes[result], result !== 'connected');
    history.replaceState(null, '', location.pathname);
  }
}

init().catch(error => notice(error.message, true));
