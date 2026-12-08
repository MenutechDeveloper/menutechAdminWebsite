/**
 * Menutech staff activity tracker.
 *
 * Loaded once by supabase.js, so every admin page gets it without extra tags.
 * - Records one tiny row per page view and per explicit MTActivity.log() call.
 * - Publishes presence on the "menutech-staff" Realtime channel (no DB writes).
 * - Watches profiles.session_revoked_at and signs out when an admin closes
 *   the session from control.html.
 *
 * Owners and the control page itself are ignored.
 */

const CHANNEL_NAME = 'menutech-staff';
const CONTEXT_KEY = 'mt_activity_context';
const SESSION_KEY = 'mt_activity_session';
const TAB_ID = (window.crypto && window.crypto.randomUUID)
    ? window.crypto.randomUUID()
    : `t-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

const SKIP_PAGES = new Set(['control.html', 'r.html']);
const CURRENT_PAGE = currentPage();

export const PAGE_LABELS = {
    'index.html': 'Dashboard',
    'control.html': 'Staff Control',
    'adminMenus.html': 'Menu Editor',
    'adminOrders.html': 'Orders & Reservations',
    'adminCustomer.html': 'Users',
    'adminBilling.html': 'Admin Billing',
    'onlinePayment.html': 'Online Payment',
    'reportsMenutech.html': 'Reports',
    'servicesManagement.html': 'Services',
    'adminWeb.html': 'Deluxe Website',
    'adminTemplate.html': 'Template Web',
    'adminQR.html': 'QR Manager',
    'QRmenutech.html': 'QR Generator',
    'promotions.html': 'Promotions',
    'reservations.html': 'Reservations',
    'delivery.html': 'Delivery',
    'tickets.html': 'Tickets',
    'restaurantInfo.html': 'Restaurant Info',
    'restaurantData.html': 'Restaurant Data',
    'adminButtons.html': 'Menutech Widget',
    'adminCustomerWebsite.html': 'Customer Website',
    'galeria.html': 'Gallery',
    'lectorQR.html': 'QR Scanner',
    'menu.html': 'Menu',
    'templateMenutech.html': 'Template',
    'test_integration.html': 'Test Integration',
    'laboratorio.html': 'Laboratorio',
    'extractor.html': 'Scanner Google Maps',
    'extractor2.html': 'Scanner Menus',
    'disenadorIA_Menu.html': 'AI Menu Designer',
    'funciones.html': 'Functions',
    'learn.html': 'Learn',
    'physicalMenu.html': 'Physical Menu',
    'cargarweb.html': 'Load Website',
    'shirt.html': 'Shirt',
    'r.html': 'Redirect'
};

const tracker = {
    client: null,
    session: null,
    profile: null,
    userId: null,
    page: CURRENT_PAGE,
    sessionId: getSessionId(),
    sessionStartedAt: 0,
    onlineAt: null,
    context: readContext(),
    ready: false,
    ignored: false,
    activityDisabled: false,
    queue: [],
    channel: null,
    revocationTimer: null
};

let started = false;
let forcingLogout = false;
let contextReadyResolve = null;
const contextReady = new Promise((resolve) => { contextReadyResolve = resolve; });

window.MTActivity = {
    /**
     * Tell the tracker which restaurant the staff member is working on.
     * Call it after a context switch and once on page load when the profile is known.
     * @param {{id?: string, name?: string, domain?: string, restaurantId?: string, restaurantName?: string}} ctx
     */
    setContext(ctx) {
        setContext(ctx);
    },
    /**
     * Record a meaningful action. Queued until the session/profile is ready.
     * @param {string} action
     * @param {string} [detail]
     * @param {{page?: string, restaurantId?: string, restaurantName?: string}} [opts]
     */
    log(action, detail, opts) {
        log(action, detail, opts);
    },
    isTracking() {
        return tracker.ready;
    }
};

export function initActivityTracker(client) {
    tracker.client = client;
    boot().catch((error) => {
        console.warn('Activity tracker: init failed:', error?.message || error);
    });
}

function currentPage() {
    const path = (window.location.pathname || '').replace(/\/+$/, '');
    const file = path.split('/').pop();
    return file || 'index.html';
}

function isSkippedPage() {
    return SKIP_PAGES.has(tracker.page);
}

function getSessionId() {
    try {
        let id = sessionStorage.getItem(SESSION_KEY);
        if (!id) {
            id = (window.crypto && window.crypto.randomUUID)
                ? window.crypto.randomUUID()
                : `s-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
            sessionStorage.setItem(SESSION_KEY, id);
        }
        return id;
    } catch {
        return `s-${Date.now()}`;
    }
}

function isActivityDisabled() {
    return tracker.activityDisabled === true;
}

function disableActivityLogging() {
    tracker.activityDisabled = true;
}

