/**
 * Blocks platform access for deactivated accounts.
 *
 * Loaded once by supabase.js, so every admin page is covered without extra tags.
 * When profiles.is_deactivated is true the session is closed and the browser is
 * sent to index.html?deactivated=1, where the dashboard shows the "account
 * suspended" notice.
 *
 * Checks run on load and once a minute while the tab is visible, so an account
 * deactivated by an admin is kicked out of any open tab. The check fails open:
 * if the migration has not been run (missing column) or the read fails, access
 * is not blocked.
 */

const CHECK_INTERVAL_MS = 60000;

let watching = false;
let kicking = false;

export function initDeactivationGuard(client) {
    if (!client) return;
    check(client).catch((error) => {
        console.warn('Deactivation guard: check failed:', error?.message || error);
    });
}

function currentFile() {
    const path = (window.location.pathname || '').replace(/\/+$/, '');
    return path.split('/').pop() || 'index.html';
}

function isDashboard() {
    const file = currentFile();
    return file === '' || file === 'index.html';
}

async function readFlag(client, userId) {
    const { data, error } = await client
        .from('profiles')
        .select('is_deactivated')
        .eq('id', userId)
        .maybeSingle();

    if (error) {
        if (!/is_deactivated/i.test(error.message || '')) {
            console.warn('Deactivation guard: profile read failed:', error.message);
        }
        return null;
    }

    return data?.is_deactivated === true;
}

async function check(client) {
    // Pages embedded in the Android WebView receive their session from the app;
    // deactivation is enforced on the website only.
    if (window.location.search.includes('app=true')) return;

    const { data: { session } } = await client.auth.getSession();
    const userId = session?.user?.id;
    if (!userId) return;

    const deactivated = await readFlag(client, userId);
    if (deactivated === null) return;
    if (deactivated) {
        await kickOut(client);
        return;
    }

    watch(client, userId);
}

function watch(client, userId) {
    if (watching) return;
    watching = true;

    setInterval(() => {
        if (document.visibilityState !== 'visible') return;
        readFlag(client, userId)
            .then((deactivated) => {
                if (deactivated) kickOut(client);
            })
            .catch(() => {});
    }, CHECK_INTERVAL_MS);
}

async function kickOut(client) {
    if (kicking) return;
    kicking = true;

    try {
        await client.auth.signOut();
    } catch {
        try { await client.auth.signOut({ scope: 'local' }); } catch { /* ignore */ }
    }

    // The dashboard already has the notice; show it in place instead of reloading.
    if (isDashboard()) {
        if (typeof window.showDeactivatedNotice === 'function') {
            window.showDeactivatedNotice();
        } else if (!window.location.search.includes('deactivated=1')) {
            window.location.replace('index.html?deactivated=1');
        }
        return;
    }

    window.location.replace('index.html?deactivated=1');
}
