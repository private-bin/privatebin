// Entry point: routes between create, view and delete based on the URL.
import { ApiError, deletePaste } from './api';
import { showCreate } from './views/create';
import { isSecureEnough, showDeleteGate, showError, showInsecure, showLoading } from './views/gates';
import { confirmLeave, isGuardedUrl, restoreGuardedUrl } from './views/layout';
import { showPaste } from './views/view';

const PASTE_ID = /^[a-f0-9]{16}$/;

function pasteIdFromSearch(search: string): string | null {
  // Identifiers are lower-case hex; accept links whose case was changed along the way.
  const query = search.replace(/^\?/, '').toLowerCase();
  if (!query) return null;
  const params = new URLSearchParams(query);
  const explicit = params.get('pasteid');
  if (explicit && PASTE_ID.test(explicit)) return explicit;
  const bare = query.split('&')[0];
  return PASTE_ID.test(bare) ? bare : null;
}

async function removePaste(id: string, token: string): Promise<void> {
  showLoading('Deleting…');
  try {
    await deletePaste(id, token);
    history.replaceState(null, '', location.pathname);
    showError('deleted');
  } catch (err) {
    showError('generic', { detail: err instanceof ApiError ? err.message : undefined, title: 'Could not delete the paste', retry: () => void removePaste(id, token) });
  }
}

function onNavigate(): void {
  if (isGuardedUrl()) return;
  if (!confirmLeave()) {
    restoreGuardedUrl();
    return;
  }
  route();
}

function route(): void {
  const params = new URLSearchParams(location.search);
  const id = params.get('pasteid');
  const token = params.get('deletetoken');
  if (id && token) {
    if (PASTE_ID.test(id.toLowerCase())) showDeleteGate(() => void removePaste(id.toLowerCase(), token));
    else showError('badlink');
    return;
  }
  const pasteId = pasteIdFromSearch(location.search);
  if (pasteId) {
    void showPaste(pasteId);
    return;
  }
  // A link with a key but no usable ID was most likely cut or edited on the way.
  if (location.search.length > 1 && location.hash.length > 1) {
    showError('badlink');
    return;
  }
  showCreate();
}

if (!isSecureEnough()) {
  showInsecure();
} else {
  window.addEventListener('popstate', onNavigate);
  window.addEventListener('hashchange', onNavigate);
  route();
}