function readContext() {
    try {
        const raw = sessionStorage.getItem(CONTEXT_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        // A context belongs to the page that set it. Do not carry it into an
        // unrelated module where it could label activity with the wrong restaurant.
        if (parsed?.page && parsed.page !== currentPage()) return null;
        return parsed && typeof parsed === 'object' && (parsed.id || parsed.name || parsed.restaurantName || parsed.domain)
            ? parsed
            : null;
    } catch {
        return null;
    }
}

function uuidOrNull(value) {
    const text = String(value || '');
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(text)
        ? text
        : null;
}

function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function boot() {
    if (isSkippedPage() || !tracker.client) return;

    const { data: { session } } = await tracker.client.auth.getSession();
    if (session) {
        await start(session);
        return;
    }

    // App-mode pages (and invite links) call setSession() after the module loads.
    let subscription = null;
    const { data } = tracker.client.auth.onAuthStateChange((event, nextSession) => {
        if (nextSession && !started) {
            if (subscription) subscription.unsubscribe();
            setTimeout(() => {
                start(nextSession).catch((error) => {
                    console.warn('Activity tracker: start failed:', error?.message || error);
                });
            }, 0);
        }
    });
    subscription = data?.subscription || null;
}

async function start(session) {
    if (started || isSkippedPage()) return;
    started = true;
    tracker.session = session;
    tracker.userId = session.user?.id || null;
    tracker.sessionStartedAt = new Date(
        session.user?.last_sign_in_at || session.user?.created_at || Date.now()
    ).getTime();
    tracker.onlineAt = new Date().toISOString();

    if (!tracker.userId) return;

    const profile = await loadProfile(tracker.userId);
    if (!profile) return;

    const role = String(profile.role || '').trim().toUpperCase();
    if (role === 'OWNER') {
        tracker.ignored = true;
        return;
    }

    tracker.profile = profile;
    tracker.ready = true;

    if (isRevoked(profile.session_revoked_at)) {
        forceLogout();
        return;
    }

    // Give the page a moment to call MTActivity.setContext() so the page view
    // carries the active restaurant when possible.
    await Promise.race([contextReady, delay(1500)]);

    logPageView();
    joinPresence();
    startRevocationWatch();
    flushQueue();

    window.addEventListener('pagehide', leavePresence);
    window.addEventListener('pageshow', (event) => {
        if (!event.persisted) return;
        joinPresence();
        checkRevocation();
    });
    document.addEventListener('visibilitychange', onVisibility);

    tracker.client.auth.onAuthStateChange((event, nextSession) => {
        if (event === 'TOKEN_REFRESHED' && nextSession) tracker.session = nextSession;
        if (event === 'SIGNED_OUT') {
            clearInterval(tracker.revocationTimer);
            tracker.revocationTimer = null;
            clearContext();
            setTimeout(leavePresence, 0);
        }
    });
}

async function loadProfile(userId) {
    const full = 'id,username,email,domain,role,session_revoked_at';
    let result = await tracker.client
        .from('profiles')
        .select(full)
        .eq('id', userId)
        .maybeSingle();

    // Fallback for projects that have not run the migration yet.
    if (result.error && /session_revoked_at/i.test(result.error.message || '')) {
        result = await tracker.client
            .from('profiles')
            .select('id,username,email,domain,role')
            .eq('id', userId)
            .maybeSingle();
    }

    if (result.error) {
        console.warn('Activity tracker: profile read failed:', result.error.message);
        return null;
    }
    return result.data;
}

function isRevoked(revokedAt) {
    if (!revokedAt) return false;
    const revoked = new Date(revokedAt).getTime();
    return Number.isFinite(revoked) && revoked > tracker.sessionStartedAt;
}

function logPageView() {
    const label = PAGE_LABELS[tracker.page] || document.title || tracker.page;
    log('page_view', label, { page: tracker.page });
}

function log(action, detail, opts = {}) {
    if (isSkippedPage() || tracker.ignored) return;
    if (isActivityDisabled()) return;

    opts = opts || {};
    const hasRestaurantId = Object.prototype.hasOwnProperty.call(opts, 'restaurantId');
    const hasRestaurantName = Object.prototype.hasOwnProperty.call(opts, 'restaurantName');
    const restaurantId = hasRestaurantId ? opts.restaurantId : tracker.context?.id;
    const restaurantName = hasRestaurantName ? opts.restaurantName : tracker.context?.name;

    const entry = {
        action: String(action || 'action'),
        detail: detail == null ? '' : String(detail),
        page: String(opts.page || tracker.page),
        restaurant_id: uuidOrNull(restaurantId),
        restaurant_name: restaurantName ? String(restaurantName) : null
    };

    if (!tracker.ready) {
        tracker.queue.push(entry);
        if (tracker.queue.length > 50) tracker.queue.shift();
        return;
    }

    send(entry);
}

async function send(entry) {
    if (isActivityDisabled()) return;
    if (!tracker.client || !tracker.userId || !tracker.session?.access_token) return;

    const body = JSON.stringify({
        user_id: tracker.userId,
        page: entry.page,
        action: entry.action,
        detail: entry.detail,
        restaurant_id: entry.restaurant_id,
        restaurant_name: entry.restaurant_name,
        session_id: tracker.sessionId
    });

    try {
        const baseUrl = String(tracker.client.supabaseUrl || '').replace(/\/+$/, '');
        const response = await fetch(`${baseUrl}/rest/v1/menutech_user_activity`, {
            method: 'POST',
            keepalive: true,
            headers: {
                'Content-Type': 'application/json',
                apikey: tracker.client.supabaseKey,
                Authorization: `Bearer ${tracker.session.access_token}`,
                Prefer: 'return=minimal'
            },
            body
        });

        if (response.ok) return;

        const text = await response.text().catch(() => '');
        if (/does not exist|Could not find the table|schema cache/i.test(text)) {
            disableActivityLogging();
        }
        console.warn('Activity tracker: insert failed:', response.status, text);
    } catch (error) {
        console.warn('Activity tracker: insert failed:', error?.message || error);
    }
}

function flushQueue() {
    const queued = tracker.queue.splice(0);
    queued.forEach(send);
}

function setContext(ctx) {
    if (!ctx) return;

    const next = {
        id: ctx.id || ctx.restaurantId || null,
        name: ctx.name || ctx.restaurantName || ctx.domain || null,
        domain: ctx.domain || null
    };

    const previous = tracker.context;
    tracker.context = next;

    try {
        sessionStorage.setItem(CONTEXT_KEY, JSON.stringify({ ...next, page: tracker.page }));
    } catch {
        // storage can be blocked; in-memory context still works
    }

    if (contextReadyResolve) {
        contextReadyResolve();
        contextReadyResolve = null;
    }

    if (tracker.ready && previous && (previous.id !== next.id || previous.name !== next.name)) {
        log('restaurant_switch', `Switched to ${next.name || next.id || 'restaurant'}`, {
            restaurantId: next.id,
            restaurantName: next.name
        });
    }
}

function joinPresence() {
    if (tracker.channel) return;

    tracker.channel = tracker.client.channel(CHANNEL_NAME, {
        config: { presence: { key: `${tracker.userId}:${TAB_ID}` } }
    });

    tracker.channel.subscribe(async (status) => {
        if (status === 'SUBSCRIBED') {
            try {
                await trackPresence();
            } catch (error) {
                console.warn('Activity tracker: presence track failed:', error?.message || error);
            }
            return;
        }

        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            console.warn('Activity tracker: presence channel', status);
            leavePresence();
            setTimeout(joinPresence, 5000);
        }
    });
}

async function trackPresence() {
    if (!tracker.channel || !tracker.ready) return;

    // Presence is a public Realtime channel, so only send non-sensitive fields.
    // Names, roles and restaurant names stay in the admin-only activity table.
    await tracker.channel.track({
        user_id: tracker.userId,
        page: tracker.page,
        online_at: tracker.onlineAt
    });
}

function updatePresence() {
    if (!tracker.channel) return;
    trackPresence().catch((error) => {
        console.warn('Activity tracker: presence update failed:', error?.message || error);
    });
}

function clearContext() {
    tracker.context = null;
    try { sessionStorage.removeItem(CONTEXT_KEY); } catch { /* ignore */ }
    try { sessionStorage.removeItem(SESSION_KEY); } catch { /* ignore */ }
}

function leavePresence() {
    if (!tracker.channel) return;
    try { tracker.channel.untrack().catch(() => {}); } catch { /* ignore */ }
    try { tracker.client.removeChannel(tracker.channel).catch(() => {}); } catch { /* ignore */ }
    tracker.channel = null;
}

function startRevocationWatch() {
    clearInterval(tracker.revocationTimer);
    tracker.revocationTimer = setInterval(checkRevocation, 60000);
}

async function checkRevocation() {
    if (!tracker.ready || !tracker.userId) return;
    if (document.visibilityState !== 'visible') return;

    try {
        const { data, error } = await tracker.client
            .from('profiles')
            .select('session_revoked_at')
            .eq('id', tracker.userId)
            .maybeSingle();

        if (error) return;
        if (isRevoked(data?.session_revoked_at)) forceLogout();
    } catch (error) {
        console.warn('Activity tracker: revocation check failed:', error?.message || error);
    }
}

function onVisibility() {
    if (document.visibilityState !== 'visible') return;
    if (!tracker.channel) joinPresence();
    else updatePresence();
    checkRevocation();
}

async function forceLogout() {
    if (forcingLogout) return;
    forcingLogout = true;
    clearInterval(tracker.revocationTimer);
    tracker.revocationTimer = null;
    leavePresence();
    clearContext();

    try {
        try { sessionStorage.setItem('mt_force_logout_notice', '1'); } catch { /* ignore */ }
        await tracker.client.auth.signOut();
    } catch (error) {
        console.warn('Activity tracker: sign out failed:', error?.message || error);
        // Clear the local session even if the server call failed, so the next
        // page load cannot loop back into the same forced logout.
        try { await tracker.client.auth.signOut({ scope: 'local' }); } catch { /* ignore */ }
    }

    window.location.replace('index.html?session_closed=1');
}
